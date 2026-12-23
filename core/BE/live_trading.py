"""MT5 execution and a separate, bounded-rate account stream."""
import asyncio
import hashlib
import ipaddress
import json
import logging
import os
import time
from collections import OrderedDict
from math import isfinite
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit
from uuid import uuid4

from fastapi import Depends, HTTPException, Request, WebSocket, Header
from pydantic import BaseModel, Field
from BE import runtime_config
from BE.live_targets import validate_targets, fit_targets
from BE.trading_access import require_live_access
from BE.share_origins import is_active_share_origin
from BE.workspace_storage import connection as _workspace_connection

_TRADE_MODE_NAMES = {0: "DEMO", 1: "CONTEST", 2: "REAL"}


def _trade_mode_label(account) -> str | None:
    raw = getattr(account, "trade_mode", None)
    if isinstance(raw, int):
        return _TRADE_MODE_NAMES.get(raw)
    if isinstance(raw, str) and raw.upper() in ("DEMO", "CONTEST", "REAL"):
        return raw.upper()
    return None


def _record_order_audit(
    *,
    request_id: str,
    login: int,
    server: str,
    trade_mode: str | None,
    action: str,
    symbol: str | None,
    side: str | None,
    quantity: float | None,
    price: float | None,
    status: str,
    retcode: int | None,
    ticket: str | None,
    latency_ms: int,
    detail: str | None = None,
) -> None:
    try:
        with _workspace_connection() as db:
            db.execute(
                """CREATE TABLE IF NOT EXISTS order_audit_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    request_id TEXT NOT NULL,
                    login INTEGER NOT NULL,
                    server TEXT NOT NULL,
                    trade_mode TEXT,
                    action TEXT NOT NULL,
                    symbol TEXT,
                    side TEXT,
                    quantity REAL,
                    price REAL,
                    status TEXT NOT NULL,
                    retcode INTEGER,
                    ticket TEXT,
                    latency_ms INTEGER NOT NULL,
                    detail TEXT,
                    created_at REAL NOT NULL
                )"""
            )
            db.execute(
                """INSERT INTO order_audit_log(
                    request_id, login, server, trade_mode, action, symbol, side,
                    quantity, price, status, retcode, ticket, latency_ms, detail, created_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    request_id,
                    login,
                    server,
                    trade_mode,
                    action,
                    symbol,
                    side,
                    quantity,
                    price,
                    status,
                    retcode,
                    ticket,
                    latency_ms,
                    detail,
                    time.time(),
                ),
            )
    except Exception:
        logger.exception("Failed to write order_audit_log for request %s", request_id)


def _request_comment_tag(request_id: str) -> str:
    return f"ZoneT r:{hashlib.sha256(request_id.encode('utf-8')).hexdigest()[:12]}"


def _init_idempotency_table(db) -> None:
    db.execute(
        """CREATE TABLE IF NOT EXISTS live_order_idempotency (
            request_id TEXT PRIMARY KEY,
            login INTEGER NOT NULL,
            server TEXT NOT NULL,
            signature TEXT NOT NULL,
            status TEXT NOT NULL,
            status_code INTEGER,
            payload_json TEXT,
            error_detail TEXT,
            updated_at REAL NOT NULL
        )"""
    )


def _load_idempotency(request_id: str) -> dict | None:
    try:
        with _workspace_connection() as db:
            _init_idempotency_table(db)
            row = db.execute(
                """SELECT request_id, login, server, signature, status, status_code, payload_json, error_detail
                FROM live_order_idempotency WHERE request_id=?""",
                (request_id,),
            ).fetchone()
            return dict(row) if row is not None else None
    except Exception:
        logger.exception("Failed to read live_order_idempotency for %s", request_id)
        return None


def _save_idempotency(
    *,
    request_id: str,
    login: int,
    server: str,
    signature: str,
    status: str,
    status_code: int | None = None,
    payload: dict | None = None,
    error_detail: str | None = None,
) -> None:
    try:
        with _workspace_connection() as db:
            _init_idempotency_table(db)
            db.execute(
                """INSERT INTO live_order_idempotency(
                    request_id, login, server, signature, status, status_code,
                    payload_json, error_detail, updated_at
                ) VALUES(?,?,?,?,?,?,?,?,?)
                ON CONFLICT(request_id) DO UPDATE SET
                    status=excluded.status,
                    status_code=excluded.status_code,
                    payload_json=excluded.payload_json,
                    error_detail=excluded.error_detail,
                    updated_at=excluded.updated_at""",
                (
                    request_id,
                    login,
                    server,
                    signature,
                    status,
                    status_code,
                    json.dumps(payload) if payload is not None else None,
                    error_detail,
                    time.time(),
                ),
            )
    except Exception:
        logger.exception("Failed to write live_order_idempotency for %s", request_id)


def _reconcile_uncertain_place(
    m, symbol: str, comment: str, body, send_epoch: float
) -> dict | None:
    """After an uncertain order_send (timeout/exception), check MT5 for a matching live order/position."""
    try:
        positions = m.positions_get(symbol=symbol) or ()
    except Exception:
        try:
            positions = m.positions_get() or ()
        except Exception:
            positions = ()
    for pos in positions:
        if (
            getattr(pos, "symbol", None) == symbol
            and getattr(pos, "comment", "") == comment
            and int(getattr(pos, "magic", 2601029)) == 2601029
            and abs(float(getattr(pos, "volume", 0)) - float(body.quantity or 0)) < 1e-6
            and float(getattr(pos, "time", 0)) >= send_epoch - 5
        ):
            return {
                "requestId": body.requestId,
                "retcode": int(getattr(m, "TRADE_RETCODE_DONE", 10009)),
                "order": str(getattr(pos, "ticket", "0")),
                "deal": "0",
                "volume": float(getattr(pos, "volume", body.quantity or 0)),
                "price": float(getattr(pos, "price_open", body.price or 0)),
                "comment": "Reconciled after uncertain send",
            }
    try:
        orders = m.orders_get(symbol=symbol) or ()
    except Exception:
        try:
            orders = m.orders_get() or ()
        except Exception:
            orders = ()
    for order in orders:
        if (
            getattr(order, "symbol", None) == symbol
            and getattr(order, "comment", "") == comment
            and int(getattr(order, "magic", 2601029)) == 2601029
            and abs(float(getattr(order, "volume_current", 0)) - float(body.quantity or 0)) < 1e-6
            and float(getattr(order, "time_setup", 0)) >= send_epoch - 5
        ):
            return {
                "requestId": body.requestId,
                "retcode": int(getattr(m, "TRADE_RETCODE_PLACED", 10008)),
                "order": str(getattr(order, "ticket", "0")),
                "deal": "0",
                "volume": float(getattr(order, "volume_current", body.quantity or 0)),
                "price": float(getattr(order, "price_open", body.price or 0)),
                "comment": "Reconciled after uncertain send",
            }
    return None

logger = logging.getLogger("MT5_Bridge")
TAILSCALE_NETWORKS = (
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("fd7a:115c:a1e0::/48"),
)


def trading_block_reason(account, terminal):
    """Why this MT5 account cannot trade through the Python API, or None."""
    if not getattr(account, "trade_allowed", False):
        return "Trading is disabled for this MT5 account."
    if not getattr(account, "trade_expert", False):
        return "Algorithmic trading is disabled for this account."
    if not getattr(terminal, "trade_allowed", False):
        return "Enable Algo Trading in the MT5 terminal."
    if getattr(terminal, "tradeapi_disabled", True):
        return "Allow external Python trading in MT5: Tools → Options → Expert Advisors."
    return None


class PartialTargetInput(BaseModel):
    id: str = Field(min_length=1,max_length=80)
    price: float = Field(gt=0,allow_inf_nan=False)
    quantity: float = Field(gt=0,allow_inf_nan=False)


class TradeInput(BaseModel):
    requestId: str = Field(min_length=8, max_length=80)
    login: int = Field(gt=0)
    server: str = Field(min_length=1, max_length=160)
    action: Literal["place", "close", "modify-position", "modify-order", "cancel", "set-targets", "set-be-trigger"]
    symbol: str | None = Field(default=None, max_length=80)
    tradeSymbol: str | None = Field(default=None, min_length=1, max_length=64)
    side: Literal["BUY", "SELL"] | None = None
    kind: Literal["MARKET", "LIMIT", "STOP"] = "MARKET"
    ticket: int | None = Field(default=None, gt=0)
    quantity: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    price: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    stopLoss: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    takeProfit: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    targets: list[PartialTargetInput] | None = Field(default=None,max_length=8)
    breakEvenTrigger: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    # Optional grid/cluster tag; stored in the MT5 comment as "ZoneT g:<group>" (<= 31 chars).
    group: str | None = Field(default=None, pattern=r"^[A-Za-z0-9]{1,8}$")
    expectedTradeMode: Literal["DEMO", "CONTEST", "REAL"] | None = None


def check_origin(origin):
    if not origin:
        return
    if is_active_share_origin(origin):
        return
    configured_origins = {
        value.strip().rstrip("/").lower()
        for name in ("OPENCHARTS_ALLOWED_ORIGINS", "ZONETRADING_ALLOWED_ORIGINS")
        for value in os.getenv(name, "").split(",")
        if value.strip()
    }
    if origin.rstrip("/").lower() in configured_origins:
        return
    hostname = (urlsplit(origin).hostname or "").lower()
    if hostname in ("localhost", "127.0.0.1", "::1"):
        return
    try:
        address = ipaddress.ip_address(hostname or "")
    except ValueError:
        address = None
    if hostname.endswith(".ts.net"):
        return
    if address is None or not any(address in network for network in TAILSCALE_NETWORKS):
        raise HTTPException(403, "Trading requests must originate from the local terminal UI, Tailscale, or this server's active Share URL.")


def _init_trigger_tables(db) -> None:
    db.execute(
        """CREATE TABLE IF NOT EXISTS live_partial_targets (
            login INTEGER NOT NULL,
            server TEXT NOT NULL,
            ticket INTEGER NOT NULL,
            targets_json TEXT NOT NULL,
            updated_at REAL NOT NULL,
            PRIMARY KEY (login, server, ticket)
        )"""
    )
    db.execute(
        """CREATE TABLE IF NOT EXISTS live_pending_targets (
            login INTEGER NOT NULL,
            server TEXT NOT NULL,
            ticket INTEGER NOT NULL,
            symbol TEXT NOT NULL,
            position_type INTEGER NOT NULL,
            volume REAL NOT NULL,
            targets_json TEXT NOT NULL,
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL,
            PRIMARY KEY (login, server, ticket)
        )"""
    )
    db.execute(
        """CREATE TABLE IF NOT EXISTS live_break_even_triggers (
            login INTEGER NOT NULL,
            server TEXT NOT NULL,
            ticket INTEGER NOT NULL,
            payload_json TEXT NOT NULL,
            updated_at REAL NOT NULL,
            PRIMARY KEY (login, server, ticket)
        )"""
    )


def _normalize_target_items(levels, *, default_status: str = "active") -> list[dict]:
    normalized: list[dict] = []
    for item in levels or []:
        raw = item.model_dump() if hasattr(item, "model_dump") else dict(item)
        entry = {
            "id": str(raw["id"]),
            "price": float(raw["price"]),
            "quantity": float(raw["quantity"]),
            "status": str(raw.get("status") or default_status),
            "requestId": str(raw.get("requestId") or f"tp-{uuid4()}"),
        }
        if raw.get("error") is not None:
            entry["error"] = str(raw["error"])
        normalized.append(entry)
    return normalized


class LiveTrading:
    def __init__(self, mt5, lock, ensure, resolve, account_payload, position_payload, iso):
        self.mt5, self.lock, self.ensure, self.resolve = mt5, lock, ensure, resolve
        self.account_payload, self.position_payload, self.iso = account_payload, position_payload, iso
        self.cached = None
        self.cached_at = 0
        self.results = OrderedDict()
        self.targets = self._load_targets()
        self.pending_targets = self._load_pending_targets()
        self.break_even_triggers = self._load_break_even_triggers()

    @staticmethod
    def _break_even_storage_path():
        return runtime_config.breakeven_triggers_path()

    def _load_targets(self) -> dict:
        targets = {}
        try:
            with _workspace_connection() as db:
                _init_trigger_tables(db)
                rows = db.execute(
                    "SELECT login, server, ticket, targets_json FROM live_partial_targets"
                ).fetchall()
            for row in rows:
                key = (int(row["login"]), str(row["server"]), int(row["ticket"]))
                raw_levels = json.loads(row["targets_json"])
                if not isinstance(raw_levels, list):
                    continue
                levels = _normalize_target_items(raw_levels, default_status="active")
                for level in levels:
                    if level["status"] == "executing":
                        level["status"] = "active"
                if levels:
                    targets[key] = levels
        except Exception:
            logger.exception("Could not load saved partial TP targets from SQLite")
        return targets

    def _save_targets_key(self, key: tuple[int, str, int]) -> None:
        levels = self.targets.get(key)
        try:
            with _workspace_connection() as db:
                _init_trigger_tables(db)
                if not levels:
                    db.execute(
                        "DELETE FROM live_partial_targets WHERE login=? AND server=? AND ticket=?",
                        key,
                    )
                else:
                    db.execute(
                        """INSERT INTO live_partial_targets(login, server, ticket, targets_json, updated_at)
                        VALUES(?,?,?,?,?)
                        ON CONFLICT(login, server, ticket) DO UPDATE SET
                            targets_json=excluded.targets_json,
                            updated_at=excluded.updated_at""",
                        (
                            key[0],
                            key[1],
                            key[2],
                            json.dumps(levels, separators=(",", ":")),
                            time.time(),
                        ),
                    )
        except Exception:
            logger.exception("Could not persist partial TP targets for %s", key)

    def _load_pending_targets(self) -> dict:
        pending = {}
        try:
            with _workspace_connection() as db:
                _init_trigger_tables(db)
                rows = db.execute(
                    """SELECT login, server, ticket, symbol, position_type, volume, targets_json, created_at
                    FROM live_pending_targets"""
                ).fetchall()
            for row in rows:
                key = (int(row["login"]), str(row["server"]), int(row["ticket"]))
                raw_levels = json.loads(row["targets_json"])
                if not isinstance(raw_levels, list):
                    continue
                levels = _normalize_target_items(raw_levels, default_status="pending")
                if levels:
                    pending[key] = {
                        "symbol": str(row["symbol"]),
                        "position_type": int(row["position_type"]),
                        "volume": float(row["volume"]),
                        "targets": levels,
                        "created": float(row["created_at"]),
                    }
        except Exception:
            logger.exception("Could not load saved pending partial TP targets from SQLite")
        return pending

    def _save_pending_targets_key(self, key: tuple[int, str, int]) -> None:
        plan = self.pending_targets.get(key)
        try:
            with _workspace_connection() as db:
                _init_trigger_tables(db)
                if not plan or not plan.get("targets"):
                    db.execute(
                        "DELETE FROM live_pending_targets WHERE login=? AND server=? AND ticket=?",
                        key,
                    )
                else:
                    db.execute(
                        """INSERT INTO live_pending_targets(
                            login, server, ticket, symbol, position_type, volume,
                            targets_json, created_at, updated_at
                        ) VALUES(?,?,?,?,?,?,?,?,?)
                        ON CONFLICT(login, server, ticket) DO UPDATE SET
                            symbol=excluded.symbol,
                            position_type=excluded.position_type,
                            volume=excluded.volume,
                            targets_json=excluded.targets_json,
                            created_at=excluded.created_at,
                            updated_at=excluded.updated_at""",
                        (
                            key[0],
                            key[1],
                            key[2],
                            str(plan["symbol"]),
                            int(plan["position_type"]),
                            float(plan["volume"]),
                            json.dumps(plan["targets"], separators=(",", ":")),
                            float(plan["created"]),
                            time.time(),
                        ),
                    )
        except Exception:
            logger.exception("Could not persist pending partial TP targets for %s", key)

    def _load_break_even_triggers(self):
        triggers = {}
        try:
            with _workspace_connection() as db:
                _init_trigger_tables(db)
                rows = db.execute(
                    "SELECT login, server, ticket, payload_json FROM live_break_even_triggers"
                ).fetchall()
            for row in rows:
                try:
                    entry = json.loads(row["payload_json"])
                    if not isinstance(entry, dict):
                        continue
                    key = (int(row["login"]), str(row["server"]), int(row["ticket"]))
                    price = entry.get("price")
                    if price is not None and (not isinstance(price, (int, float)) or not isfinite(price) or price <= 0):
                        continue
                    triggers[key] = {
                        "price": float(price) if price is not None else None,
                        "symbol": str(entry["symbol"]),
                        "side": str(entry["side"]),
                        "entry": float(entry["entry"]),
                        "quantity": float(entry["quantity"]),
                        "created": float(entry["created"]),
                        "status": "retry" if entry.get("status") == "executing" else entry.get("status", "active"),
                        "retryAfter": float(entry.get("retryAfter", 0)),
                        "error": entry.get("error"),
                    }
                except (KeyError, TypeError, ValueError, json.JSONDecodeError):
                    logger.warning("Ignoring malformed SQLite break-even trigger entry.")
        except Exception:
            logger.exception("Could not load saved break-even trigger lines from SQLite")
        if triggers:
            return triggers
        path = self._break_even_storage_path()
        try:
            entries = json.loads(path.read_text(encoding="utf-8")) if path.exists() else []
        except (OSError, json.JSONDecodeError):
            logger.exception("Could not load saved break-even trigger lines from %s", path)
            return {}
        if not isinstance(entries, list):
            raise ValueError(f"Invalid break-even trigger data in {path}")
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            if entry.get("origin") != "user":
                continue
            try:
                key = (int(entry["login"]), str(entry["server"]), int(entry["ticket"]))
                price = entry.get("price")
                if price is not None and (not isinstance(price, (int, float)) or not isfinite(price) or price <= 0):
                    continue
                triggers[key] = {
                    "price": float(price) if price is not None else None,
                    "symbol": str(entry["symbol"]),
                    "side": str(entry["side"]),
                    "entry": float(entry["entry"]),
                    "quantity": float(entry["quantity"]),
                    "created": float(entry["created"]),
                    "status": "retry" if entry.get("status") == "executing" else entry.get("status", "active"),
                    "retryAfter": float(entry.get("retryAfter", 0)),
                    "error": entry.get("error"),
                }
            except (KeyError, TypeError, ValueError):
                logger.warning("Ignoring malformed saved break-even trigger entry.")
        return triggers

    def _save_break_even_triggers(self):
        try:
            with _workspace_connection() as db:
                _init_trigger_tables(db)
                db.execute("DELETE FROM live_break_even_triggers")
                now = time.time()
                for key, value in self.break_even_triggers.items():
                    db.execute(
                        """INSERT INTO live_break_even_triggers(
                            login, server, ticket, payload_json, updated_at
                        ) VALUES(?,?,?,?,?)""",
                        (
                            key[0],
                            key[1],
                            key[2],
                            json.dumps(value, separators=(",", ":")),
                            now,
                        ),
                    )
        except Exception:
            logger.exception("Could not save break-even trigger lines to SQLite")
        path = self._break_even_storage_path()
        temp_path = path.with_suffix(".json.tmp")
        entries = [
            {"login": key[0], "server": key[1], "ticket": key[2], "origin": "user", **value}
            for key, value in self.break_even_triggers.items()
        ]
        try:
            temp_path.write_text(json.dumps(entries, separators=(",", ":")), encoding="utf-8")
            os.replace(temp_path, path)
        except OSError:
            logger.exception("Could not save break-even trigger lines to %s", path)
            raise

    def _promote_pending_break_even_triggers(self, prefix, position_rows, order_rows):
        pending_tickets = {int(order.ticket) for order in order_rows}
        changed = False
        for key, trigger in list(self.break_even_triggers.items()):
            if key[:2] != prefix or key[2] in pending_tickets or trigger["status"] not in ("active", "retry"):
                continue
            if any(int(position.ticket) == key[2] for position in position_rows):
                continue
            sign = 1 if trigger["side"] == "BUY" else -1
            candidates = [position for position in position_rows
                if (*prefix, int(position.ticket)) not in self.break_even_triggers
                and position.symbol == trigger["symbol"]
                and (1 if position.type == self.mt5.POSITION_TYPE_BUY else -1) == sign
                and float(position.volume) <= trigger["quantity"] + 1e-8
                and float(position.time) >= trigger["created"] - 2]
            match = min(candidates, key=lambda position: abs(float(position.time) - trigger["created"]), default=None)
            if match is not None:
                new_key = (*prefix, int(match.ticket))
                self.break_even_triggers[new_key] = {**trigger, "side": "BUY" if sign == 1 else "SELL",
                    "entry": float(match.price_open), "quantity": float(match.volume)}
                self.break_even_triggers.pop(key, None)
                changed = True
        if changed:
            self._save_break_even_triggers()

    def _decorate_break_even(self, account, position_rows, positions, order_rows, orders):
        prefix = (int(account.login), str(account.server))
        self._promote_pending_break_even_triggers(prefix, position_rows, order_rows)
        active = set()
        changed = False
        for row, payload in zip(position_rows, positions):
            key = (*prefix, int(row.ticket))
            active.add(key)
            trigger = self.break_even_triggers.get(key)
            if trigger is None:
                continue
            payload["breakEvenTrigger"] = trigger["price"]
            payload["breakEvenTriggerStatus"] = trigger["status"]
            payload["breakEvenTriggerError"] = trigger.get("error")
        for row, payload in zip(order_rows, orders):
            key = (*prefix, int(row.ticket))
            active.add(key)
            trigger = self.break_even_triggers.get(key)
            if trigger is None:
                continue
            payload["breakEvenTrigger"] = trigger["price"]
            payload["breakEvenTriggerStatus"] = trigger["status"]
            payload["breakEvenTriggerError"] = trigger.get("error")
        for key in list(self.break_even_triggers):
            if key[:2] == prefix and key not in active:
                self.break_even_triggers.pop(key, None)
                changed = True
        if changed:
            self._save_break_even_triggers()
        return positions, orders

    def _promote_pending_targets(self, prefix, position_rows, order_rows):
        pending_tickets = {int(order.ticket) for order in (order_rows or ())}
        positions_by_ticket = {int(row.ticket): row for row in (position_rows or ())}
        for key, plan in list(self.pending_targets.items()):
            if key[:2] != prefix or key[2] in pending_tickets:
                continue
            matched_pos = positions_by_ticket.get(key[2])
            if matched_pos is None:
                candidates = [
                    pos
                    for pos in (position_rows or ())
                    if (*prefix, int(pos.ticket)) not in self.targets
                    and pos.symbol == plan["symbol"]
                    and int(pos.type) == int(plan["position_type"])
                    and abs(float(pos.volume) - float(plan["volume"])) <= 1e-8
                    and float(getattr(pos, "time", 0)) >= float(plan["created"]) - 2
                ]
                matched_pos = min(
                    candidates,
                    key=lambda pos: abs(float(getattr(pos, "time", 0)) - float(plan["created"])),
                    default=None,
                )
            if matched_pos is not None:
                pos_key = (*prefix, int(matched_pos.ticket))
                promoted = _normalize_target_items(plan.get("targets", []), default_status="active")
                for level in promoted:
                    if level["status"] == "pending":
                        level["status"] = "active"
                info = self.mt5.symbol_info(matched_pos.symbol)
                if info is not None:
                    promoted = fit_targets(promoted, float(matched_pos.volume), info, matched_pos.type)
                self.targets[pos_key] = promoted
                self.pending_targets.pop(key, None)
                self._save_targets_key(pos_key)
                self._save_pending_targets_key(key)
            elif time.time() - float(plan.get("created", 0)) > 86400:
                self.pending_targets.pop(key, None)
                self._save_pending_targets_key(key)

    def _decorate_targets(self, account, positions, rows, order_rows=None):
        prefix = (int(account.login), str(account.server))
        if order_rows is None:
            order_rows = self.mt5.orders_get() or ()
        self._promote_pending_targets(prefix, rows, order_rows)
        existing = {int(row.ticket): row for row in rows}
        for key in list(self.targets):
            if key[:2] != prefix:
                continue
            position = existing.get(key[2])
            if position is None:
                self.targets.pop(key, None)
                self._save_targets_key(key)
            elif not any(target["status"] == "executing" for target in self.targets[key]):
                info = self.mt5.symbol_info(position.symbol)
                if info:
                    fitted = fit_targets(self.targets[key], float(position.volume), info, position.type)
                    if fitted != self.targets[key]:
                        self.targets[key] = fitted
                        self._save_targets_key(key)
        for position in positions:
            levels = self.targets.get((*prefix, int(position["id"])), [])
            position["partialTakeProfits"] = [
                {key: value for key, value in target.items() if key != "requestId"}
                for target in levels
            ]
        return positions

    def orders(self, prefix=None, rows=None):
        rows = self.mt5.orders_get() if rows is None else rows
        if rows is None:
            raise HTTPException(503, "MT5 pending orders unavailable.")
        if prefix is None:
            account = self.mt5.account_info()
            prefix = (int(account.login), str(account.server)) if account is not None else None
        kinds = {2: ("BUY", "LIMIT"), 3: ("SELL", "LIMIT"), 4: ("BUY", "STOP"), 5: ("SELL", "STOP"), 6: ("BUY", "STOP_LIMIT"), 7: ("SELL", "STOP_LIMIT")}
        return [{"id": str(row.ticket), "symbolName": row.symbol, "side": kinds.get(row.type, ("BUY", "UNKNOWN"))[0],
                 "type": kinds.get(row.type, ("BUY", "UNKNOWN"))[1], "status": "PENDING", "quantity": float(row.volume_current),
                 "price": float(row.price_open), "stopPrice": float(row.price_open) if row.type in (4, 5, 6, 7) else None,
                 "stopLoss": float(row.sl) or None, "takeProfit": float(row.tp) or None,
                 "comment": str(getattr(row, "comment", "") or "") or None,
                 "partialTakeProfits": self.pending_targets.get((*prefix, int(row.ticket)), {}).get("targets", []) if prefix else [],
                 "createdAt": self.iso(row.time_setup)} for row in rows]

    def _snapshot(self):
        info = self.mt5.account_info()
        rows = self.mt5.positions_get()
        if info is None or rows is None:
            raise HTTPException(503, "MT5 account / positions unavailable.")
        account = self.account_payload(info)
        terminal = self.mt5.terminal_info()
        account["tradingDisabledReason"] = trading_block_reason(info, terminal)
        account["tradingAllowed"] = account["tradingDisabledReason"] is None
        order_rows = self.mt5.orders_get()
        if order_rows is None:
            raise HTTPException(503, "MT5 pending orders unavailable.")
        positions = self._decorate_targets(info, self.position_payload(rows), rows, order_rows)
        orders = self.orders((int(info.login), str(info.server)), order_rows)
        positions, orders = self._decorate_break_even(info, rows, positions, order_rows, orders)
        return {"eventType": "TradingSnapshot", "asOf": int(time.time()*1000), "account": account, "positions": positions, "orders": orders}

    def snapshot(self):
        if self.cached is not None and time.monotonic() - self.cached_at < .3:
            return self.cached
        with self.lock.background():
            self.ensure()
            self.cached = self._snapshot()
            self.cached_at = time.monotonic()
            return self.cached

    def _quantity(self, quantity, info):
        if quantity is None or not isfinite(quantity) or not info.volume_min - 1e-9 <= quantity <= info.volume_max + 1e-9 or abs(quantity / info.volume_step - round(quantity / info.volume_step)) > 1e-6:
            raise HTTPException(400, f"Volume must be {info.volume_min}–{info.volume_max} lots in steps of {info.volume_step}.")

    def _price(self, price, info):
        step = info.trade_tick_size or info.point
        if price is None or not isfinite(price) or price <= 0 or abs(price / step - round(price / step)) > 1e-5:
            raise HTTPException(400, f"Price must be positive and follow tick size {step}.")

    def _brackets(self, request, reference, buy, info):
        sign = 1 if buy else -1
        distance = getattr(info, "trade_stops_level", 0) * info.point
        for field, direction in (("sl", -1), ("tp", 1)):
            value = request.get(field, 0)
            if not value:
                continue
            self._price(value, info)
            if (value-reference)*sign*direction <= 0 or abs(value-reference) < distance-1e-9:
                raise HTTPException(400, f"{field.upper()} is on the wrong side or within the broker's minimum stop distance.")

    def execute(self, body: TradeInput):
        signature = json.dumps(body.model_dump(exclude_unset=True), sort_keys=True)
        # Serialize all account checks and sends. A repeated request ID can
        # never execute twice, including after an uncertain broker response.
        with self.lock:
            previous = self.results.get(body.requestId)
            if previous:
                if previous[0] != signature:
                    raise HTTPException(409, "Request ID was already used for a different trade.")
                if isinstance(previous[1], HTTPException):
                    raise previous[1]
                return previous[1]
            persisted = _load_idempotency(body.requestId)
            if persisted is not None:
                if persisted["signature"] != signature:
                    raise HTTPException(409, "Request ID was already used for a different trade.")
                if persisted["status"] == "ok" and persisted["payload_json"]:
                    payload = json.loads(persisted["payload_json"])
                    self.results[body.requestId] = (signature, payload)
                    return payload
                status_code = int(persisted["status_code"] or 502)
                detail = persisted["error_detail"] or "MT5 result unknown; check positions before retrying."
                err = HTTPException(status_code, detail)
                self.results[body.requestId] = (signature, err)
                raise err
            self.ensure()
            account = self.mt5.account_info()
            if account is None or int(account.login) != body.login or str(account.server) != body.server:
                raise HTTPException(409, "MT5 account changed. Refresh the account before trading.")
            actual_trade_mode = _trade_mode_label(account)
            if body.expectedTradeMode is not None and actual_trade_mode is not None and body.expectedTradeMode != actual_trade_mode:
                raise HTTPException(
                    409,
                    f"MT5 account trade mode changed (expected {body.expectedTradeMode}, got {actual_trade_mode}). Review the order again.",
                )
            terminal = self.mt5.terminal_info()
            blocked = trading_block_reason(account, terminal)
            if blocked is not None:
                # Name the exact cause: a broker-side block (trade_expert) cannot be
                # fixed in the terminal, unlike the Algo Trading / Python API switches.
                raise HTTPException(403, blocked)
            m = self.mt5
            original = None
            if body.action in ("close", "modify-position", "set-targets", "set-be-trigger"):
                rows = m.positions_get(ticket=body.ticket) if body.ticket else ()
                if not rows and body.action in ("set-targets", "set-be-trigger"):
                    rows = m.orders_get(ticket=body.ticket) if body.ticket else ()
                if not rows:
                    raise HTTPException(404, "Position or pending order no longer exists.")
                original = rows[0]
            elif body.action in ("cancel", "modify-order"):
                rows = m.orders_get(ticket=body.ticket) if body.ticket else ()
                if not rows:
                    raise HTTPException(404, "Pending order no longer exists.")
                original = rows[0]
            symbol = original.symbol if original else self.resolve(body.symbol or "")
            info, quote = m.symbol_info(symbol), m.symbol_info_tick(symbol)
            if info is None or quote is None or quote.bid <= 0 or quote.ask < quote.bid:
                raise HTTPException(503, "Current MT5 Bid/Ask unavailable.")
            if body.action == "set-be-trigger":
                pending = bool(m.orders_get(ticket=body.ticket))
                is_buy = original.type in (m.ORDER_TYPE_BUY, m.ORDER_TYPE_BUY_LIMIT, m.ORDER_TYPE_BUY_STOP,
                    getattr(m, "ORDER_TYPE_BUY_STOP_LIMIT", -1))
                side = "BUY" if is_buy else "SELL"
                entry = float(original.price_open)
                key = (body.login, body.server, int(original.ticket))
                if body.breakEvenTrigger is None:
                    self.break_even_triggers[key] = {
                        "price": None, "symbol": symbol, "side": side, "entry": entry,
                        "quantity": float(original.volume_current if pending else original.volume),
                        "created": float(original.time_setup if pending else original.time),
                        "status": "disabled", "retryAfter": 0,
                    }
                else:
                    self._price(body.breakEvenTrigger, info)
                    sign = 1 if is_buy else -1
                    if (body.breakEvenTrigger - entry) * sign <= 0:
                        raise HTTPException(400, "BE trigger must be beyond the entry in the profitable direction.")
                    self.break_even_triggers[key] = {
                        "price": float(body.breakEvenTrigger), "symbol": symbol, "side": side, "entry": entry,
                        "quantity": float(original.volume_current if pending else original.volume),
                        "created": float(original.time_setup if pending else original.time),
                        "status": "active", "retryAfter": 0,
                    }
                self._save_break_even_triggers()
                self.cached = None
                payload = {"requestId": body.requestId, "retcode": 0, "order": str(original.ticket),
                    "deal": "0", "volume": 0, "price": body.breakEvenTrigger or 0, "comment": "BE trigger saved."}
                self.results[body.requestId] = (signature, payload)
                while len(self.results) > 512: self.results.popitem(last=False)
                return payload
            is_pending_target = (
                body.action == "set-targets"
                and original is not None
                and int(original.ticket) in {int(row.ticket) for row in (m.orders_get() or ())}
            )
            target_key = (
                (body.login, body.server, int(original.ticket))
                if original and body.action in ("close", "modify-position", "set-targets") and not is_pending_target
                else None
            )
            planned = None
            if body.targets is not None:
                if body.action not in ("place", "modify-position", "modify-order", "set-targets"):
                    raise HTTPException(400, "Partial TP is not supported for this action.")
                if body.action == "modify-position" and target_key is None:
                    raise HTTPException(400, "Partial TP belongs to an open position.")
                if target_key and any(target["status"] == "executing" for target in self.targets.get(target_key, [])):
                    raise HTTPException(409, "A TP is executing. Wait for the position update.")
                final_tp = (
                    (body.takeProfit or 0.0)
                    if body.action == "place"
                    else ((body.takeProfit or 0.0) if "takeProfit" in body.model_fields_set else float(original.tp))
                )
                if body.action in ("modify-position", "set-targets") and not is_pending_target:
                    planned = validate_targets(body.targets, original, info, quote, final_tp)
                elif is_pending_target or body.action == "modify-order":
                    if body.targets:
                        order_side = 0 if original.type in (2, 4, 6) else 1
                        order_entry = float(body.price if (body.action == "modify-order" and body.price is not None) else original.price_open)
                        order_pos = type("_PendingPos", (), {"type": order_side, "volume": float(original.volume_current)})()
                        order_quote = type("_PendingQuote", (), {"bid": order_entry, "ask": order_entry})()
                        planned = validate_targets(body.targets, order_pos, info, order_quote, final_tp)
                        for level in planned:
                            level["status"] = "pending"
                    else:
                        planned = []
                elif body.action == "place":
                    if body.targets:
                        place_side = 0 if body.side == "BUY" else 1
                        place_ref = (
                            (quote.bid if body.side == "BUY" else quote.ask)
                            if body.kind == "MARKET"
                            else float(body.price or 0.0)
                        )
                        if place_ref <= 0:
                            raise HTTPException(400, "Order entry price is required to validate Partial TP.")
                        place_pos = type("_PlacePos", (), {"type": place_side, "volume": float(body.quantity or 0.0)})()
                        place_quote = type("_PlaceQuote", (), {"bid": place_ref, "ask": place_ref})()
                        planned = validate_targets(body.targets, place_pos, info, place_quote, final_tp)
                        if body.kind != "MARKET":
                            for level in planned:
                                level["status"] = "pending"
                    else:
                        planned = []
            if body.action == "set-targets":
                if is_pending_target:
                    pending_key = (body.login, body.server, int(original.ticket))
                    if planned:
                        self.pending_targets[pending_key] = {
                            "symbol": original.symbol,
                            "position_type": m.POSITION_TYPE_BUY if original.type in (2, 4, 6) else m.POSITION_TYPE_SELL,
                            "volume": float(original.volume_current),
                            "targets": planned,
                            "created": float(getattr(original, "time_setup", 0) or time.time()),
                        }
                    else:
                        self.pending_targets.pop(pending_key, None)
                    self._save_pending_targets_key(pending_key)
                else:
                    if planned:
                        self.targets[target_key] = planned
                    else:
                        self.targets.pop(target_key, None)
                    self._save_targets_key(target_key)
                self.cached = None
                payload = {"requestId": body.requestId, "retcode": 0, "order": str(original.ticket), "deal": "0", "volume": 0, "price": 0, "comment": "Partial TP saved; bridge must stay running."}
                self.results[body.requestId] = (signature, payload)
                while len(self.results) > 512:
                    self.results.popitem(last=False)
                return payload
            comment_tag = f"ZoneT g:{body.group}" if body.group and body.action == "place" else "ZoneT"
            request = {"symbol": symbol, "magic": 2601029, "comment": comment_tag, "deviation": 20}
            if body.action == "place":
                if body.side is None:
                    raise HTTPException(400, "Choose Buy or Sell.")
                self._quantity(body.quantity, info)
                buy = body.side == "BUY"
                request.update(volume=body.quantity, sl=body.stopLoss or 0., tp=body.takeProfit or 0.)
                if body.kind == "MARKET":
                    request.update(action=m.TRADE_ACTION_DEAL, type=m.ORDER_TYPE_BUY if buy else m.ORDER_TYPE_SELL)
                    reference = quote.bid if buy else quote.ask
                else:
                    self._price(body.price, info)
                    reference = body.price
                    current = quote.ask if buy else quote.bid
                    direction = (1 if buy else -1) * (1 if body.kind == "STOP" else -1)
                    if (reference-current)*direction <= 0:
                        raise HTTPException(400, "Pending entry is on the wrong side of current Bid/Ask.")
                    request.update(action=m.TRADE_ACTION_PENDING, type=(m.ORDER_TYPE_BUY_LIMIT if buy else m.ORDER_TYPE_SELL_LIMIT) if body.kind == "LIMIT" else (m.ORDER_TYPE_BUY_STOP if buy else m.ORDER_TYPE_SELL_STOP), price=reference, type_time=m.ORDER_TIME_GTC, type_filling=m.ORDER_FILLING_RETURN)
                self._brackets(request, reference, buy, info)
            elif body.action == "close":
                quantity = body.quantity if body.quantity is not None else float(original.volume)
                self._quantity(quantity, info)
                remaining = round(original.volume-quantity, 8)
                if remaining < -1e-9:
                    raise HTTPException(400, "Close volume exceeds the position.")
                if remaining > 1e-9:
                    self._quantity(remaining, info)
                request.update(action=m.TRADE_ACTION_DEAL, position=int(original.ticket), volume=quantity, type=m.ORDER_TYPE_SELL if original.type == m.POSITION_TYPE_BUY else m.ORDER_TYPE_BUY)
            elif body.action == "cancel":
                request.update(action=m.TRADE_ACTION_REMOVE, order=int(original.ticket))
            else:
                request.update(sl=(body.stopLoss or 0.) if "stopLoss" in body.model_fields_set else float(original.sl), tp=(body.takeProfit or 0.) if "takeProfit" in body.model_fields_set else float(original.tp))
                if body.action == "modify-position":
                    buy = original.type == m.POSITION_TYPE_BUY
                    request.update(action=m.TRADE_ACTION_SLTP, position=int(original.ticket))
                    self._brackets(request, quote.bid if buy else quote.ask, buy, info)
                else:
                    if original.type not in (2,3,4,5):
                        raise HTTPException(400, "Modify this pending order type in MT5.")
                    request.update(action=m.TRADE_ACTION_MODIFY, order=int(original.ticket), price=body.price if body.price is not None else float(original.price_open), type_time=int(original.type_time), expiration=int(original.time_expiration))
                    self._price(request["price"], info)
                    self._brackets(request, request["price"], original.type in (2, 4, 6), info)
            if request["action"] == m.TRADE_ACTION_DEAL:
                if time.time()*1000-int(quote.time_msc) > 15000:
                    raise HTTPException(409, "MT5 quote is stale. Wait for a fresh quote.")
                request["price"] = float(quote.ask if request["type"] == m.ORDER_TYPE_BUY else quote.bid)
                filling = int(info.filling_mode)
                request["type_filling"] = m.ORDER_FILLING_FOK if filling & 1 else m.ORDER_FILLING_IOC if filling & 2 else m.ORDER_FILLING_RETURN
                if int(info.trade_exemode) == m.SYMBOL_TRADE_EXECUTION_MARKET:
                    request.pop("price", None)
                    if request["type_filling"] == m.ORDER_FILLING_RETURN:
                        raise HTTPException(400, "Broker has no supported market filling policy.")
            checked = m.order_check(request)
            no_changes = (
                request["action"] in (m.TRADE_ACTION_SLTP, m.TRADE_ACTION_MODIFY)
                and checked is not None
                and checked.retcode == m.TRADE_RETCODE_NO_CHANGES
            )
            if checked is None or (checked.retcode != 0 and not no_changes):
                raise HTTPException(400, f"MT5 check rejected: {getattr(checked, 'comment', m.last_error())}")
            _save_idempotency(
                request_id=body.requestId,
                login=body.login,
                server=body.server,
                signature=signature,
                status="PENDING_SEND",
                status_code=502,
                error_detail="MT5 result unknown; check positions before retrying.",
            )
            send_epoch = time.time()
            send_started = time.monotonic()
            try:
                result = m.order_send(request)
            except Exception:
                result = None
            latency_ms = int((time.monotonic() - send_started) * 1000)
            self.cached = None
            success=(m.TRADE_RETCODE_DONE,m.TRADE_RETCODE_DONE_PARTIAL,m.TRADE_RETCODE_PLACED)
            if request["action"] in (m.TRADE_ACTION_SLTP,m.TRADE_ACTION_MODIFY):success=(*success,m.TRADE_RETCODE_NO_CHANGES)
            reconciled_payload = None
            if result is None and body.action == "place":
                reconciled_payload = _reconcile_uncertain_place(m, symbol, comment_tag, body, send_epoch)
            if reconciled_payload is None and (result is None or result.retcode not in success):
                _record_order_audit(
                    request_id=body.requestId,
                    login=body.login,
                    server=body.server,
                    trade_mode=actual_trade_mode,
                    action=body.action,
                    symbol=symbol,
                    side=body.side,
                    quantity=body.quantity,
                    price=body.price,
                    status="unknown" if result is None else "rejected",
                    retcode=None if result is None else int(result.retcode),
                    ticket=None,
                    latency_ms=latency_ms,
                    detail="result_unknown" if result is None else str(getattr(result, "comment", "")),
                )
                error = HTTPException(502 if result is None else 400, "MT5 result unknown; check positions before retrying." if result is None else f"MT5 rejected ({result.retcode}): {result.comment}")
                _save_idempotency(
                    request_id=body.requestId,
                    login=body.login,
                    server=body.server,
                    signature=signature,
                    status="unknown" if result is None else "rejected",
                    status_code=error.status_code,
                    error_detail=str(error.detail),
                )
                self.results[body.requestId] = (signature, error)
                while len(self.results) > 512:
                    self.results.popitem(last=False)
                raise error
            if reconciled_payload is not None:
                payload = reconciled_payload
            else:
                payload = {"requestId": body.requestId, "retcode": int(result.retcode), "order": str(result.order), "deal": str(result.deal), "volume": float(result.volume), "price": float(result.price), "comment": str(result.comment)}
            _record_order_audit(
                request_id=body.requestId,
                login=body.login,
                server=body.server,
                trade_mode=actual_trade_mode,
                action=body.action,
                symbol=symbol,
                side=body.side,
                quantity=float(payload["volume"]),
                price=float(payload["price"]),
                status="ok",
                retcode=int(payload["retcode"]),
                ticket=str(payload["order"]),
                latency_ms=latency_ms,
                detail=str(payload["comment"]),
            )
            _save_idempotency(
                request_id=body.requestId,
                login=body.login,
                server=body.server,
                signature=signature,
                status="ok",
                status_code=200,
                payload=payload,
            )
            if planned is not None and target_key is not None:
                if planned:
                    self.targets[target_key] = planned
                else:
                    self.targets.pop(target_key, None)
                self._save_targets_key(target_key)
            if body.action == "modify-order" and body.targets is not None:
                pending_key = (body.login, body.server, int(original.ticket))
                if planned:
                    self.pending_targets[pending_key] = {
                        "symbol": original.symbol,
                        "position_type": m.POSITION_TYPE_BUY if original.type in (2, 4, 6) else m.POSITION_TYPE_SELL,
                        "volume": float(original.volume_current),
                        "targets": planned,
                        "created": float(getattr(original, "time_setup", 0) or time.time()),
                    }
                else:
                    self.pending_targets.pop(pending_key, None)
                self._save_pending_targets_key(pending_key)
            if body.action == "place" and body.targets is not None:
                try:
                    order_ticket = int(payload["order"])
                    if order_ticket > 0:
                        if body.kind == "MARKET":
                            pos_key = (body.login, body.server, order_ticket)
                            pos_type = m.POSITION_TYPE_BUY if body.side == "BUY" else m.POSITION_TYPE_SELL
                            filled_vol = float(payload.get("volume") or body.quantity or 0)
                            attached = _normalize_target_items(planned or [], default_status="active")
                            if attached and filled_vol > 0:
                                attached = fit_targets(attached, filled_vol, info, pos_type)
                            if attached:
                                self.targets[pos_key] = attached
                            else:
                                self.targets.pop(pos_key, None)
                            self._save_targets_key(pos_key)
                        else:
                            pending_key = (body.login, body.server, order_ticket)
                            if planned:
                                self.pending_targets[pending_key] = {
                                    "symbol": symbol,
                                    "position_type": m.POSITION_TYPE_BUY if body.side == "BUY" else m.POSITION_TYPE_SELL,
                                    "volume": float(body.quantity or 0),
                                    "targets": planned,
                                    "created": time.time(),
                                }
                            else:
                                self.pending_targets.pop(pending_key, None)
                            self._save_pending_targets_key(pending_key)
                except (AttributeError, TypeError, ValueError):
                    logger.exception("Could not retain partial TP state for order %s", payload)
            if body.action == "cancel":
                cancel_key = (body.login, body.server, int(original.ticket))
                if self.pending_targets.pop(cancel_key, None) is not None:
                    self._save_pending_targets_key(cancel_key)
                if self.break_even_triggers.pop(cancel_key, None) is not None:
                    self._save_break_even_triggers()
            self.results[body.requestId] = (signature, payload)
            while len(self.results) > 512:
                self.results.popitem(last=False)
            return payload

    def check_targets(self):
        if not (self.targets or self.pending_targets or self.break_even_triggers):
            return
        jobs=[]
        break_even_jobs=[]
        with self.lock.background():
            self.ensure()
            account=self.mt5.account_info()
            if account is None:return
            prefix=(int(account.login),str(account.server))
            position_rows=self.mt5.positions_get()
            order_rows=self.mt5.orders_get()
            if position_rows is None or order_rows is None:return
            self._promote_pending_targets(prefix,position_rows,order_rows)
            self._promote_pending_break_even_triggers(prefix,position_rows,order_rows)
            changed=False
            for position in position_rows:
                key=(*prefix,int(position.ticket))
                trigger=self.break_even_triggers.get(key)
                if trigger is None:continue
                if trigger["status"] not in ("active","retry") or trigger["price"] is None or time.time()<trigger["retryAfter"]:continue
                quote=self.mt5.symbol_info_tick(position.symbol)
                if quote is None or time.time()*1000-int(quote.time_msc)>15000:continue
                sign=1 if position.type==self.mt5.POSITION_TYPE_BUY else -1
                exit_price=quote.bid if sign==1 else quote.ask
                if (exit_price-trigger["price"])*sign>=0:
                    trigger["status"]="executing"
                    break_even_jobs.append((key,trigger,float(position.price_open)))
                    changed=True
            if changed:self._save_break_even_triggers()
            for key,levels in list(self.targets.items()):
                if key[:2]!=prefix:continue
                rows=self.mt5.positions_get(ticket=key[2])
                if rows is None:continue
                if not rows:
                    self.targets.pop(key,None)
                    self._save_targets_key(key)
                    self.cached=None
                    continue
                position=rows[0];quote=self.mt5.symbol_info_tick(position.symbol)
                if quote is None or time.time()*1000-int(quote.time_msc)>15000:continue
                sign=1 if position.type==self.mt5.POSITION_TYPE_BUY else -1
                exit_price=quote.bid if sign==1 else quote.ask
                key_changed=False
                for target in sorted(levels,key=lambda target:target["price"]*sign):
                    if target["status"]=="active" and (exit_price-target["price"])*sign>=0:
                        target["status"]="executing";jobs.append((key,target));self.cached=None;key_changed=True
                if key_changed:
                    self._save_targets_key(key)
        for key,trigger,entry in break_even_jobs:
            try:
                self.execute(TradeInput(requestId=f"be-{uuid4().hex}",
                    login=key[0],server=key[1],action="modify-position",ticket=key[2],stopLoss=entry))
                with self.lock.background():
                    trigger["status"]="done";trigger["price"]=None;trigger["retryAfter"]=0;trigger.pop("error",None)
                    self._save_break_even_triggers();self.cached=None
            except Exception as error:
                with self.lock.background():
                    trigger["status"]="retry";trigger["retryAfter"]=time.time()+1
                    trigger["error"]=getattr(error,"detail",str(error))
                    self._save_break_even_triggers();self.cached=None
        for key,target in jobs:
            try:
                result=self.execute(TradeInput(requestId=target["requestId"],login=key[0],server=key[1],action="close",ticket=key[2],quantity=target["quantity"]))
                with self.lock.background():
                    if result["retcode"]==self.mt5.TRADE_RETCODE_DONE_PARTIAL:
                        target["status"]="error";target["error"]="Broker partially filled this target. Review MT5 before resuming."
                    else:
                        remaining_levels=[level for level in self.targets.get(key,[]) if level["id"]!=target["id"]]
                        if remaining_levels:
                            self.targets[key]=remaining_levels
                        else:
                            self.targets.pop(key,None)
                    self._save_targets_key(key)
                    self.cached=None
            except Exception as error:
                with self.lock.background():
                    target["status"]="error";target["error"]=getattr(error,"detail",str(error))
                    self._save_targets_key(key)
                    self.cached=None

    async def watch_targets(self):
        from BE.monitor_retry import MonitorRetry
        from BE.mt5_instances import on_handles_changed, handles
        from BE.mt5_connection import default_enabled

        retry = MonitorRetry()
        loop, changed = asyncio.get_running_loop(), asyncio.Event()

        def configuration():
            return (
                default_enabled(),
                tuple(
                    (h.id, h.descriptor().get("connected"), h.descriptor().get("role"))
                    for h in handles()
                ),
            )

        signaled = [configuration()]

        def signal():
            current = configuration()
            if current != signaled[0] and not loop.is_closed():
                signaled[0] = current
                loop.call_soon_threadsafe(changed.set)

        unsubscribe = on_handles_changed(signal)
        previous = None
        try:
            while True:
                changed.clear()
                signature = configuration()
                if signature != previous:
                    retry.success()
                    previous = signature
                delay = 1.0
                if self.targets or self.pending_targets or self.break_even_triggers:
                    try:
                        if not default_enabled():
                            raise HTTPException(503, {"code": "default_not_configured"})
                        await asyncio.to_thread(self.check_targets)
                        retry.success()
                        delay = 0.1
                    except asyncio.CancelledError:
                        raise
                    except Exception as error:
                        delay = retry.fail(error)
                try:
                    await asyncio.wait_for(changed.wait(), timeout=delay)
                except asyncio.TimeoutError:
                    pass
        finally:
            unsubscribe()


def mount_live_trading(app, trading):
    from BE.workspace_identity import workspace_owner
    from BE.trading_sessions import state as routed_state, trade as routed_trade, market_provider, current_mode
    task=None
    @app.on_event("startup")
    async def start_targets():
        nonlocal task
        task=asyncio.create_task(trading.watch_targets())

    @app.on_event("shutdown")
    async def stop_targets():
        if task:
            task.cancel()
            try:await task
            except asyncio.CancelledError:pass
    @app.get("/api/mt5/state")
    def state(owner=Depends(workspace_owner), authorization: str | None = Header(default=None), market=Depends(market_provider)):
        return routed_state(owner, authorization, market)

    @app.get("/api/mt5/orders")
    def orders(owner=Depends(workspace_owner), authorization: str | None = Header(default=None), market=Depends(market_provider)):
        return routed_state(owner, authorization, market)["orders"]

    @app.post("/api/mt5/trade")
    def trade(body: TradeInput, request: Request, owner=Depends(workspace_owner), authorization: str | None = Header(default=None), market=Depends(market_provider)):
        check_origin(request.headers.get("origin"))
        return routed_trade(body, owner, authorization, market)

    @app.websocket("/ws/mt5/account")
    async def account_stream(socket: WebSocket):
        try:
            check_origin(socket.headers.get("origin"))
            user = require_live_access(socket.headers.get("authorization"))
            if current_mode(f"user:{user['id']}", True) != 'live':
                raise HTTPException(403, 'Select live trading before opening a broker account stream.')
        except HTTPException:
            await socket.close(code=1008)
            return
        await socket.accept()
        previous = None
        heartbeat = 0
        try:
            while True:
                user = require_live_access(socket.headers.get("authorization"))
                if current_mode(f"user:{user['id']}", True) != 'live':
                    raise HTTPException(403, 'Trading mode changed.')
                payload = await asyncio.to_thread(trading.snapshot)
                signature = json.dumps({key:value for key,value in payload.items() if key!="asOf"}, separators=(",", ":"))
                if signature != previous:
                    await asyncio.wait_for(socket.send_json(payload), timeout=2)
                    previous, heartbeat = signature, time.monotonic()
                elif time.monotonic()-heartbeat >= 5:
                    await asyncio.wait_for(socket.send_json({"eventType": "TradingHeartbeat"}), timeout=2)
                    heartbeat = time.monotonic()
                await asyncio.sleep(.5)
        except asyncio.CancelledError:
            raise
        except Exception:
            try:
                await socket.close()
            except Exception:
                pass
