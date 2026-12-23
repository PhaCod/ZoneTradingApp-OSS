## Summary
Briefly describe what this PR changes and why.

Closes #

## Verification Checklist
- [ ] `node --test web/tests/license-compliance.test.ts` passes (`0` GPL/AGPL/CC BY-NC-SA headers)
- [ ] `node --test web/tests/architecture.test.ts` passes (100% HeroUI shared components if touching `web/src/`)
- [ ] `cd core && python -m unittest discover -s zonetrading_sdk/tests -p "test_*.py"` passes
- [ ] `cd web && npm run typecheck && npm run lint && npm run build` passes (if touching `web/`)
- [ ] No secrets, `.env`, `.db`, `web/dist/`, or `node_modules/` committed
- [ ] No live trades placed in automated tests
