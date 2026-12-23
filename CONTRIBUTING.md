# Contributing to ZoneTrading Open-Source

Thank you for your interest in contributing to ZoneTrading!

## Development Setup

```bash
# 1. Backend (Python 3.11+)
cd core
python3 -m venv .venv
source .venv/bin/activate
pip install -r BE/requirements.txt

# 2. Frontend (Node.js 22+)
cd ../web
npm ci

# 3. MCP Server (optional)
cd ../mcp/zonetrading-mcp
npm ci
```

## Running Verification Gates

Before opening a pull request, run the verification gate:

```bash
python scripts/agent_verify.py --scope sdk,mcp,web --fast --json
```

Or run individual checks:
- **SDK tests**: `cd core && python -m unittest discover -s zonetrading_sdk/tests -p "test_*.py"`
- **Web checks**: `cd web && npm run typecheck && npm run lint && npm test && npm run build`
- **MCP tests**: `cd mcp/zonetrading-mcp && npm test`

## Coding & Safety Guidelines

1. **Never commit secrets**: Never commit `.env` files, broker API keys, vault keys, or SQLite databases.
2. **Never place live trades in tests**: All automated tests must run against mock/paper/local-fixture adapters.
3. **HeroUI UI Components**: New frontend views under `web/src/` should use shared HeroUI primitives from `web/src/shared/ui` (verified by `web/tests/architecture.test.ts`).
4. **License Compatibility**: Only introduce dependencies compatible with Apache-2.0 (MIT, Apache-2.0, BSD, ISC, PSF). Do not add GPL, AGPL, or CC BY-NC-SA assets (`web/tests/license-compliance.test.ts`).
5. **Contribution License**: By submitting a Pull Request, you agree that your contributions are licensed under the [Apache License 2.0](LICENSE).
