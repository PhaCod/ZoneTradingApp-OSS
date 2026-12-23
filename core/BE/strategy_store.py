"""SQLite Single Source of Truth for Strategy Registry, Backtest History,
Strategy-Attributed Order History & Realtime Event Bus (Issue #38).
"""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
from datetime import datetime, timezone
import json
import math
import re
import threading
from typing import Any, Iterator
from uuid import uuid4

from BE.workspace_storage import connection as _workspace_connection

MAX_MT5_COMMENT_LEN = 31
_TAG_RE = re.compile(r"zt:(str_[a-zA-Z0-9]+)(?::([a-zA-Z0-9_-]+))?")

VALID_ENGINES = frozenset({"pine", "python_sdk"})
VALID_LIFECYCLE = frozenset(
    {"draft", "backtested", "paper_running", "live_running", "paused", "stopped"}
)
VALID_BACKTEST_MODES = frozenset(
    {"single_pine", "multi_asset", "walk_forward", "param_sweep"}
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sanitize_finite(obj: Any) -> Any:
    """Recursively replace non-finite floats (NaN/Inf) with None so JSON is allow_nan=False safe."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {str(k): _sanitize_finite(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_finite(v) for v in obj]
    return obj


def _dumps_finite(obj: Any) -> str:
    return json.dumps(_sanitize_finite(obj), ensure_ascii=False, allow_nan=False)


def format_strategy_order_tag(strategy_id: str, seq: str | int | None = None) -> str:
    """Build a compact <= 31-char attribution tag (e.g. ``zt:str_a1b2c3:01``) safe for MT5 comment & client_order_id."""
    clean_sid = re.sub(r"[^a-zA-Z0-9_]", "", str(strategy_id or "").strip())
    if not clean_sid:
        raise ValueError("strategy_id must be non-empty.")
    if not clean_sid.startswith("str_"):
        clean_sid = f"str_{clean_sid}"
    prefix = f"zt:{clean_sid[:18]}"
    if seq is not None and str(seq).strip():
        clean_seq = re.sub(r"[^a-zA-Z0-9_-]", "", str(seq).strip())
        room = MAX_MT5_COMMENT_LEN - len(prefix) - 1
        if room > 0 and clean_seq:
            return f"{prefix}:{clean_seq[:room]}"
    return prefix[:MAX_MT5_COMMENT_LEN]


def parse_strategy_id_from_tag(tag: str | None) -> str | None:
    """Extract the embedded ``str_...`` prefix from a broker comment or ``client_order_id``."""
    if not tag:
        return None
    match = _TAG_RE.search(str(tag))
    return match.group(1) if match else None


# --- Lightweight Realtime Event Bus ------------------------------------------

_event_lock = threading.Lock()
_subscribers: dict[str, set[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any]]]]] = {}


def emit_strategy_event(owner_id: str, event_type: str, payload: dict[str, Any]) -> None:
    """Broadcast a lightweight strategy event to subscribed WebSocket clients of ``owner_id``."""
    envelope = {
        "eventType": event_type,
        "timestamp": _now_iso(),
        "data": _sanitize_finite(payload),
    }
    with _event_lock:
        targets = list(_subscribers.get(owner_id, ()))
    for loop, queue in targets:
        if loop.is_closed():
            continue
        try:
            loop.call_soon_threadsafe(queue.put_nowait, envelope)
        except Exception:
            pass


def subscribe_strategy_events(
    owner_id: str, loop: asyncio.AbstractEventLoop
) -> tuple[asyncio.Queue[dict[str, Any]], Any]:
    queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=128)
    entry = (loop, queue)
    with _event_lock:
        _subscribers.setdefault(owner_id, set()).add(entry)

    def _unsubscribe() -> None:
        with _event_lock:
            subs = _subscribers.get(owner_id)
            if subs is not None:
                subs.discard(entry)
                if not subs:
                    _subscribers.pop(owner_id, None)

    return queue, _unsubscribe


# --- SQLite Schema & CRUD -----------------------------------------------------


@contextmanager
def _store_connection() -> Iterator[Any]:
    with _workspace_connection() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS strategies (
                id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                name TEXT NOT NULL,
                engine TEXT NOT NULL DEFAULT 'pine',
                symbol TEXT NOT NULL,
                timeframe TEXT NOT NULL,
                lifecycle_status TEXT NOT NULL DEFAULT 'draft',
                created_by_actor TEXT NOT NULL DEFAULT 'human',
                created_by_label TEXT NOT NULL DEFAULT 'Manual',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_strategies_owner_updated
                ON strategies(owner_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS strategy_versions (
                id TEXT PRIMARY KEY,
                strategy_id TEXT NOT NULL,
                owner_id TEXT NOT NULL,
                version_number INTEGER NOT NULL,
                source_code TEXT NOT NULL,
                params_json TEXT NOT NULL,
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                UNIQUE(strategy_id, version_number)
            );
            CREATE INDEX IF NOT EXISTS idx_strategy_versions_strat
                ON strategy_versions(strategy_id, owner_id, version_number DESC);

            CREATE TABLE IF NOT EXISTS backtest_runs (
                id TEXT PRIMARY KEY,
                strategy_id TEXT NOT NULL,
                strategy_version_id TEXT,
                owner_id TEXT NOT NULL,
                mode TEXT NOT NULL DEFAULT 'single_pine',
                symbol_or_basket TEXT NOT NULL,
                timeframe TEXT NOT NULL,
                metrics_json TEXT NOT NULL,
                equity_curve_json TEXT NOT NULL,
                trades_json TEXT NOT NULL,
                overfit_risk_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_backtest_runs_strat_created
                ON backtest_runs(owner_id, strategy_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS strategy_orders (
                id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                strategy_id TEXT NOT NULL,
                strategy_version_id TEXT,
                deployment_id TEXT,
                account_key TEXT NOT NULL DEFAULT 'paper',
                trade_mode TEXT NOT NULL DEFAULT 'PAPER',
                client_order_id TEXT NOT NULL,
                broker_order_id TEXT,
                symbol TEXT NOT NULL,
                side TEXT NOT NULL,
                quantity REAL NOT NULL,
                entry_price REAL,
                exit_price REAL,
                commission REAL NOT NULL DEFAULT 0.0,
                swap REAL NOT NULL DEFAULT 0.0,
                slippage REAL NOT NULL DEFAULT 0.0,
                realized_pnl REAL NOT NULL DEFAULT 0.0,
                status TEXT NOT NULL DEFAULT 'submitted',
                signal_reason TEXT NOT NULL DEFAULT '',
                actor_type TEXT NOT NULL DEFAULT 'agent',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_strategy_orders_strat_created
                ON strategy_orders(owner_id, strategy_id, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_strategy_orders_client_id
                ON strategy_orders(owner_id, client_order_id);
            """
        )
        # Issue #23 additive migration: strategy_spec_json & is_oos_metrics_json on strategy_versions
        existing_cols = {
            row["name"]
            for row in db.execute("PRAGMA table_info(strategy_versions)").fetchall()
        }
        if "strategy_spec_json" not in existing_cols:
            db.execute(
                "ALTER TABLE strategy_versions ADD COLUMN strategy_spec_json TEXT NOT NULL DEFAULT '{}'"
            )
        if "is_oos_metrics_json" not in existing_cols:
            db.execute(
                "ALTER TABLE strategy_versions ADD COLUMN is_oos_metrics_json TEXT NOT NULL DEFAULT '{}'"
            )
        yield db


def _serialize_strategy(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "ownerId": row["owner_id"],
        "name": row["name"],
        "engine": row["engine"],
        "symbol": row["symbol"],
        "timeframe": row["timeframe"],
        "lifecycleStatus": row["lifecycle_status"],
        "createdByActor": row["created_by_actor"],
        "createdByLabel": row["created_by_label"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def _serialize_version(row: Any) -> dict[str, Any]:
    keys = row.keys() if hasattr(row, "keys") else ()
    spec_raw = row["strategy_spec_json"] if "strategy_spec_json" in keys else "{}"
    is_oos_raw = row["is_oos_metrics_json"] if "is_oos_metrics_json" in keys else "{}"
    return {
        "id": row["id"],
        "strategyId": row["strategy_id"],
        "versionNumber": int(row["version_number"]),
        "sourceCode": row["source_code"],
        "params": json.loads(row["params_json"]) if row["params_json"] else {},
        "strategySpec": json.loads(spec_raw) if spec_raw else {},
        "isOosMetrics": json.loads(is_oos_raw) if is_oos_raw else {},
        "notes": row["notes"],
        "createdAt": row["created_at"],
    }


def _serialize_backtest(row: Any, *, include_curves: bool = True) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "id": row["id"],
        "strategyId": row["strategy_id"],
        "strategyVersionId": row["strategy_version_id"],
        "mode": row["mode"],
        "symbolOrBasket": row["symbol_or_basket"],
        "timeframe": row["timeframe"],
        "metrics": json.loads(row["metrics_json"]) if row["metrics_json"] else {},
        "overfitRisk": json.loads(row["overfit_risk_json"]) if row["overfit_risk_json"] else {},
        "createdAt": row["created_at"],
    }
    if include_curves:
        payload["equityCurve"] = (
            json.loads(row["equity_curve_json"]) if row["equity_curve_json"] else []
        )
        payload["trades"] = json.loads(row["trades_json"]) if row["trades_json"] else []
    return payload


def _serialize_order(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "strategyId": row["strategy_id"],
        "strategyVersionId": row["strategy_version_id"],
        "deploymentId": row["deployment_id"],
        "accountKey": row["account_key"],
        "tradeMode": row["trade_mode"],
        "clientOrderId": row["client_order_id"],
        "brokerOrderId": row["broker_order_id"],
        "symbol": row["symbol"],
        "side": row["side"],
        "quantity": float(row["quantity"]),
        "entryPrice": row["entry_price"],
        "exitPrice": row["exit_price"],
        "commission": float(row["commission"]),
        "swap": float(row["swap"]),
        "slippage": float(row["slippage"]),
        "realizedPnl": float(row["realized_pnl"]),
        "status": row["status"],
        "signalReason": row["signal_reason"],
        "actorType": row["actor_type"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def create_strategy(
    owner_id: str,
    *,
    name: str,
    symbol: str,
    timeframe: str = "1h",
    engine: str = "pine",
    lifecycle_status: str = "draft",
    created_by_actor: str = "human",
    created_by_label: str = "Manual",
    source_code: str | None = None,
    params: dict[str, Any] | None = None,
    notes: str = "",
    strategy_id: str | None = None,
) -> dict[str, Any]:
    if engine not in VALID_ENGINES:
        raise ValueError(f"Unsupported engine: {engine}")
    if lifecycle_status not in VALID_LIFECYCLE:
        raise ValueError(f"Unsupported lifecycle_status: {lifecycle_status}")
    sid = (strategy_id or f"str_{uuid4().hex[:12]}").strip()
    now = _now_iso()
    with _store_connection() as db:
        db.execute(
            """INSERT INTO strategies(
                id, owner_id, name, engine, symbol, timeframe, lifecycle_status,
                created_by_actor, created_by_label, created_at, updated_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                sid,
                owner_id,
                name.strip(),
                engine,
                symbol.strip(),
                timeframe.strip(),
                lifecycle_status,
                created_by_actor,
                created_by_label,
                now,
                now,
            ),
        )
        version = None
        if source_code is not None:
            vid = f"sv_{uuid4().hex[:12]}"
            db.execute(
                """INSERT INTO strategy_versions(
                    id, strategy_id, owner_id, version_number, source_code, params_json, notes, created_at
                ) VALUES(?, ?, ?, 1, ?, ?, ?, ?)""",
                (vid, sid, owner_id, source_code, _dumps_finite(params or {}), notes, now),
            )
            version = {
                "id": vid,
                "strategyId": sid,
                "versionNumber": 1,
                "sourceCode": source_code,
                "params": _sanitize_finite(params or {}),
                "notes": notes,
                "createdAt": now,
            }
    record = {
        "id": sid,
        "ownerId": owner_id,
        "name": name.strip(),
        "engine": engine,
        "symbol": symbol.strip(),
        "timeframe": timeframe.strip(),
        "lifecycleStatus": lifecycle_status,
        "createdByActor": created_by_actor,
        "createdByLabel": created_by_label,
        "createdAt": now,
        "updatedAt": now,
    }
    if version is not None:
        record["latestVersion"] = version
    emit_strategy_event(owner_id, "strategy_updated", {"strategyId": sid, "action": "created"})
    return record


def add_strategy_version(
    owner_id: str,
    strategy_id: str,
    *,
    source_code: str,
    params: dict[str, Any] | None = None,
    strategy_spec: dict[str, Any] | None = None,
    is_oos_metrics: dict[str, Any] | None = None,
    notes: str = "",
) -> dict[str, Any]:
    now = _now_iso()
    vid = f"sv_{uuid4().hex[:12]}"
    with _store_connection() as db:
        owner_row = db.execute(
            "SELECT 1 FROM strategies WHERE id=? AND owner_id=?",
            (strategy_id, owner_id),
        ).fetchone()
        if not owner_row:
            raise KeyError(f"Strategy '{strategy_id}' not found.")
        max_ver = db.execute(
            "SELECT COALESCE(MAX(version_number), 0) AS m FROM strategy_versions WHERE strategy_id=? AND owner_id=?",
            (strategy_id, owner_id),
        ).fetchone()["m"]
        next_ver = int(max_ver) + 1
        db.execute(
            """INSERT INTO strategy_versions(
                id, strategy_id, owner_id, version_number, source_code, params_json,
                strategy_spec_json, is_oos_metrics_json, notes, created_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                vid,
                strategy_id,
                owner_id,
                next_ver,
                source_code,
                _dumps_finite(params or {}),
                _dumps_finite(strategy_spec or {}),
                _dumps_finite(is_oos_metrics or {}),
                notes,
                now,
            ),
        )
        db.execute(
            "UPDATE strategies SET updated_at=? WHERE id=? AND owner_id=?",
            (now, strategy_id, owner_id),
        )
    emit_strategy_event(
        owner_id,
        "strategy_updated",
        {"strategyId": strategy_id, "versionId": vid, "versionNumber": next_ver},
    )
    return {
        "id": vid,
        "strategyId": strategy_id,
        "versionNumber": next_ver,
        "sourceCode": source_code,
        "params": _sanitize_finite(params or {}),
        "strategySpec": _sanitize_finite(strategy_spec or {}),
        "isOosMetrics": _sanitize_finite(is_oos_metrics or {}),
        "notes": notes,
        "createdAt": now,
    }


def list_strategies(
    owner_id: str,
    *,
    status: str | None = None,
    created_by: str | None = None,
    symbol: str | None = None,
    engine: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> list[dict[str, Any]]:
    clauses = ["owner_id = ?"]
    params: list[Any] = [owner_id]
    if status:
        clauses.append("lifecycle_status = ?")
        params.append(status)
    if created_by:
        clauses.append("(created_by_actor = ? OR created_by_label = ?)")
        params.extend([created_by, created_by])
    if symbol:
        clauses.append("symbol = ?")
        params.append(symbol)
    if engine:
        clauses.append("engine = ?")
        params.append(engine)
    safe_limit = max(1, min(200, int(limit)))
    safe_offset = max(0, int(offset))
    with _store_connection() as db:
        rows = db.execute(
            f"""SELECT * FROM strategies
            WHERE {' AND '.join(clauses)}
            ORDER BY updated_at DESC, rowid DESC
            LIMIT ? OFFSET ?""",
            (*params, safe_limit, safe_offset),
        ).fetchall()
    return [_serialize_strategy(r) for r in rows]


def get_strategy_detail(owner_id: str, strategy_id: str) -> dict[str, Any] | None:
    with _store_connection() as db:
        row = db.execute(
            "SELECT * FROM strategies WHERE id=? AND owner_id=?",
            (strategy_id, owner_id),
        ).fetchone()
        if not row:
            return None
        versions = [
            _serialize_version(v)
            for v in db.execute(
                """SELECT * FROM strategy_versions
                WHERE strategy_id=? AND owner_id=?
                ORDER BY version_number DESC""",
                (strategy_id, owner_id),
            ).fetchall()
        ]
        bt_row = db.execute(
            """SELECT * FROM backtest_runs
            WHERE strategy_id=? AND owner_id=?
            ORDER BY created_at DESC, rowid DESC LIMIT 1""",
            (strategy_id, owner_id),
        ).fetchone()
        stats_row = db.execute(
            """SELECT COUNT(*) AS total_orders,
                      COALESCE(SUM(realized_pnl), 0.0) AS total_pnl,
                      COALESCE(SUM(commission), 0.0) AS total_commission
               FROM strategy_orders
               WHERE strategy_id=? AND owner_id=?""",
            (strategy_id, owner_id),
        ).fetchone()
    return {
        **_serialize_strategy(row),
        "versions": versions,
        "latestBacktest": _serialize_backtest(bt_row, include_curves=False) if bt_row else None,
        "orderStats": {
            "totalOrders": int(stats_row["total_orders"]),
            "totalRealizedPnl": float(stats_row["total_pnl"]),
            "totalCommission": float(stats_row["total_commission"]),
        },
    }


def record_backtest_run(
    owner_id: str,
    *,
    strategy_id: str,
    strategy_version_id: str | None = None,
    mode: str = "single_pine",
    symbol_or_basket: str,
    timeframe: str,
    metrics: dict[str, Any],
    equity_curve: list[Any] | None = None,
    trades: list[Any] | None = None,
    overfit_risk: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if mode not in VALID_BACKTEST_MODES:
        raise ValueError(f"Unsupported backtest mode: {mode}")
    rid = f"bt_{uuid4().hex[:14]}"
    now = _now_iso()
    with _store_connection() as db:
        db.execute(
            """INSERT INTO backtest_runs(
                id, strategy_id, strategy_version_id, owner_id, mode,
                symbol_or_basket, timeframe, metrics_json, equity_curve_json,
                trades_json, overfit_risk_json, created_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                rid,
                strategy_id,
                strategy_version_id,
                owner_id,
                mode,
                symbol_or_basket,
                timeframe,
                _dumps_finite(metrics or {}),
                _dumps_finite(equity_curve or []),
                _dumps_finite(trades or []),
                _dumps_finite(overfit_risk or {}),
                now,
            ),
        )
        db.execute(
            """UPDATE strategies
            SET lifecycle_status = CASE WHEN lifecycle_status='draft' THEN 'backtested' ELSE lifecycle_status END,
                updated_at = ?
            WHERE id=? AND owner_id=?""",
            (now, strategy_id, owner_id),
        )
    emit_strategy_event(
        owner_id,
        "backtest_completed",
        {"backtestId": rid, "strategyId": strategy_id, "mode": mode},
    )
    return {
        "id": rid,
        "strategyId": strategy_id,
        "strategyVersionId": strategy_version_id,
        "mode": mode,
        "symbolOrBasket": symbol_or_basket,
        "timeframe": timeframe,
        "metrics": _sanitize_finite(metrics or {}),
        "overfitRisk": _sanitize_finite(overfit_risk or {}),
        "createdAt": now,
    }


def list_backtest_runs(
    owner_id: str,
    strategy_id: str,
    *,
    limit: int = 100,
    offset: int = 0,
    include_curves: bool = False,
) -> list[dict[str, Any]]:
    safe_limit = max(1, min(500, int(limit)))
    safe_offset = max(0, int(offset))
    cols = (
        "*"
        if include_curves
        else "id, strategy_id, strategy_version_id, owner_id, mode, symbol_or_basket, timeframe, metrics_json, overfit_risk_json, created_at"
    )
    with _store_connection() as db:
        rows = db.execute(
            f"""SELECT {cols} FROM backtest_runs
            WHERE owner_id=? AND strategy_id=?
            ORDER BY created_at DESC, rowid DESC
            LIMIT ? OFFSET ?""",
            (owner_id, strategy_id, safe_limit, safe_offset),
        ).fetchall()
    return [_serialize_backtest(r, include_curves=include_curves) for r in rows]


def record_strategy_order(
    owner_id: str,
    *,
    strategy_id: str,
    strategy_version_id: str | None = None,
    deployment_id: str | None = None,
    account_key: str = "paper",
    trade_mode: str = "PAPER",
    client_order_id: str,
    broker_order_id: str | None = None,
    symbol: str,
    side: str,
    quantity: float,
    entry_price: float | None = None,
    exit_price: float | None = None,
    commission: float = 0.0,
    swap: float = 0.0,
    slippage: float = 0.0,
    realized_pnl: float = 0.0,
    status: str = "submitted",
    signal_reason: str = "",
    actor_type: str = "agent",
) -> dict[str, Any]:
    oid = f"so_{uuid4().hex[:14]}"
    now = _now_iso()
    with _store_connection() as db:
        db.execute(
            """INSERT INTO strategy_orders(
                id, owner_id, strategy_id, strategy_version_id, deployment_id,
                account_key, trade_mode, client_order_id, broker_order_id,
                symbol, side, quantity, entry_price, exit_price,
                commission, swap, slippage, realized_pnl, status,
                signal_reason, actor_type, created_at, updated_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                oid,
                owner_id,
                strategy_id,
                strategy_version_id,
                deployment_id,
                account_key,
                str(trade_mode).upper(),
                client_order_id,
                broker_order_id,
                symbol,
                str(side).upper(),
                float(quantity),
                entry_price,
                exit_price,
                float(commission),
                float(swap),
                float(slippage),
                float(realized_pnl),
                status,
                signal_reason,
                actor_type,
                now,
                now,
            ),
        )
    emit_strategy_event(
        owner_id,
        "strategy_order_updated",
        {"orderId": oid, "strategyId": strategy_id, "clientOrderId": client_order_id, "status": status},
    )
    return {
        "id": oid,
        "strategyId": strategy_id,
        "strategyVersionId": strategy_version_id,
        "deploymentId": deployment_id,
        "accountKey": account_key,
        "tradeMode": str(trade_mode).upper(),
        "clientOrderId": client_order_id,
        "brokerOrderId": broker_order_id,
        "symbol": symbol,
        "side": str(side).upper(),
        "quantity": float(quantity),
        "entryPrice": entry_price,
        "exitPrice": exit_price,
        "commission": float(commission),
        "swap": float(swap),
        "slippage": float(slippage),
        "realizedPnl": float(realized_pnl),
        "status": status,
        "signalReason": signal_reason,
        "actorType": actor_type,
        "createdAt": now,
        "updatedAt": now,
    }


def list_strategy_orders(
    owner_id: str,
    strategy_id: str,
    *,
    trade_mode: str | None = None,
    status: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[dict[str, Any]]:
    clauses = ["owner_id = ?", "strategy_id = ?"]
    params: list[Any] = [owner_id, strategy_id]
    if trade_mode:
        clauses.append("trade_mode = ?")
        params.append(trade_mode.strip().upper())
    if status:
        clauses.append("status = ?")
        params.append(status.strip())
    safe_limit = max(1, min(500, int(limit)))
    safe_offset = max(0, int(offset))
    with _store_connection() as db:
        rows = db.execute(
            f"""SELECT * FROM strategy_orders
            WHERE {' AND '.join(clauses)}
            ORDER BY created_at DESC, rowid DESC
            LIMIT ? OFFSET ?""",
            (*params, safe_limit, safe_offset),
        ).fetchall()
    return [_serialize_order(r) for r in rows]


# --- Issue #23: Lifecycle State Machine, Version Diff, Rollback & Trade Q&A ---

_LIFECYCLE_TRANSITIONS: dict[str, frozenset[str]] = {
    "draft": frozenset({"validated", "paused", "stopped"}),
    "validated": frozenset({"backtested", "draft", "paused", "stopped"}),
    "backtested": frozenset({"paper_running", "validated", "paused", "stopped"}),
    "paper_running": frozenset({"live_proposed", "paused", "stopped"}),
    "live_proposed": frozenset({"live_running", "paper_running", "paused", "stopped"}),
    "live_running": frozenset({"paused", "stopped"}),
    "paused": frozenset({"draft", "validated", "backtested", "paper_running", "stopped"}),
    "stopped": frozenset({"draft", "validated", "backtested"}),
}


def promote_strategy_lifecycle(
    owner_id: str,
    strategy_id: str,
    target_status: str,
) -> dict[str, Any]:
    """Promote strategy lifecycle along draft -> validated -> backtested -> paper_running -> live_proposed.

    Raises KeyError if not owned/found, ValueError if transition is illegal (e.g. skipping backtest).
    """
    target = str(target_status or "").strip().lower()
    if target not in _LIFECYCLE_TRANSITIONS:
        raise ValueError(f"Unknown lifecycle status '{target_status}'.")

    now = _now_iso()
    with _store_connection() as db:
        row = db.execute(
            "SELECT * FROM strategies WHERE id=? AND owner_id=?",
            (strategy_id, owner_id),
        ).fetchone()
        if not row:
            raise KeyError(f"Strategy '{strategy_id}' not found.")
        current = str(row["lifecycle_status"] or "draft").lower()
        if target != current and target not in _LIFECYCLE_TRANSITIONS.get(current, frozenset()):
            raise ValueError(
                f"Illegal lifecycle transition '{current}' -> '{target}'. "
                f"Allowed next states: {sorted(_LIFECYCLE_TRANSITIONS.get(current, frozenset()))}."
            )
        db.execute(
            "UPDATE strategies SET lifecycle_status=?, updated_at=? WHERE id=? AND owner_id=?",
            (target, now, strategy_id, owner_id),
        )
        updated = db.execute(
            "SELECT * FROM strategies WHERE id=? AND owner_id=?",
            (strategy_id, owner_id),
        ).fetchone()

    emit_strategy_event(
        owner_id,
        "strategy_updated",
        {"strategyId": strategy_id, "lifecycleStatus": target, "action": "promoted"},
    )
    return _serialize_strategy(updated)


def diff_strategy_versions(
    owner_id: str,
    strategy_id: str,
    from_version: int,
    to_version: int,
) -> dict[str, Any]:
    """Compute unified line diff and IS/OOS metrics delta between two versions of an owned strategy."""
    import difflib

    with _store_connection() as db:
        v_from = db.execute(
            "SELECT * FROM strategy_versions WHERE strategy_id=? AND owner_id=? AND version_number=?",
            (strategy_id, owner_id, int(from_version)),
        ).fetchone()
        v_to = db.execute(
            "SELECT * FROM strategy_versions WHERE strategy_id=? AND owner_id=? AND version_number=?",
            (strategy_id, owner_id, int(to_version)),
        ).fetchone()

    if not v_from or not v_to:
        raise KeyError(
            f"Version {from_version} or {to_version} not found for strategy '{strategy_id}'."
        )

    s_from = _serialize_version(v_from)
    s_to = _serialize_version(v_to)
    diff_lines = list(
        difflib.unified_diff(
            (s_from["sourceCode"] or "").splitlines(),
            (s_to["sourceCode"] or "").splitlines(),
            fromfile=f"v{from_version}",
            tofile=f"v{to_version}",
            lineterm="",
        )
    )

    m_from = s_from.get("isOosMetrics") or {}
    m_to = s_to.get("isOosMetrics") or {}
    metrics_delta: dict[str, Any] = {}
    for k in sorted(set(m_from.keys()) | set(m_to.keys())):
        a, b = m_from.get(k), m_to.get(k)
        if isinstance(a, (int, float)) and isinstance(b, (int, float)):
            metrics_delta[k] = round(float(b) - float(a), 6)
        elif a != b:
            metrics_delta[k] = {"from": a, "to": b}

    return _sanitize_finite(
        {
            "strategyId": strategy_id,
            "fromVersion": int(from_version),
            "toVersion": int(to_version),
            "unifiedDiff": diff_lines,
            "addedLines": sum(1 for ln in diff_lines if ln.startswith("+") and not ln.startswith("+++")),
            "removedLines": sum(1 for ln in diff_lines if ln.startswith("-") and not ln.startswith("---")),
            "metricsDelta": metrics_delta,
        }
    )


def rollback_strategy_version(
    owner_id: str,
    strategy_id: str,
    target_version: int,
    *,
    notes: str = "",
) -> dict[str, Any]:
    """Create a new version cloning ``target_version`` (preserves immutable audit history)."""
    with _store_connection() as db:
        row = db.execute(
            "SELECT * FROM strategy_versions WHERE strategy_id=? AND owner_id=? AND version_number=?",
            (strategy_id, owner_id, int(target_version)),
        ).fetchone()
    if not row:
        raise KeyError(
            f"Target version {target_version} not found for strategy '{strategy_id}'."
        )
    src = _serialize_version(row)
    note_text = notes.strip() or f"Rollback to v{target_version}"
    return add_strategy_version(
        owner_id,
        strategy_id,
        source_code=src["sourceCode"],
        params=src["params"],
        strategy_spec=src.get("strategySpec") or {},
        is_oos_metrics=src.get("isOosMetrics") or {},
        notes=note_text,
    )


def inspect_backtest_trade(
    owner_id: str,
    backtest_id: str,
    trade_index: int,
    *,
    bars: list[dict[str, Any]] | None = None,
    source_code: str | None = None,
) -> dict[str, Any]:
    """Extract grounded context for a specific backtest trade:
    - Candle window ``[entryBar-5 .. exitBar+2]``
    - Deterministic ``verifiedFacts`` with stable ``factId`` citations
    - OpenMobius RAG references (best-effort)
    - Exact Pine source lines matching entry/exit/SL/TP keywords (0 hallucination)
    """
    with _store_connection() as db:
        bt_row = db.execute(
            "SELECT * FROM backtest_runs WHERE id=? AND owner_id=?",
            (backtest_id, owner_id),
        ).fetchone()
        if not bt_row:
            raise KeyError(f"Backtest '{backtest_id}' not found.")

        version_source = source_code or ""
        if not version_source:
            ver_row = None
            if bt_row["strategy_version_id"]:
                ver_row = db.execute(
                    "SELECT source_code FROM strategy_versions WHERE id=? AND owner_id=?",
                    (bt_row["strategy_version_id"], owner_id),
                ).fetchone()
            if not ver_row:
                ver_row = db.execute(
                    """SELECT source_code FROM strategy_versions
                    WHERE strategy_id=? AND owner_id=?
                    ORDER BY version_number DESC LIMIT 1""",
                    (bt_row["strategy_id"], owner_id),
                ).fetchone()
            if ver_row:
                version_source = str(ver_row["source_code"] or "")

    bt = _serialize_backtest(bt_row, include_curves=True)
    trades = bt.get("trades") or []
    idx = int(trade_index)
    if idx < 0 or idx >= len(trades):
        raise IndexError(f"tradeIndex {idx} out of range (total trades={len(trades)}).")

    trade = dict(trades[idx])
    entry_bar = int(trade.get("entryBar", trade.get("entry_bar", 0)) or 0)
    exit_bar = int(trade.get("exitBar", trade.get("exit_bar", entry_bar)) or entry_bar)
    win_start = max(0, entry_bar - 5)
    win_end = exit_bar + 2

    bar_window: list[dict[str, Any]] = []
    if bars:
        clamped_end = min(len(bars) - 1, win_end)
        for bi in range(win_start, clamped_end + 1):
            b = dict(bars[bi])
            b["barIndex"] = bi
            bar_window.append(b)

    # Deterministic verified facts with explicit factIds
    verified_facts: list[dict[str, Any]] = [
        {
            "factId": f"bt:{backtest_id}:t{idx}:entry",
            "kind": "trade_entry",
            "barIndex": entry_bar,
            "side": trade.get("side", "BUY"),
            "price": trade.get("entryPrice", trade.get("entry_price")),
            "reason": trade.get("reason", trade.get("entryReason", "")),
        },
        {
            "factId": f"bt:{backtest_id}:t{idx}:exit",
            "kind": "trade_exit",
            "barIndex": exit_bar,
            "price": trade.get("exitPrice", trade.get("exit_price")),
            "pnl": trade.get("pnl", trade.get("netProfit", 0.0)),
        },
    ]
    if bar_window:
        highs = [float(b.get("high", b.get("h", 0.0))) for b in bar_window]
        lows = [float(b.get("low", b.get("l", 0.0))) for b in bar_window]
        verified_facts.append(
            {
                "factId": f"bt:{backtest_id}:t{idx}:window_range",
                "kind": "candle_window_range",
                "fromBar": win_start,
                "toBar": win_start + len(bar_window) - 1,
                "windowHigh": max(highs),
                "windowLow": min(lows),
            }
        )

    # Extract exact Pine source lines mentioning strategy.entry / strategy.exit / strategy.close / stop / limit
    pine_lines: list[dict[str, Any]] = []
    if version_source:
        for line_no, text in enumerate(version_source.splitlines(), start=1):
            lower = text.lower()
            if any(
                kw in lower
                for kw in (
                    "strategy.entry",
                    "strategy.exit",
                    "strategy.close",
                    "ta.crossover",
                    "ta.crossunder",
                    "stop=",
                    "limit=",
                )
            ):
                pine_lines.append({"line": line_no, "code": text.strip()})

    # Best-effort OpenMobius RAG retrieval
    rag_refs: list[dict[str, Any]] = []
    try:
        from BE.trading_ai.knowledge import retrieve

        query_text = f"{bt.get('symbolOrBasket', '')} {trade.get('side', '')} {trade.get('reason', '')} risk stop loss".strip()
        hits = retrieve({"kind": "trading", "query": query_text, "schools": ["smc", "price_action"]}, 2)
        for h in hits or []:
            rag_refs.append(
                {
                    "id": h.get("id"),
                    "title": h.get("title", ""),
                    "school": h.get("school", ""),
                }
            )
    except Exception:
        pass

    return _sanitize_finite(
        {
            "backtestId": backtest_id,
            "strategyId": bt["strategyId"],
            "tradeIndex": idx,
            "trade": trade,
            "windowRange": {"fromBar": win_start, "toBar": win_end},
            "candleWindow": bar_window,
            "verifiedFacts": verified_facts,
            "pineLines": pine_lines,
            "ragReferences": rag_refs,
            "citations": {
                "tradeIndex": idx,
                "factIds": [f["factId"] for f in verified_facts],
                "pineLineNumbers": [p["line"] for p in pine_lines],
            },
        }
    )
