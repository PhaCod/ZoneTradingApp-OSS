#!/usr/bin/env bash
set -euo pipefail

REBUILD=0
for arg in "$@"; do
  case "$arg" in
    --rebuild)
      REBUILD=1
      ;;
    -h|--help)
      echo "Usage: bash scripts/quickstart.sh [--rebuild]"
      echo "  --rebuild   Force rebuild of Pine headless engine & web/dist bundle"
      exit 0
      ;;
    *)
      echo "Error: Unknown argument '$arg'. Use --help for usage." >&2
      exit 1
      ;;
  esac
done

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CORE_DIR="$ROOT_DIR/core"
WEB_DIR="$ROOT_DIR/web"
VENV_DIR="$CORE_DIR/.venv"
PORT="${ZONETRADING_PORT:-3000}"

echo "==> ZoneTrading Open-Source Quickstart (macOS / Linux)"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Error: Python 3.11+ is required (python3 not found on PATH)." >&2
  exit 1
fi

if ! python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)'; then
  PY_VER="$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}")')"
  echo "Error: Python 3.11+ is required, but found Python ${PY_VER}." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Error: Node.js 22+ and npm are required (not found on PATH)." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "${NODE_MAJOR}" -lt 22 ]; then
  NODE_VER="$(node -v)"
  echo "Error: Node.js 22+ is required, but found Node.js ${NODE_VER}." >&2
  exit 1
fi

if [ ! -d "$VENV_DIR" ]; then
  echo "==> Creating Python virtual environment at $VENV_DIR..."
  python3 -m venv "$VENV_DIR"
fi

VENV_PY="$VENV_DIR/bin/python"
if ! "$VENV_PY" -c "import fastapi, uvicorn, numpy, cryptography, httpx, certifi" >/dev/null 2>&1; then
  echo "==> Installing Python backend dependencies..."
  "$VENV_PY" -m pip install --upgrade pip
  "$VENV_PY" -m pip install -r "$CORE_DIR/BE/requirements.txt"
fi

if [ ! -x "$WEB_DIR/node_modules/.bin/vite" ]; then
  echo "==> Installing frontend dependencies (npm ci)..."
  (cd "$WEB_DIR" && npm ci)
fi

if [ "$REBUILD" -eq 1 ] || [ ! -f "$WEB_DIR/dist/index.html" ]; then
  echo "==> Building Pine headless engine & frontend bundle (web/dist)..."
  (cd "$WEB_DIR" && node src/features/pine/headless/build.mjs && npm run build)
fi

export ZONETRADING_FRONTEND_DIST="$WEB_DIR/dist"
export ZONETRADING_DEFAULT_MT5_ENABLED="${ZONETRADING_DEFAULT_MT5_ENABLED:-false}"
export ZONETRADING_MARKET_PROVIDERS="${ZONETRADING_MARKET_PROVIDERS:-binance,binance-futures,vn-stock}"

URL="http://127.0.0.1:${PORT}/chart"
echo ""
echo "==> Starting ZoneTrading at ${URL}"
echo "    Press Ctrl+C to stop."
echo ""

if command -v open >/dev/null 2>&1; then
  (sleep 2 && open "$URL" >/dev/null 2>&1 || true) &
elif command -v xdg-open >/dev/null 2>&1; then
  (sleep 2 && xdg-open "$URL" >/dev/null 2>&1 || true) &
fi

cd "$CORE_DIR"
exec "$VENV_PY" -m uvicorn BE.app:app --host 127.0.0.1 --port "$PORT"
