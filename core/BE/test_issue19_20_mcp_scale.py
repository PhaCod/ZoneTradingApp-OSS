"""Issue #19 & #20 tests & quantitative benchmarks:
- #19: 5 new endpoints (symbol-spec, trade-history, economic-calendar, orderflow-snapshot, journal w/ actorType=agent)
- #20: Short-lived internal session JWT exchange (TTL 60..300s)
- #20: Strict owner_id isolation on GET/DELETE /api/agent/jobs/{job_id} (404 for non-owner)
- #20 Benchmark 1: 20 concurrent requests vs per-tokenId rate limiter -> exact 429 + Retry-After
- #20 Benchmark 2: Async backtest job returns job_id < 50ms, non-blocking across 20 parallel reads, SHA-256 cache hit
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE import agent_auth, agent_routes, agent_scale


def _make_principal(user_id: str, token_id: str) -> SimpleNamespace:
    return SimpleNamespace(
        authenticated=True,
        user_id=user_id,
        email=f"{user_id}@example.com",
        is_agent=True,
        agent_token_id=token_id,
        agent_token_name="Scale Agent",
        agent_scopes=agent_auth.AGENT_SCOPE_SET,
    )


class Issue19And20McpScaleTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db_path = Path(self.tmp.name) / "issue19_20.sqlite3"
        self.env = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": str(self.db_path),
                "ZONETRADING_RATE_LIMIT_BACKTESTS_PER_MIN": "10",
                "ZONETRADING_RATE_LIMIT_READS_PER_MIN": "120",
                "ZONETRADING_RATE_LIMIT_PROPOSALS_PER_HOUR": "20",
            },
        )
        self.env.start()
        self.addCleanup(self.env.stop)

        agent_scale.rate_limiter.reset()
        agent_scale.backtest_job_manager.reset()
        self.addCleanup(agent_scale.rate_limiter.reset)
        self.addCleanup(agent_scale.backtest_job_manager.reset)

        self.app = FastAPI()
        self.app.include_router(agent_routes.router)
        self.app.dependency_overrides[agent_routes.get_paper_quote_provider] = lambda: (
            lambda sym: (
                {"bid": 2650.0, "ask": 2650.4, "last": 2650.2},
                {"tickSize": 0.01, "contractSize": 100.0, "minLot": 0.01, "lotStep": 0.01, "stopsLevel": 2.0},
            )
        )

    def test_issue19_five_endpoints_and_short_lived_session_jwt(self) -> None:
        p1 = _make_principal("user-19", "tok_19")
        with patch("BE.access_control.principal_for", return_value=p1):
            with TestClient(self.app) as client:
                h = {"Authorization": "Bearer zt_pat_tok19_secret"}

                # Exchange PAT -> short-lived internal session JWT
                ex = client.post("/api/agent/session/exchange", headers=h, json={"ttlSeconds": 120})
                self.assertEqual(ex.status_code, 200)
                ex_body = ex.json()
                self.assertTrue(ex_body["sessionToken"].startswith("zt_sjwt_"))
                self.assertEqual(ex_body["expiresIn"], 120)

                # Use the exchanged short-lived JWT directly without hitting principal_for
                jwt_headers = {"Authorization": f"Bearer {ex_body['sessionToken']}"}

                # 1. symbol-spec
                r_spec = client.get("/api/agent/symbol-spec?symbol=XAUUSD", headers=jwt_headers)
                self.assertEqual(r_spec.status_code, 200)
                self.assertAlmostEqual(r_spec.json()["spread"], 0.4, places=4)
                self.assertEqual(r_spec.json()["minLot"], 0.01)

                # 2. trade-history
                r_hist = client.get("/api/agent/trade-history?limit=20", headers=jwt_headers)
                self.assertEqual(r_hist.status_code, 200)
                self.assertIn("dailyRealizedPnl", r_hist.json())
                self.assertIn("dailyDrawdownPct", r_hist.json())

                # 3. economic-calendar (mock forex_factory so no network)
                with patch(
                    "BE.forex_factory.calendar_range",
                    return_value={"events": [{"title": "US CPI", "impact": "High", "country": "USD"}]},
                ):
                    r_cal = client.get("/api/agent/economic-calendar?hoursAhead=24&impact=High", headers=jwt_headers)
                self.assertEqual(r_cal.status_code, 200)
                self.assertEqual(r_cal.json()["count"], 1)

                # 4. orderflow-snapshot
                r_of = client.get("/api/agent/orderflow-snapshot?symbol=XAUUSD&timeframe=15m", headers=jwt_headers)
                self.assertEqual(r_of.status_code, 200)
                self.assertIn("liquidityHeatmap", r_of.json())

                # 5. write_trade_journal with actorType="agent"
                r_jrn = client.post(
                    "/api/agent/journal",
                    headers=jwt_headers,
                    json={
                        "symbol": "XAUUSD",
                        "side": "BUY",
                        "rationale": "HTF BOS + discount FVG entry",
                        "tags": ["smc"],
                    },
                )
                self.assertEqual(r_jrn.status_code, 200)
                self.assertEqual(r_jrn.json()["actorType"], "agent")
                self.assertIn("actor:agent", r_jrn.json()["tags"])

    def test_issue20_rate_limiter_429_and_async_backtest_concurrency_benchmark(self) -> None:
        p1 = _make_principal("user-20a", "tok_20a")
        p2 = _make_principal("user-20b", "tok_20b")

        worker_calls = 0
        worker_lock = threading.Lock()

        def fake_slow_backtest(payload: dict, timeout_ms: int | None = None) -> dict:
            nonlocal worker_calls
            with worker_lock:
                worker_calls += 1
            time.sleep(0.25)
            return {
                "ok": True,
                "metrics": {"netProfit": 320.0, "totalTrades": 12, "sharpe": 1.75},
                "trades": [],
                "durationMs": 250,
            }

        bars = {
            "t": [1700000000 + i * 3600 for i in range(20)],
            "o": [100.0 + i for i in range(20)],
            "h": [102.0 + i for i in range(20)],
            "l": [99.0 + i for i in range(20)],
            "c": [101.0 + i for i in range(20)],
            "v": [500.0 for _ in range(20)],
        }

        def auth_router(auth_header: str) -> SimpleNamespace:
            if "user20b" in auth_header:
                return p2
            return p1

        with patch("BE.access_control.principal_for", side_effect=auth_router), \
             patch("BE.agent_routes.run_headless_cli", side_effect=fake_slow_backtest):
            with TestClient(self.app) as client:
                h1 = {"Authorization": "Bearer zt_pat_user20a_secret"}
                h2 = {"Authorization": "Bearer zt_pat_user20b_secret"}

                # Benchmark 1: Submit slow async backtest (< 50ms) + 20 concurrent reads non-blocking
                t0 = time.perf_counter()
                r_job = client.post(
                    "/api/agent/jobs/backtest",
                    headers=h1,
                    json={"source": "//@version=6\nstrategy('Slow')", "bars": bars, "timeframe": "1h"},
                )
                submit_ms = (time.perf_counter() - t0) * 1000.0
                self.assertEqual(r_job.status_code, 200)
                self.assertLess(submit_ms, 50.0, f"Async job submit took {submit_ms:.2f}ms")
                job_id = r_job.json()["jobId"]
                self.assertIn(r_job.json()["status"], ("queued", "running"))

                # Strict owner_id isolation: user-20b gets 404 on GET & DELETE
                self.assertEqual(client.get(f"/api/agent/jobs/{job_id}", headers=h2).status_code, 404)
                self.assertEqual(client.delete(f"/api/agent/jobs/{job_id}", headers=h2).status_code, 404)

                # 20 concurrent read requests while backtest worker is busy
                def do_read(_: int) -> int:
                    return client.get("/api/agent/symbol-spec?symbol=XAUUSD", headers=h1).status_code

                t_reads = time.perf_counter()
                with ThreadPoolExecutor(max_workers=20) as pool:
                    read_statuses = list(pool.map(do_read, range(20)))
                reads_ms = (time.perf_counter() - t_reads) * 1000.0
                self.assertEqual(read_statuses, [200] * 20)

                # Poll until completed
                deadline = time.time() + 3.0
                status_body = None
                while time.time() < deadline:
                    status_body = client.get(f"/api/agent/jobs/{job_id}", headers=h1).json()
                    if status_body["status"] == "completed":
                        break
                    time.sleep(0.03)
                self.assertIsNotNone(status_body)
                self.assertEqual(status_body["status"], "completed")
                self.assertEqual(status_body["result"]["metrics"]["netProfit"], 320.0)

                # SHA-256 content-hash cache hit on identical 2nd submission (0 worker rerun)
                r_cached = client.post(
                    "/api/agent/jobs/backtest",
                    headers=h1,
                    json={"source": "//@version=6\nstrategy('Slow')", "bars": bars, "timeframe": "1h"},
                )
                self.assertEqual(r_cached.status_code, 200)
                self.assertTrue(r_cached.json()["cacheHit"])
                self.assertEqual(worker_calls, 1)

                # Benchmark 2: Rate limiter under 20 concurrent requests (limit=10/min, 2 already used -> 8 pass + 12 HTTP 429)
                def hit_backtest(idx: int) -> tuple[int, str | None]:
                    resp = client.post(
                        "/api/agent/jobs/backtest",
                        headers=h1,
                        json={"source": f"//@version=6\nstrategy('RL_{idx}')", "bars": bars, "timeframe": "1h"},
                    )
                    return resp.status_code, resp.headers.get("retry-after")

                with ThreadPoolExecutor(max_workers=20) as pool:
                    rl_results = list(pool.map(hit_backtest, range(20)))

                ok_count = sum(1 for code, _ in rl_results if code == 200)
                rl_429 = [(code, ra) for code, ra in rl_results if code == 429]
                self.assertEqual(ok_count, 8)
                self.assertEqual(len(rl_429), 12)
                for _, retry_after in rl_429:
                    self.assertIsNotNone(retry_after)
                    self.assertGreater(int(retry_after), 0)

                print(
                    f"BENCH_ISSUE20: async_submit_ms={submit_ms:.2f}ms "
                    f"20_concurrent_reads_ms={reads_ms:.2f}ms "
                    f"rate_limit_200={ok_count} rate_limit_429={len(rl_429)} cache_worker_calls={worker_calls}"
                )


if __name__ == "__main__":
    unittest.main()
