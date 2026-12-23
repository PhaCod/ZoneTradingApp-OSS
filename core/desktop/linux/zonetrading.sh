#!/usr/bin/env bash
# Run ZoneTrading Server (Windows build) under Wine, in the same prefix as MetaTrader 5.
#
# Overrides (environment):
#   ZONETRADING_WINEPREFIX  Wine prefix to use (else WINEPREFIX, else auto-detect)
#   ZONETRADING_EXE         path to ZoneTradingServer.exe (Linux path)
#   MT5_PATH                Windows path to terminal64.exe (else auto-detected)
#   ZONETRADING_CLOUDFLARED Windows path to cloudflared for the Share tab (else a
#                           native Linux `cloudflared` on PATH, else the bundled exe)
# Extra arguments are passed to the app, e.g. --headless --port 3005.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

find_terminal() {
  # Prints the first terminal64.exe below a prefix's drive_c.
  find "$1/drive_c" -maxdepth 4 -iname terminal64.exe -print -quit 2>/dev/null || true
}

prefix="${ZONETRADING_WINEPREFIX:-${WINEPREFIX:-}}"
if [[ -z "$prefix" ]]; then
  for candidate in "$HOME/.mt5" "$HOME/.wine"; do
    if [[ -d "$candidate/drive_c" && -n "$(find_terminal "$candidate")" ]]; then
      prefix="$candidate"
      break
    fi
  done
fi
if [[ -z "$prefix" ]]; then
  prefix="$HOME/.wine"
  echo "zonetrading: no prefix with terminal64.exe found; using $prefix" >&2
fi
export WINEPREFIX="$prefix"

exe="${ZONETRADING_EXE:-}"
if [[ -z "$exe" ]]; then
  for candidate in \
    "$script_dir/../dist/ZoneTradingServer/ZoneTradingServer.exe" \
    "$script_dir/ZoneTradingServer/ZoneTradingServer.exe" \
    "$prefix/drive_c/ZoneTradingServer/ZoneTradingServer.exe" \
    "$prefix/drive_c/Program Files/ZoneTradingServer/ZoneTradingServer.exe"; do
    if [[ -f "$candidate" ]]; then
      exe="$candidate"
      break
    fi
  done
fi
if [[ -z "$exe" || ! -f "$exe" ]]; then
  echo "zonetrading: ZoneTradingServer.exe not found; set ZONETRADING_EXE" >&2
  exit 1
fi

if [[ -z "${MT5_PATH:-}" ]]; then
  terminal="$(find_terminal "$prefix")"
  if [[ -n "$terminal" ]] && command -v winepath >/dev/null 2>&1; then
    MT5_PATH="$(winepath -w "$terminal" 2>/dev/null || true)"
    [[ -n "$MT5_PATH" ]] && export MT5_PATH
  fi
fi

if [[ -z "${ZONETRADING_CLOUDFLARED:-}" ]] && command -v cloudflared >/dev/null 2>&1   && command -v winepath >/dev/null 2>&1; then
  # Wine starts native ELF binaries; a host cloudflared avoids running the .exe.
  ZONETRADING_CLOUDFLARED="$(winepath -w "$(command -v cloudflared)" 2>/dev/null || true)"
  [[ -n "$ZONETRADING_CLOUDFLARED" ]] && export ZONETRADING_CLOUDFLARED
fi

echo "zonetrading: WINEPREFIX=$WINEPREFIX exe=$exe MT5_PATH=${MT5_PATH:-default}" >&2
exec wine "$exe" "$@"
