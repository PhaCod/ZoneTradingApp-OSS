"""Detached quick tunnels with verified process identity and recoverable state.

No stdout pipe belongs to the launcher: cloudflared writes to its own bounded-by-
session log file and survives an ordinary launcher exit. Reuse never starts a new
tunnel over a live saved session or changes its port silently.
"""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from zonetrading_server.tunnel import (
    REGISTERED_PATTERN,
    TunnelController,
    TunnelState,
    TunnelStatus,
    find_cloudflared,
    parse_tunnel_url,
    tunnel_command,
)


def process_identity(pid: int) -> dict | None:
    if os.name == "nt":
        from zonetrading_server.mt5.processes import process_stamp, running_executables

        stamp = process_stamp(pid)
        exe = running_executables().get(pid)
        return {"pid": pid, "stamp": str(stamp), "exe": exe} if stamp and exe else None
    try:
        root = Path(f"/proc/{pid}")
        # comm may contain spaces/parentheses; fields after the last ')' start at 3.
        fields = (root / "stat").read_text().rsplit(")", 1)[1].split()
        if fields[0] == "Z":
            return None
        return {
            "pid": pid,
            "stamp": fields[19],
            "exe": str((root / "exe").resolve(strict=True)),
        }
    except (OSError, IndexError):
        return None


def same_process(saved: dict) -> bool:
    try:
        actual = process_identity(int(saved["pid"]))
        return (
            actual is not None
            and actual["stamp"] == str(saved["stamp"])
            and os.path.normcase(actual["exe"]) == os.path.normcase(saved["exe"])
        )
    except (KeyError, TypeError, ValueError):
        return False


@contextmanager
def session_lock(folder: Path):
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / "session.lock").open("a+b") as handle:
        handle.seek(0)
        if not handle.read(1):
            handle.write(b"0")
            handle.flush()
        handle.seek(0)
        if os.name == "nt":
            import msvcrt

            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            yield
        finally:
            handle.seek(0)
            if os.name == "nt":
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle, fcntl.LOCK_UN)


class PersistentTunnelController(TunnelController):
    def __init__(
        self,
        folder: Path,
        binary_finder=find_cloudflared,
        popen=subprocess.Popen,
        borrowed: dict | None = None,
    ):
        super().__init__(binary_finder, popen)
        self.folder = Path(folder)
        self.file = self.folder / "session.json"
        self._session: dict | None = None
        self._monitor_stop = threading.Event()
        self._detached = False
        self.borrowed = borrowed is not None
        self.observer = False
        if borrowed is not None:
            self._validate(borrowed)
            if not same_process(borrowed) or not same_process(borrowed["parent"]):
                raise ValueError(
                    "The existing tunnel or its original launcher has stopped"
                )
            self._session = dict(borrowed)
            self._set(
                TunnelStatus(
                    TunnelState.ONLINE, borrowed["url"], borrowed["port"], "borrowed"
                )
            )
            self._monitor()
        else:
            self._recover()

    @property
    def exposing(self):
        return bool(self._session and same_process(self._session))

    @staticmethod
    def _validate(value):
        if (
            not isinstance(value, dict)
            or not isinstance(value.get("port"), int)
            or not 1 <= value["port"] <= 65535
        ):
            raise ValueError("Invalid tunnel session")
        url = value.get("url", "")
        if url and parse_tunnel_url(url) != url:
            raise ValueError("Invalid quick tunnel URL")
        if (
            not isinstance(value.get("pid"), int)
            or not isinstance(value.get("exe"), str)
            or not value.get("stamp")
        ):
            raise ValueError("Missing tunnel process identity")

    def _read_saved(self):
        try:
            value = json.loads(self.file.read_text(encoding="utf-8"))
            self._validate(value)
            return value
        except FileNotFoundError:
            return None

    def _write(self):
        temporary = self.folder / f"session-{uuid.uuid4().hex}.tmp"
        try:
            temporary.write_text(json.dumps(self._session), encoding="utf-8")
            temporary.replace(self.file)
        finally:
            temporary.unlink(missing_ok=True)

    def _recover(self):
        try:
            with session_lock(self.folder):
                saved = self._read_saved()
                if saved and same_process(saved):
                    self.observer = bool(
                        saved.get("owner") and same_process(saved["owner"])
                    )
                    self._session = saved
                    if not self.observer:
                        saved["owner"] = process_identity(os.getpid())
                        self._write()
                    state = (
                        TunnelState.ONLINE
                        if saved.get("online") and saved.get("url")
                        else TunnelState.STARTING
                    )
                    self._set(TunnelStatus(state, saved.get("url", ""), saved["port"]))
                    self._monitor()
        except (OSError, ValueError):
            self._set(TunnelStatus(TunnelState.ERROR, detail="session_invalid"))

    def start(self, port):
        with self._lock:
            if self._session and same_process(self._session):
                if self.observer:
                    return False
                if self._session["port"] != port:
                    self._set(
                        TunnelStatus(
                            TunnelState.ERROR,
                            self._session.get("url", ""),
                            self._session["port"],
                            "port_changed",
                        )
                    )
                    return False
                state = (
                    TunnelState.ONLINE
                    if self._session.get("online")
                    else TunnelState.STARTING
                )
                self._set(TunnelStatus(state, self._session.get("url", ""), port))
                return True
            if self.borrowed:
                self._set(TunnelStatus(TunnelState.ERROR, detail="borrowed_stopped"))
                return False
            created = None
            try:
                with session_lock(self.folder):
                    saved = self._read_saved()
                    if saved and same_process(saved):
                        if saved.get("owner") and same_process(saved["owner"]):
                            self._set(
                                TunnelStatus(TunnelState.ERROR, detail="session_owned")
                            )
                            return False
                        self._session = saved
                        saved["owner"] = process_identity(os.getpid())
                        self._write()
                        state = (
                            TunnelState.ONLINE
                            if saved.get("online")
                            else TunnelState.STARTING
                        )
                        self._set(
                            TunnelStatus(state, saved.get("url", ""), saved["port"])
                        )
                        self._monitor()
                        return saved["port"] == port
                    binary = self._find()
                    if binary is None:
                        self._set(TunnelStatus(TunnelState.ERROR, detail="missing"))
                        return False
                    # Copy program bytes only. A running tunnel must not lock the
                    # app bundle that the user is about to replace.
                    target = (
                        self.folder / f"cloudflared-{uuid.uuid4().hex}{binary.suffix}"
                    )
                    shutil.copy2(binary, target)
                    log_name = f"tunnel-{uuid.uuid4().hex}.log"
                    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(
                        subprocess, "CREATE_NEW_PROCESS_GROUP", 0
                    )
                    with (self.folder / log_name).open("wb") as log:
                        process = self._popen(
                            tunnel_command(target, port),
                            stdin=subprocess.DEVNULL,
                            stdout=log,
                            stderr=subprocess.STDOUT,
                            creationflags=flags,
                            **({"start_new_session": True} if os.name != "nt" else {}),
                        )
                    identity = process_identity(process.pid)
                    if identity is None:
                        process.terminate()
                        process.wait(5)
                        raise ValueError("Could not verify new tunnel identity")
                    self._process = process
                    created = process
                    self._session = {
                        **identity,
                        "owner": process_identity(os.getpid()),
                        "port": int(port),
                        "url": "",
                        "online": False,
                        "log": log_name,
                    }
                    self._write()
                    self._set(TunnelStatus(TunnelState.STARTING, port=port))
                    self._monitor()
                    return True
            except (OSError, ValueError) as error:
                if created is not None and created.poll() is None:
                    created.terminate()
                    created.wait(5)
                    self._process = None
                    self._session = None
                self._set(
                    TunnelStatus(
                        TunnelState.ERROR,
                        detail=f"session_invalid: {type(error).__name__}",
                    )
                )
                return False

    def _monitor(self):
        self._monitor_stop.set()
        stop = self._monitor_stop = threading.Event()
        self._detached = False
        threading.Thread(
            target=self._watch, args=(stop,), name="persistent-tunnel", daemon=True
        ).start()

    def _watch(self, stop):
        offset = 0
        while not stop.wait(0.2):
            with self._lock:
                saved = self._session
                if saved is None:
                    return
                if self._process is not None:
                    self._process.poll()  # reap an exited child on POSIX
                if (
                    not same_process(saved)
                    or self.borrowed
                    and not same_process(saved["parent"])
                ):
                    self._set(
                        TunnelStatus(
                            TunnelState.ERROR,
                            detail=(
                                "borrowed_stopped"
                                if self.borrowed
                                else "process_stopped"
                            ),
                        )
                    )
                    return
                if self.borrowed:
                    continue
                try:
                    name = saved.get("log", "")
                    if Path(name).name != name:
                        raise ValueError("Invalid log path")
                    with (self.folder / name).open(
                        "r", encoding="utf-8", errors="replace"
                    ) as log:
                        log.seek(offset)
                        lines = log.readlines(256 * 1024)
                        offset = log.tell()
                    changed = False
                    for line in lines:
                        self.recent.append(line.rstrip())
                        url = parse_tunnel_url(line)
                        if url and not saved["url"]:
                            saved["url"] = url
                            changed = True
                        if REGISTERED_PATTERN.search(line) and saved["url"]:
                            saved["online"] = True
                            changed = True
                    if changed and not self.observer:
                        with session_lock(self.folder):
                            current = self._read_saved()
                            if not current or current["pid"] != saved["pid"]:
                                return
                            self._write()
                        self._set(
                            TunnelStatus(
                                (
                                    TunnelState.ONLINE
                                    if saved["online"]
                                    else TunnelState.STARTING
                                ),
                                saved["url"],
                                saved["port"],
                            )
                        )
                except (OSError, ValueError):
                    self._set(TunnelStatus(TunnelState.ERROR, detail="session_invalid"))
                    return

    def detach(self):
        with self._lock:
            self._detached = True
            self._monitor_stop.set()
            if not self.borrowed and not self.observer and self._session:
                with session_lock(self.folder):
                    current = self._read_saved()
                    if current and current["pid"] == self._session["pid"]:
                        self._session["owner"] = None
                        self._write()

    def stop(self):
        with self._lock:
            self._monitor_stop.set()
            if self.borrowed or self.observer:
                # Old launcher owns this process and its pipe; never kill it.
                self._set(TunnelStatus(TunnelState.STOPPED))
                return
            with session_lock(self.folder):
                saved = self._session
                if saved and same_process(saved):
                    if self._process is not None:
                        self._process.terminate()
                        self._process.wait(5)
                    elif os.name == "nt":
                        import ctypes
                        from ctypes import wintypes

                        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
                        kernel.OpenProcess.argtypes = [
                            wintypes.DWORD,
                            wintypes.BOOL,
                            wintypes.DWORD,
                        ]
                        kernel.OpenProcess.restype = wintypes.HANDLE
                        kernel.TerminateProcess.argtypes = [
                            wintypes.HANDLE,
                            wintypes.UINT,
                        ]
                        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
                        handle = kernel.OpenProcess(1, False, saved["pid"])
                        if not handle:
                            raise OSError("Cannot stop the saved tunnel")
                        try:
                            if same_process(saved) and not kernel.TerminateProcess(
                                handle, 0
                            ):
                                raise OSError("Cannot stop the saved tunnel")
                        finally:
                            kernel.CloseHandle(handle)
                    else:
                        os.kill(saved["pid"], signal.SIGTERM)
                try:
                    current = self._read_saved()
                except ValueError:
                    self._set(TunnelStatus(TunnelState.ERROR, detail="session_invalid"))
                    return
                if current is None or saved and current["pid"] == saved["pid"]:
                    self.file.unlink(missing_ok=True)
            self._session = None
            self._process = None
            self._set(TunnelStatus(TunnelState.STOPPED))

    def restart(self, port):
        # Keeping a link means preserving its existing local target port too.
        return self.start(port)
