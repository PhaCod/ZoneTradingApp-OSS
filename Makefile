.PHONY: help setup dev build test verify docker-up docker-down

PYTHON ?= core/.venv/bin/python
PORT ?= 3000

help:
	@echo "ZoneTrading Open-Source — Common Commands"
	@echo "  make setup       Create Python .venv, install BE/Web/MCP dependencies"
	@echo "  make dev         Run quickstart server on http://127.0.0.1:$(PORT)/chart"
	@echo "  make build       Build production web/dist bundle"
	@echo "  make test        Run SDK unit tests, license/architecture checks & MCP tests"
	@echo "  make verify      Run full scripts/agent_verify.py gate (sdk,mcp,web)"
	@echo "  make docker-up   Build and launch via docker compose"
	@echo "  make docker-down Stop docker compose stack"

setup:
	test -d core/.venv || python3 -m venv core/.venv
	$(PYTHON) -m pip install --upgrade pip
	$(PYTHON) -m pip install -r core/BE/requirements.txt
	npm --prefix web ci
	cd web && node src/features/pine/headless/build.mjs

dev:
	ZONETRADING_PORT=$(PORT) bash scripts/quickstart.sh

build:
	cd web && node src/features/pine/headless/build.mjs && npm run build

test:
	cd core && ../$(PYTHON) -m unittest discover -s zonetrading_sdk/tests -p "test_*.py"
	npm --prefix web run test
	npm --prefix mcp/zonetrading-mcp test

verify:
	$(PYTHON) scripts/agent_verify.py --scope sdk,mcp,web --fast --json

docker-up:
	docker compose up --build

docker-down:
	docker compose down
