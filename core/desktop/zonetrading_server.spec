# PyInstaller spec for ZoneTrading Server (onedir, windowed).
# Invoked by build.ps1, which sets ZONETRADING_FRONTEND_BUILD to the frontend dist.
# -*- mode: python ; coding: utf-8 -*-

import os
import shutil
import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, collect_submodules

DESKTOP = Path(SPECPATH).resolve()
CORE = DESKTOP.parent
FRONTEND = Path(os.environ.get("ZONETRADING_FRONTEND_BUILD", CORE.parent / "ZoneTrading" / "dist"))
if not (FRONTEND / "index.html").is_file():
    raise SystemExit(f"Frontend build not found: {FRONTEND} (run build.ps1)")

# Release builds freeze native modules compiled by tools/compile_sources.py, so the
# app ships no Python source or bytecode of BE/zonetrading_server. PyInstaller
# cannot read imports inside .pyd files; the compiler lists them for us.
COMPILED = os.environ.get("ZONETRADING_COMPILED_SOURCES", "")
SOURCE_ROOTS = [str(DESKTOP), str(CORE)]
compiled_imports = []
ENTRY = DESKTOP / "launcher.py"
if COMPILED:
    COMPILED = Path(COMPILED).resolve()
    if not (COMPILED / "external_imports.txt").is_file():
        raise SystemExit(f"Compiled sources not found: {COMPILED}")
    SOURCE_ROOTS = [str(COMPILED)]
    compiled_imports = (COMPILED / "external_imports.txt").read_text().split()
    # The entry script's folder is searched first: keep it beside the .pyd tree.
    ENTRY = COMPILED / "launcher.py"
    shutil.copy2(DESKTOP / "launcher.py", ENTRY)
    sys.path[:0] = SOURCE_ROOTS
else:
    print("WARNING: freezing readable Python sources (no compiled modules)")

# Core package: modules plus read-only package data. Runtime data (SQLite, news
# archive, logs, break-even triggers) is excluded; it lives in the data directory.
core_modules = [
    name
    for name in collect_submodules("BE")
    if not name.rsplit(".", 1)[-1].startswith("test_")
]
core_data = [
    (str(CORE / "BE" / "chart_assistant_pine_guide.json"), "BE"),
    (str(CORE / "BE" / "chart_settings_fields.json"), "BE"),
    (str(CORE / "BE" / "vendor"), "BE/vendor"),
    # Read-only MQL5 bridge script, compiled by the terminal's MetaEditor.
    (str(CORE / "BE" / "mt5_indicators" / "ZoneTradingBridge.mq5"), "BE/mt5_indicators"),
]
# Best-effort bundled broker/server list for the MT5 account dialog.
launcher_data = [
    (str(DESKTOP / "zonetrading_server" / "mt5" / "brokers.json"), "zonetrading_server/mt5"),
    (str(DESKTOP / "assets" / "zonetrading.ico"), "assets"),
    (str(DESKTOP / "assets" / "zonetrading.png"), "assets"),
    (str(DESKTOP / "assets" / "zonetrading-32.png"), "assets"),
]
# cloudflared.exe for the Share tab, downloaded and SHA256-verified by build.ps1.
CLOUDFLARED = os.environ.get("ZONETRADING_CLOUDFLARED_BIN", "")
if CLOUDFLARED and Path(CLOUDFLARED).is_file():
    launcher_data.append((CLOUDFLARED, "cloudflared"))
else:
    print("WARNING: building without cloudflared.exe (Share tab will report it missing)")
ICON = DESKTOP / "assets" / "zonetrading.ico"
if not ICON.is_file():
    raise SystemExit(f"App icon missing: {ICON} (run tools/make_icon.py)")

hidden = (
    core_modules
    + collect_submodules("uvicorn")
    + collect_submodules("websockets")
    + collect_submodules("zonetrading_server")
    + ["connector.agent", "connector.config"]
    + ["pystray._win32", "PIL._tkinter_finder", "certifi"]
    + compiled_imports
)

a = Analysis(
    [str(ENTRY)],
    pathex=SOURCE_ROOTS,
    binaries=[],
    datas=core_data + launcher_data + collect_data_files("tzdata")
    + collect_data_files("certifi")
    + [(str(FRONTEND), "frontend")],
    hiddenimports=hidden,
    excludes=["pytest", "black", "matplotlib", "IPython"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="ZoneTradingServer",
    console=False,
    icon=str(ICON),
    debug=False,
    upx=False,
)
coll = COLLECT(exe, a.binaries, a.datas, name="ZoneTradingServer", upx=False)

# User-invoked bridge for a pre-upgrade launcher that still owns a live URL.
# Keep these beside the EXE, outside _internal, so their relative path is stable.
handoff_tools = Path(DISTPATH) / "ZoneTradingServer" / "tools"
handoff_tools.mkdir(parents=True, exist_ok=True)
for handoff_name in (
    "Update-Keep-Current-Link.ps1",
    "Update-Keep-Current-Link.cmd",
    "KEEP-CURRENT-LINK.txt",
):
    shutil.copy2(DESKTOP / "tools" / handoff_name, handoff_tools / handoff_name)
