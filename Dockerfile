# syntax=docker/dockerfile:1

# --- Stage 1: Build React 19 + TypeScript Frontend ---
FROM node:22-slim AS web-builder
WORKDIR /app/web

COPY web/package.json web/package-lock.json ./
RUN npm ci

COPY web/ ./
RUN node src/features/pine/headless/build.mjs && npm run build

# --- Stage 2: Python 3.11 FastAPI Core + Quant SDK ---
FROM python:3.11-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    ZONETRADING_FRONTEND_DIST=/app/web/dist \
    ZONETRADING_DEFAULT_MT5_ENABLED=false \
    ZONETRADING_MARKET_PROVIDERS=binance,binance-futures,vn-stock \
    ZONETRADING_DATA_DIR=/data

WORKDIR /app/core

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
    && rm -rf /var/lib/apt/lists/*

COPY core/BE/requirements.txt ./BE/requirements.txt
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -r ./BE/requirements.txt

COPY core/ ./
COPY --from=web-builder /app/web/dist /app/web/dist

RUN mkdir -p /data

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/auth/config >/dev/null || exit 1

CMD ["python", "-m", "uvicorn", "BE.app:app", "--host", "0.0.0.0", "--port", "3000"]
