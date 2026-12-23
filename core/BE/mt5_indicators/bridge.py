"""Runs uploaded MT5 indicators through the bridge script of one terminal.

Core and the terminal share files in ``<data>/MQL5/Files/ZoneTradingBridge``:
command files (``cmd/*.txt``) in, per-subscription state and snapshots
(``out/<id>.state``, ``out/<id>.dat``) and a heartbeat out. A subscription is
one indicator with one set of inputs on one symbol and timeframe; viewers of the
same combination share it, and it is closed after a period without readers.

Responses carry only what changed since the snapshot the client already has
(bars from the first changed one, objects only when they changed).
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import shutil
import subprocess
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from BE.broker_clock import BrokerClock

from . import library
from .snapshot import Snapshot, SnapshotError, first_difference, parse_snapshot
from .templates import (
    TemplateError,
    decode,
    encode,
    muted_inputs,
    parse_template,
    with_inputs,
)

logger = logging.getLogger(__name__)

SCRIPT_SOURCE = Path(__file__).with_name("ZoneTradingBridge.mq5")
SCRIPT = "ZoneTrading\\ZoneTradingBridge"
HEARTBEAT_STALE = 5.0
# ZoneTradingBridge.mq5's BRIDGE_VERSION: an older running bridge is restarted.
BRIDGE_VERSION = 4
# The terminal's own trade history/level objects (never the indicator's).
TERMINAL_OBJECT_PREFIX = "autotrade #"
START_WAIT = 45.0
IDLE_SECONDS = 90.0
TEMPLATE_WAIT = 4.0
HISTORY = 8
MAX_BARS = 5000
MINUTES = {
    1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720,
    1440, 10080, 43200,
}  # fmt: skip


class BridgeError(Exception):
    def __init__(self, code: str, message: str = "", status: int = 409) -> None:
        super().__init__(message or code)
        self.code = code
        self.status = status


@dataclass
class Subscription:
    id: str
    instance_id: str
    library_id: str
    symbol: str
    minutes: int
    inputs: dict[str, Any]
    bars: int
    readers: set[str] = field(default_factory=set)
    state: str = "loading"
    error: str = ""
    accessed: float = field(default_factory=time.monotonic)
    history: deque = field(default_factory=lambda: deque(maxlen=HISTORY))
    objects: list[dict[str, Any]] = field(default_factory=list)
    comment: str = ""
    objects_seq: int = 0
    template: dict[str, Any] | None = None
    template_since: float = 0.0
    waiting_default: bool = False
    dat_stamp: tuple[int, int] | None = None
    state_stamp: tuple[int, int] | None = None


def subscription_id(
    instance_id: str,
    library_id: str,
    symbol: str,
    minutes: int,
    inputs: dict[str, Any],
    bars: int,
) -> str:
    key = json.dumps(
        [instance_id, library_id, symbol, minutes, inputs, bars], sort_keys=True
    )
    return "s" + hashlib.sha1(key.encode("utf-8")).hexdigest()[:15]


def _stamp(path: Path) -> tuple[int, int] | None:
    try:
        stat = path.stat()
    except OSError:
        return None
    return stat.st_mtime_ns, stat.st_size


def _read(path: Path, attempts: int = 3) -> bytes | None:
    for _ in range(attempts):
        try:
            return path.read_bytes()
        except FileNotFoundError:
            return None
        except OSError:  # being replaced by the terminal
            time.sleep(0.01)
    return None


def _fields(text: str) -> dict[str, str]:
    result: dict[str, str] = {}
    for line in text.splitlines():
        key, sep, value = line.partition("=")
        if sep:
            result[key.strip()] = value.strip()
    return result


def compile_script(metaeditor: Path, source: Path) -> None:
    """Compile with the terminal's own MetaEditor; its exit code is not reliable."""

    log = source.with_suffix(".log")
    log.unlink(missing_ok=True)
    try:
        subprocess.run(  # noqa: S603 - the terminal's MetaEditor on our own source
            [str(metaeditor), f"/compile:{source}", f"/log:{log}"],
            cwd=str(metaeditor.parent),
            timeout=180,
            check=False,
            capture_output=True,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise BridgeError("compile_failed", str(error), 500) from error
    try:
        text = decode(log.read_bytes())
    except OSError:
        text = ""
    if (
        "result: 0 errors" not in text.lower()
        or not source.with_suffix(".ex5").exists()
    ):
        logger.error("Bridge compile failed: %s", text[-2000:])
        raise BridgeError(
            "compile_failed", "MetaEditor could not compile the bridge.", 500
        )


class BridgeHost:
    """The bridge of one MT5 instance."""

    def __init__(self, handle: Any) -> None:
        self.handle = handle
        self.lock = threading.RLock()
        self.paths: dict[str, Any] | None = None
        self.paths_at = 0.0
        self.clock = BrokerClock("UTC")
        self.subs: dict[str, Subscription] = {}
        self.counter = 0
        # Indicators present when the bridge's terminal started. MT5 indexes its
        # MQL5\\Indicators folder at start: an .ex5 copied later cannot be loaded
        # (iCustom error 4802) until the terminal restarts. None = not known
        # (Core restarted while the bridge kept running).
        self.indexed: set[str] | None = None
        self.retried: set[str] = set()

    # -- terminal ----------------------------------------------------------
    def _paths(self) -> dict[str, Any]:
        if self.paths is not None and time.monotonic() - self.paths_at > 600:
            self.paths = None  # the broker clock may change mode (DST)
        if self.paths is None:
            paths = self.handle.call("bridge_paths", {}, timeout=15)
            if not isinstance(paths, dict) or not paths.get("dataPath"):
                raise BridgeError("terminal_unavailable", status=503)
            self.paths = paths
            self.paths_at = time.monotonic()
            clock = BrokerClock("UTC")
            clock.mode = str(paths.get("clock") or "UTC")
            self.clock = clock
        return self.paths

    def _utc(self, seconds: int) -> int:
        """Bridge times are broker server times; charts use UTC."""

        self._paths()
        return int(self.clock.to_utc(seconds)) if seconds > 0 else seconds

    @property
    def data(self) -> Path:
        return Path(self._paths()["dataPath"])

    @property
    def files(self) -> Path:
        return self.data / "MQL5" / "Files" / "ZoneTradingBridge"

    def alive(self) -> bool:
        stamp = _stamp(self.files / "heartbeat.txt")
        return stamp is not None and time.time() - stamp[0] / 1e9 < HEARTBEAT_STALE

    def _deploy(self) -> None:
        folder = self.data / "MQL5" / "Scripts" / "ZoneTrading"
        folder.mkdir(parents=True, exist_ok=True)
        source = folder / "ZoneTradingBridge.mq5"
        compiled = source.with_suffix(".ex5")
        wanted = SCRIPT_SOURCE.read_bytes()
        current = source.read_bytes() if source.exists() else b""
        if current != wanted or not compiled.exists():
            source.write_bytes(wanted)
            compiled.unlink(missing_ok=True)
            install = Path(self._paths()["path"])
            metaeditor = install / "MetaEditor64.exe"
            if not metaeditor.exists():
                raise BridgeError("metaeditor_missing", status=500)
            compile_script(metaeditor, source)
        for name in ("cmd", "out", "tpl"):
            (self.files / name).mkdir(parents=True, exist_ok=True)

    def data_terminal(self) -> bool:
        """Data terminals (data-only, or the default data source) restart on
        their own; any other trading terminal needs the user's confirmation."""

        descriptor = self.handle.descriptor()
        return descriptor.get("role") == "data" or bool(descriptor.get("defaultData"))

    def _install_all(self) -> set[str]:
        installed: set[str] = set()
        for item_id in library.all_ids():
            try:
                self._install(item_id)
                installed.add(item_id)
            except OSError:
                logger.warning("Could not install MT5 indicator %s", item_id)
        return installed

    def running_version(self) -> int:
        try:
            text = (self.files / "heartbeat.txt").read_text("ascii", "replace")
        except OSError:
            return 0
        return int(_fields(text).get("version", "0") or 0)

    def ensure_running(self, allow_restart: bool) -> None:
        if self.alive() and self.running_version() >= BRIDGE_VERSION:
            return
        self._start(allow_restart)

    def restart(self, allow_restart: bool) -> None:
        """Restart the terminal so it indexes newly installed indicators."""

        self._start(allow_restart)

    def _start(self, allow_restart: bool) -> None:
        descriptor = self.handle.descriptor()
        if not descriptor.get("connected"):
            raise BridgeError("terminal_unavailable", status=503)
        self._deploy()
        if not self.data_terminal() and not allow_restart:
            raise BridgeError("restart_required")
        # Every stored indicator is installed before the start, so the terminal
        # indexes it; later uploads need one more restart.
        installed = self._install_all()
        # Pending commands of an earlier run would replay against a new session.
        shutil.rmtree(self.files / "cmd", ignore_errors=True)
        (self.files / "cmd").mkdir(parents=True, exist_ok=True)
        self.handle.call("bridge_start", {"script": SCRIPT}, timeout=150)
        self.paths = None
        deadline = time.monotonic() + START_WAIT
        while time.monotonic() < deadline:
            if self.alive():
                self.indexed = installed
                for sub in self.subs.values():
                    self._attach(sub)
                return
            time.sleep(0.25)
        raise BridgeError("bridge_not_started", status=503)

    def _command(self, **values: Any) -> None:
        self.counter += 1
        name = f"{time.time_ns():020d}-{self.counter:06d}"
        folder = self.files / "cmd"
        folder.mkdir(parents=True, exist_ok=True)
        tmp = folder / f"{name}.tmp"
        body = "".join(f"{key}={value}\n" for key, value in values.items())
        tmp.write_text(body, encoding="ascii")
        os.replace(tmp, folder / f"{name}.txt")

    # -- indicators ----------------------------------------------------------
    def _install(self, library_id: str) -> str:
        source = library.ex5_path(library_id)
        target = self.data / "MQL5" / "Indicators" / "ZoneTrading" / f"{library_id}.ex5"
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists() or target.stat().st_size != source.stat().st_size:
            tmp = target.with_suffix(".tmp")
            shutil.copyfile(source, tmp)
            os.replace(tmp, target)
        return f"ZoneTrading\\{library_id}"

    def _attach(self, sub: Subscription) -> None:
        path = self._install(sub.library_id)
        template = ""
        sub.waiting_default = False
        default = library.default_template(sub.library_id)
        indicator = f"Indicators\\ZoneTrading\\{sub.library_id}.ex5"
        if default is None:
            # Learn the template first, then attach again through it: an indicator
            # loaded by the script's iCustom draws its objects on the script's own
            # chart (only buffers would show), one loaded by a template on its chart.
            sub.waiting_default = True
        else:
            # Alerts would pop up (or push/e-mail) from the unattended terminal.
            values = {**muted_inputs(default, indicator), **sub.inputs}
            template = f"{sub.id}.use.tpl"
            text = with_inputs(default, indicator, values)
            (self.files / "tpl").mkdir(parents=True, exist_ok=True)
            (self.files / "tpl" / template).write_bytes(encode(text))
        for name in (f"{sub.id}.dat", f"{sub.id}.state"):
            (self.files / "out" / name).unlink(missing_ok=True)
        sub.state, sub.error = "loading", ""
        sub.history.clear()
        sub.template = None
        sub.template_since = time.monotonic()
        sub.dat_stamp = sub.state_stamp = None
        self._command(
            op="attach",
            sub=sub.id,
            symbol=sub.symbol,
            minutes=sub.minutes,
            path=path,
            template=template,
            bars=sub.bars,
        )

    def subscribe(
        self,
        reader: str,
        library_id: str,
        symbol: str,
        minutes: int,
        inputs: dict[str, Any],
        bars: int,
        allow_restart: bool,
    ) -> Subscription:
        if minutes not in MINUTES:
            raise BridgeError("timeframe_unsupported")
        bars = max(100, min(MAX_BARS, int(bars)))
        with self.lock:
            self.ensure_running(allow_restart)
            if self.indexed is not None and library_id not in self.indexed:
                # Uploaded after the terminal started: it cannot load it yet.
                self.restart(allow_restart)
            sub_id = subscription_id(
                self.handle.id, library_id, symbol, minutes, inputs, bars
            )
            sub = self.subs.get(sub_id)
            if sub is not None and sub.error == "restart_required" and allow_restart:
                self.retried.add(library_id)
                self.restart(True)
            if sub is None:
                sub = Subscription(
                    id=sub_id,
                    instance_id=self.handle.id,
                    library_id=library_id,
                    symbol=symbol,
                    minutes=minutes,
                    inputs=inputs,
                    bars=bars,
                )
                self.subs[sub_id] = sub
                self._attach(sub)
            sub.readers.add(reader)
            sub.accessed = time.monotonic()
            return sub

    def unsubscribe(self, sub_id: str, reader: str) -> None:
        with self.lock:
            sub = self.subs.get(sub_id)
            if sub is None:
                return
            sub.readers.discard(reader)
            if not sub.readers:
                self._detach(sub)

    def _detach(self, sub: Subscription) -> None:
        self.subs.pop(sub.id, None)
        try:
            self._command(op="detach", sub=sub.id)
            (self.files / "tpl" / f"{sub.id}.use.tpl").unlink(missing_ok=True)
        except OSError:
            pass

    def expire(self) -> None:
        now = time.monotonic()
        with self.lock:
            for sub in list(self.subs.values()):
                if now - sub.accessed > IDLE_SECONDS:
                    self._detach(sub)

    # -- output --------------------------------------------------------------
    def _saved_template(self, sub: Subscription) -> str | None:
        name = f"ZoneTradingBridge_{sub.id}.tpl"
        for folder in (
            self.data / "MQL5" / "Profiles" / "Templates",
            self.data / "Profiles" / "Templates",
            self.files.parent,
        ):
            data = _read(folder / name)
            if data is not None:
                (folder / name).unlink(missing_ok=True)
                return decode(data)
        return None

    def pending(self, sub: Subscription) -> bool:
        """Whether ``refresh`` has anything to read (two ``stat`` calls)."""

        if sub.template is None or sub.waiting_default:
            return True
        out = self.files / "out"
        return (
            _stamp(out / f"{sub.id}.dat") != sub.dat_stamp
            or _stamp(out / f"{sub.id}.state") != sub.state_stamp
        )

    def _not_indexed(self, sub: Subscription) -> None:
        """iCustom 4802 for an indicator the terminal has not indexed yet."""

        if sub.library_id in self.retried:
            return  # a restart did not help: the indicator itself fails to load
        if not self.data_terminal():
            sub.error = "restart_required"
            return
        self.retried.add(sub.library_id)
        with self.lock:
            try:
                self.restart(False)
            except BridgeError as error:
                sub.state, sub.error = "error", error.code

    def refresh(self, sub: Subscription) -> None:
        """Read the bridge's files for ``sub`` (cheap when nothing changed)."""

        out = self.files / "out"
        stamp = _stamp(out / f"{sub.id}.state")
        if stamp != sub.state_stamp:
            sub.state_stamp = stamp
            data = _read(out / f"{sub.id}.state")
            if data:
                fields = _fields(data.decode("utf-8", "replace"))
                state = fields.get("state", "loading")
                sub.state = (
                    state if state in ("loading", "running", "error") else "error"
                )
                sub.error = fields.get("error", "")
                if sub.state == "error" and sub.error.startswith("load:4802"):
                    self._not_indexed(sub)
        if sub.state == "running" and sub.template is None:
            text = self._saved_template(sub)
            if text is not None:
                indicator = f"Indicators\\ZoneTrading\\{sub.library_id}.ex5"
                try:
                    parsed = parse_template(text, indicator)
                except TemplateError:
                    parsed = None
                if parsed is not None:
                    sub.template = parsed.to_json()
                    # Only the indicator's own first run: later runs carry muted alerts.
                    stored = library.default_template(sub.library_id)
                    if stored is None or sub.waiting_default:
                        library.store_default_template(sub.library_id, text)
                    if sub.waiting_default:
                        with self.lock:
                            self._attach(sub)
                        return
            elif time.monotonic() - sub.template_since > TEMPLATE_WAIT:
                sub.template = {"plots": [], "levels": [], "inputs": [], "window": -1}
                sub.waiting_default = False  # keep the iCustom run
        stamp = _stamp(out / f"{sub.id}.dat")
        if stamp is None or stamp == sub.dat_stamp:
            return
        data = _read(out / f"{sub.id}.dat")
        if data is None:
            return
        try:
            snapshot = parse_snapshot(data)
        except SnapshotError:
            return  # half-written; the next change is read again
        sub.dat_stamp = stamp
        if sub.history and snapshot.seq <= sub.history[-1].seq:
            return
        snapshot.times = [self._utc(value) for value in snapshot.times]
        if snapshot.objects is not None:
            snapshot.objects = [
                item
                for item in snapshot.objects
                if isinstance(item, dict)
                and not str(item.get("n", "")).startswith(TERMINAL_OBJECT_PREFIX)
            ]
            for item in snapshot.objects:
                points = item.get("p") if isinstance(item, dict) else None
                if isinstance(points, list):
                    item["p"] = [
                        (
                            [self._utc(int(point[0])), point[1]]
                            if isinstance(point, list) and len(point) == 2
                            else point
                        )
                        for point in points
                    ]
            sub.objects = snapshot.objects
            sub.comment = snapshot.comment or ""
            sub.objects_seq = snapshot.seq
        sub.history.append(snapshot)

    def payload(self, sub: Subscription, since: int) -> dict[str, Any]:
        sub.accessed = time.monotonic()
        result: dict[str, Any] = {"id": sub.id, "state": sub.state, "error": sub.error}
        if sub.waiting_default:
            result["state"] = "loading"
        latest: Snapshot | None = sub.history[-1] if sub.history else None
        if latest is None or sub.template is None or sub.waiting_default:
            result["seq"] = since
            return result
        base = next((item for item in sub.history if item.seq == since), None)
        start = first_difference(base, latest) if base is not None else 0
        result.update(
            seq=latest.seq,
            full=base is None,
            start=start,
            length=len(latest.times),
            first=latest.times[0] if latest.times else None,
            window=latest.window,
            times=latest.times[start:],
            buffers=[column[start:] for column in latest.buffers],
        )
        if base is None or since < sub.objects_seq:
            result["objects"] = sub.objects
            result["comment"] = sub.comment
        if base is None:
            result["template"] = sub.template
        return result


_hosts: dict[str, BridgeHost] = {}
_hosts_lock = threading.Lock()


def host_for(handle: Any) -> BridgeHost:
    with _hosts_lock:
        host = _hosts.get(handle.id)
        if host is None or host.handle is not handle:
            host = BridgeHost(handle)
            _hosts[handle.id] = host
        return host


def find(sub_id: str) -> tuple[BridgeHost, Subscription] | None:
    with _hosts_lock:
        hosts = list(_hosts.values())
    for host in hosts:
        sub = host.subs.get(sub_id)
        if sub is not None:
            return host, sub
    return None


def expire_all() -> None:
    with _hosts_lock:
        hosts = list(_hosts.values())
    for host in hosts:
        try:
            host.expire()
        except OSError:
            logger.debug("Bridge expiry failed", exc_info=True)
