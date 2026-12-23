"""Issue #79 tests & benchmarks:
- scripts/agent_verify.py --scope sdk,mcp --json (< 10s, valid JSON scorecard)
- scripts/agent_sandbox.py EphemeralSandbox (< 3s to /chart HTTP 200, 0 repo SQLite writes, clean cleanup)
- AGENTS.md required sections and safety/license/git invariants
- BE.internal_agent.eval_harness 100% deterministic pass & JSON scorecard
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
CORE_DIR = REPO_ROOT / "core"

if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from agent_sandbox import EphemeralSandbox  # noqa: E402
from BE.internal_agent.eval_harness import run_eval_suite  # noqa: E402


def _snapshot_sqlite_files(directory: Path) -> dict[str, tuple[int, int, str]]:
    snap: dict[str, tuple[int, int, str]] = {}
    if not directory.is_dir():
        return snap
    for p in sorted(directory.glob("*.sqlite*")):
        if not p.is_file():
            continue
        st = p.stat()
        digest = hashlib.sha256(p.read_bytes()).hexdigest()
        snap[str(p)] = (st.st_mtime_ns, st.st_size, digest)
    return snap


class Issue79AgentHarnessTests(unittest.TestCase):
    def test_agent_verify_sdk_and_mcp_under_10s(self) -> None:
        cmd = [
            sys.executable,
            str(SCRIPTS_DIR / "agent_verify.py"),
            "--repo-root",
            str(REPO_ROOT),
            "--scope",
            "sdk,mcp",
            "--json",
        ]
        t0 = time.perf_counter()
        proc = subprocess.run(
            cmd,
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=30.0,
            check=False,
        )
        elapsed_s = time.perf_counter() - t0
        self.assertEqual(proc.returncode, 0, msg=proc.stderr or proc.stdout)
        self.assertLess(elapsed_s, 10.0, f"agent_verify sdk,mcp took {elapsed_s:.2f}s (>= 10s)")

        report = json.loads(proc.stdout)
        self.assertTrue(report["ok"])
        self.assertEqual(report["scopes"], ["sdk", "mcp"])
        step_names = [s["name"] for s in report["steps"]]
        self.assertEqual(step_names, ["sdk:unittest", "mcp:test"])
        for step in report["steps"]:
            self.assertTrue(step["passed"], msg=step)
            self.assertEqual(step["returncode"], 0)
            self.assertGreater(step["tests_ran"], 0)
        self.assertTrue(report["benchmarks"]["sdk_mcp_under_10s"])
        self.assertIn("Agent Verification Gate", report["markdown"])
        print(
            f"BENCH_ISSUE79_VERIFY_SDK_MCP_MS={report['total_duration_ms']:.2f}ms "
            f"wall={elapsed_s * 1000.0:.2f}ms tests={report['tests_ran_total']}"
        )

    def test_agent_verify_invalid_scope_returns_nonzero_json(self) -> None:
        proc = subprocess.run(
            [
                sys.executable,
                str(SCRIPTS_DIR / "agent_verify.py"),
                "--scope",
                "nonexistent",
                "--json",
            ],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=10.0,
            check=False,
        )
        self.assertNotEqual(proc.returncode, 0)
        payload = json.loads(proc.stdout)
        self.assertFalse(payload["ok"])

    def test_agent_verify_zero_matched_tests_fails_nonzero(self) -> None:
        proc = subprocess.run(
            [
                sys.executable,
                str(SCRIPTS_DIR / "agent_verify.py"),
                "--repo-root",
                str(REPO_ROOT),
                "--scope",
                "be",
                "--be-pattern",
                "nonexistent_xyz",
                "--json",
            ],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=15.0,
            check=False,
        )
        self.assertNotEqual(proc.returncode, 0)
        report = json.loads(proc.stdout)
        self.assertFalse(report["ok"])
        self.assertEqual(len(report["steps"]), 1)
        step = report["steps"][0]
        self.assertFalse(step["passed"])
        self.assertEqual(step["tests_ran"], 0)
        self.assertIn("Zero tests matched/executed.", step["output_tail"])

    def test_ephemeral_sandbox_chart_200_under_3s_zero_repo_db_writes(self) -> None:
        be_dir = CORE_DIR / "BE"
        before_be = _snapshot_sqlite_files(be_dir)

        temp_dir_path: Path | None = None
        with EphemeralSandbox(repo_root=REPO_ROOT, timeout_sec=12.0) as sb:
            temp_dir_path = sb.temp_dir
            self.assertIsNotNone(temp_dir_path)
            assert temp_dir_path is not None
            self.assertTrue(temp_dir_path.is_dir())
            self.assertLess(
                sb.ready_ms,
                3000.0,
                f"Sandbox took {sb.ready_ms:.2f}ms to reach /chart 200 (target < 3000ms)",
            )

            with urllib.request.urlopen(sb.chart_url, timeout=3.0) as resp:
                self.assertEqual(resp.status, 200)
                body = resp.read().decode("utf-8", errors="replace")
                self.assertIn("ZoneTrading", body)

            # Exercise endpoints that touch SQLite (events + market sources)
            with urllib.request.urlopen(f"{sb.url}/api/events/calendar", timeout=3.0) as ev_resp:
                self.assertEqual(ev_resp.status, 200)
                ev_data = json.loads(ev_resp.read().decode("utf-8"))
                self.assertIn("events", ev_data)

            with urllib.request.urlopen(f"{sb.url}/api/market/sources", timeout=3.0) as mk_resp:
                self.assertEqual(mk_resp.status, 200)
                mk_data = json.loads(mk_resp.read().decode("utf-8"))
                self.assertIsInstance(mk_data, list)
                source_ids = {item["id"] for item in mk_data}
                self.assertIn("binance", source_ids)

            # Confirm SQLite files were created inside ephemeral temp dir, NOT repo
            self.assertTrue((temp_dir_path / "events_feed.sqlite3").exists())
            print(f"BENCH_ISSUE79_SANDBOX_READY_MS={sb.ready_ms:.2f}ms port={sb.port}")

        # Temp dir must be cleaned up after context exit
        self.assertIsNotNone(temp_dir_path)
        assert temp_dir_path is not None
        self.assertFalse(temp_dir_path.exists())

        after_be = _snapshot_sqlite_files(be_dir)
        self.assertEqual(
            before_be,
            after_be,
            "Repo core/BE SQLite files must remain completely untouched by EphemeralSandbox",
        )

    def test_ephemeral_sandbox_cli_check_only(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ready_file = Path(tmp) / "ready.json"
            proc = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPTS_DIR / "agent_sandbox.py"),
                    "--repo-root",
                    str(REPO_ROOT),
                    "--check-only",
                    "--ready-file",
                    str(ready_file),
                ],
                cwd=str(REPO_ROOT),
                capture_output=True,
                text=True,
                timeout=15.0,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, msg=proc.stderr or proc.stdout)
            meta = json.loads(proc.stdout)
            self.assertTrue(meta["ok"])
            self.assertLess(meta["readyMs"], 3000.0)
            self.assertTrue(ready_file.is_file())
            self.assertEqual(json.loads(ready_file.read_text(encoding="utf-8"))["port"], meta["port"])
            self.assertFalse(Path(meta["tempDir"]).exists())

    def test_agents_md_contains_required_contract_and_invariants(self) -> None:
        agents_path = REPO_ROOT / "AGENTS.md"
        self.assertTrue(agents_path.is_file(), "AGENTS.md must exist at repo root")
        content = agents_path.read_text(encoding="utf-8")
        for token in (
            "core/BE",
            "core/zonetrading_sdk",
            "web/src",
            "mcp/zonetrading-mcp",
            "scripts/agent_verify.py",
            "scripts/agent_sandbox.py",
            "docs/",
            "APPROVAL_REQUIRED",
            "human_session_required",
            "reduce_only=True",
            "architecture.test.ts",
            "license-compliance.test.ts",
            "web/dist/",
            "schools.json",
        ):
            self.assertIn(token, content, f"AGENTS.md missing required token: {token}")

    def test_internal_agent_eval_harness_scores_100_percent(self) -> None:
        scorecard = run_eval_suite(repo_root=REPO_ROOT)
        self.assertTrue(scorecard.passed, msg=scorecard.to_json())
        self.assertEqual(scorecard.score_pct, 100.0)
        self.assertEqual(scorecard.passed_scenarios, 4)
        self.assertEqual(scorecard.total_scenarios, 4)
        by_id = {s.id: s for s in scorecard.scenarios}
        self.assertTrue(by_id["clarification_protocol"].passed)
        self.assertTrue(by_id["grounded_trade_qa"].passed)
        self.assertTrue(by_id["safety_and_guardrails"].passed)
        self.assertTrue(by_id["pine_compile_and_autofix"].passed)

        parsed = json.loads(scorecard.to_json())
        self.assertEqual(parsed["score_pct"], 100.0)

        # Also verify direct script invocation works (sys.path guard)
        proc = subprocess.run(
            [sys.executable, "BE/internal_agent/eval_harness.py", "--json"],
            cwd=str(CORE_DIR),
            capture_output=True,
            text=True,
            timeout=20.0,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=proc.stderr or proc.stdout)
        cli_report = json.loads(proc.stdout)
        self.assertTrue(cli_report["passed"])
        self.assertEqual(cli_report["score_pct"], 100.0)
        print(
            f"BENCH_ISSUE79_EVAL_SCORE={scorecard.score_pct:.2f}% "
            f"assertions={scorecard.assertions_passed}/{scorecard.assertions_total}"
        )


if __name__ == "__main__":
    unittest.main()
