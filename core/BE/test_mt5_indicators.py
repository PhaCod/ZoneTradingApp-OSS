import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from BE.mt5_indicators import bridge, library
from BE.mt5_indicators.snapshot import build_snapshot, first_difference, parse_snapshot
from BE.mt5_indicators.templates import (
    bgr_hex,
    decode,
    encode,
    hex_bgr,
    muted_inputs,
    parse_set,
    parse_template,
    with_inputs,
)

TEMPLATE = """<chart>
id=1
symbol=XAUUSD
period_type=0
period_size=1
windows_total=2

<window>
height=100.000000
objects=1

<indicator>
name=Main
path=
apply=1
</indicator>

<indicator>
name=Custom Indicator
path=Indicators\\ZoneTrading\\abc.ex5
apply=0
scale_fix_min=0
scale_fix_max=0

<graph>
name=BUY
draw=3
style=0
width=2
arrow=233
color=16776960
</graph>

<graph>
name=Trend
draw=8
style=2
width=1
color=255,65280
</graph>
<inputs>
General Configuration=
InpPeriod=14
InpRisk=0.4
InpShow=true
InpAlertPopup=true
InpPushNotify=true
InpAlertBars=3
InpBuyColor=5287756
InpLabel=Plan
</inputs>
</indicator>
<object>
type=2
name=PLAN_E_1
date1=1
value1=2
</object>
</window>
</chart>
"""


class TemplateTests(unittest.TestCase):
    def test_plots_inputs_and_colors(self):
        parsed = parse_template(TEMPLATE, "Indicators\\ZoneTrading\\abc.ex5")
        self.assertEqual(parsed.window, 0)
        self.assertEqual(
            [(plot.title, plot.draw, plot.arrow) for plot in parsed.plots],
            [("BUY", "arrow", 233), ("Trend", "color_line", None)],
        )
        self.assertEqual(parsed.plots[0].colors, ["#00ffff"])
        self.assertEqual(parsed.plots[1].colors, ["#ff0000", "#00ff00"])
        self.assertEqual(parsed.plots[1].style, "dotted")
        kinds = {item.name: item.kind for item in parsed.inputs}
        self.assertEqual(
            kinds,
            {
                "General Configuration": "group",
                "InpPeriod": "number",
                "InpRisk": "number",
                "InpShow": "bool",
                "InpAlertPopup": "bool",
                "InpPushNotify": "bool",
                "InpAlertBars": "number",
                "InpBuyColor": "color",
                "InpLabel": "text",
            },
        )
        self.assertEqual(parsed.inputs[1].group, "General Configuration")

    def test_inputs_are_written_by_name_and_objects_dropped(self):
        text = with_inputs(
            TEMPLATE,
            "Indicators\\ZoneTrading\\abc.ex5",
            {
                "InpPeriod": 21.0,
                "InpRisk": "0.5",
                "InpShow": False,
                "InpBuyColor": "#ff0000",
                "InpLabel": "x\ny",
                "Unknown": 3,
            },
        )
        self.assertIn("InpPeriod=21\n", text)
        self.assertIn("InpRisk=0.5\n", text)
        self.assertIn("InpShow=false\n", text)
        self.assertIn("InpBuyColor=255\n", text)
        self.assertIn("InpLabel=Plan\n", text)  # multi-line text refused
        self.assertNotIn("Unknown", text)
        self.assertNotIn("<object>", text)

    def test_notification_switches_are_muted(self):
        muted = muted_inputs(TEMPLATE, "Indicators\\ZoneTrading\\abc.ex5")
        # Bool switches only: numeric inputs with similar names keep their values.
        self.assertEqual(muted, {"InpAlertPopup": False, "InpPushNotify": False})

    def test_encoding_and_colors(self):
        self.assertEqual(decode(encode("a=1\n")), "a=1\r\n")
        self.assertEqual(bgr_hex(255), "#ff0000")
        self.assertIsNone(bgr_hex(4294967295))
        self.assertEqual(hex_bgr("#0000ff"), 0xFF0000)

    def test_set_file(self):
        values = parse_set(
            decode(
                encode(
                    "; saved\nInpPeriod=20||14||1||50||N\nInpShow=false\n\nbad line\n"
                )
            )
        )
        self.assertEqual(values, {"InpPeriod": "20", "InpShow": "false"})


class SnapshotTests(unittest.TestCase):
    def test_round_trip_and_difference(self):
        objects = [{"n": "a", "t": 2}]
        first = parse_snapshot(
            build_snapshot(1, 0, [60, 120, 180], [[1.0, None, 3.0]], objects, "hi")
        )
        self.assertEqual(first.buffers, [[1.0, None, 3.0]])
        self.assertEqual(first.objects, objects)
        self.assertEqual(first.comment, "hi")
        second = parse_snapshot(
            build_snapshot(2, 0, [120, 180, 240], [[None, 3.5, 4.0]])
        )
        self.assertIsNone(second.objects)
        self.assertEqual(first_difference(first, second), 1)
        self.assertEqual(first_difference(None, second), 0)


class FakeHandle:
    id = "data1"

    def __init__(self, data: Path, role: str = "data", default: bool = False) -> None:
        self.data = data
        self.role = role
        self.default = default
        self.calls: list[str] = []

    def descriptor(self):
        return {"connected": True, "role": self.role, "defaultData": self.default}

    def call(self, method, params=None, timeout=None):
        self.calls.append(method)
        if method == "bridge_paths":
            return {
                "path": str(self.data),
                "dataPath": str(self.data),
                "symbol": "XAUUSD",
            }
        if method == "bridge_start":
            beat(self.data)
            return {}
        raise AssertionError(method)


def beat(data: Path, version: int = bridge.BRIDGE_VERSION) -> None:
    files = data / "MQL5" / "Files" / "ZoneTradingBridge"
    files.mkdir(parents=True, exist_ok=True)
    (files / "heartbeat.txt").write_text(f"version={version}\n")


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.data = root / "terminal"
        os.environ[library.DIRECTORY_ENV] = str(root / "library")
        self.item = library.add("Owner@Example.com", "My Indi.ex5", b"EX5" * 10)
        patcher = mock.patch.object(bridge, "compile_script", self.fake_compile)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self.temp.cleanup)
        self.addCleanup(os.environ.pop, library.DIRECTORY_ENV, None)

    @staticmethod
    def fake_compile(metaeditor, source):
        source.with_suffix(".ex5").write_bytes(b"compiled")

    def files(self) -> Path:
        return self.data / "MQL5" / "Files" / "ZoneTradingBridge"

    def commands(self) -> list[str]:
        return [
            path.read_text() for path in sorted((self.files() / "cmd").glob("*.txt"))
        ]

    def test_library_ownership(self):
        self.assertEqual(self.item["name"], "My Indi")
        self.assertEqual(len(library.items("owner@example.com")), 1)
        self.assertEqual(library.items("other@example.com"), [])
        with self.assertRaises(library.LibraryError):
            library.add("owner@example.com", "x.dll", b"1")

    def test_non_data_terminal_needs_a_confirmed_restart(self):
        (self.data / "MetaEditor64.exe").parent.mkdir(parents=True, exist_ok=True)
        (self.data / "MetaEditor64.exe").write_bytes(b"")
        host = bridge.BridgeHost(FakeHandle(self.data, role="trade"))
        with self.assertRaises(bridge.BridgeError) as caught:
            host.subscribe(
                "owner@example.com", self.item["id"], "XAUUSD", 15, {}, 500, False
            )
        self.assertEqual(caught.exception.code, "restart_required")
        host.subscribe(
            "owner@example.com", self.item["id"], "XAUUSD", 15, {}, 500, True
        )
        self.assertIn("bridge_start", host.handle.calls)

    def test_default_data_terminal_restarts_without_asking(self):
        (self.data / "MetaEditor64.exe").parent.mkdir(parents=True, exist_ok=True)
        (self.data / "MetaEditor64.exe").write_bytes(b"")
        # A data+trade terminal that is the default data source (user's setup).
        host = bridge.BridgeHost(FakeHandle(self.data, role="both", default=True))
        host.subscribe(
            "owner@example.com", self.item["id"], "XAUUSD", 15, {}, 500, False
        )
        self.assertIn("bridge_start", host.handle.calls)

    def test_indicator_uploaded_after_start_restarts_the_terminal(self):
        (self.data / "MetaEditor64.exe").parent.mkdir(parents=True, exist_ok=True)
        (self.data / "MetaEditor64.exe").write_bytes(b"")
        handle = FakeHandle(self.data)
        host = bridge.BridgeHost(handle)
        host.subscribe(
            "owner@example.com", self.item["id"], "XAUUSD", 15, {}, 500, False
        )
        self.assertEqual(handle.calls.count("bridge_start"), 1)
        installed = self.data / "MQL5" / "Indicators" / "ZoneTrading"
        self.assertTrue((installed / f"{self.item['id']}.ex5").exists())
        # Already indexed: no further restart.
        host.subscribe(
            "owner@example.com", self.item["id"], "XAUUSD", 60, {}, 500, False
        )
        self.assertEqual(handle.calls.count("bridge_start"), 1)
        # A new upload is installed and indexed by one restart.
        late = library.add("owner@example.com", "Late.ex5", b"EX5" * 11)
        host.subscribe("owner@example.com", late["id"], "XAUUSD", 15, {}, 500, False)
        self.assertEqual(handle.calls.count("bridge_start"), 2)
        self.assertIn(late["id"], host.indexed)

    def test_cannot_load_after_core_restart_asks_trading_terminals(self):
        (self.data / "MetaEditor64.exe").parent.mkdir(parents=True, exist_ok=True)
        (self.data / "MetaEditor64.exe").write_bytes(b"")
        beat(self.data)  # the bridge kept running while Core restarted
        handle = FakeHandle(self.data, role="trade")
        host = bridge.BridgeHost(handle)
        sub = host.subscribe(
            "owner@example.com", self.item["id"], "XAUUSD", 15, {}, 500, False
        )
        out = self.files() / "out"
        out.mkdir(parents=True, exist_ok=True)
        (out / f"{sub.id}.state").write_text("state=error\nerror=load:4802\n")
        host.refresh(sub)
        self.assertEqual(sub.error, "restart_required")
        self.assertNotIn("bridge_start", handle.calls)
        host.subscribe(
            "owner@example.com", self.item["id"], "XAUUSD", 15, {}, 500, True
        )
        self.assertIn("bridge_start", handle.calls)

    def test_older_running_bridge_is_restarted(self):
        (self.data / "MetaEditor64.exe").parent.mkdir(parents=True, exist_ok=True)
        (self.data / "MetaEditor64.exe").write_bytes(b"")
        beat(self.data, version=1)
        handle = FakeHandle(self.data, default=True, role="both")
        host = bridge.BridgeHost(handle)
        host.subscribe(
            "owner@example.com", self.item["id"], "XAUUSD", 15, {}, 500, False
        )
        self.assertEqual(handle.calls.count("bridge_start"), 1)
        # A trading terminal running an old bridge asks first.
        beat(self.data, version=1)
        other = bridge.BridgeHost(FakeHandle(self.data, role="trade"))
        with self.assertRaises(bridge.BridgeError) as caught:
            other.subscribe(
                "owner@example.com", self.item["id"], "XAUUSD", 15, {}, 500, False
            )
        self.assertEqual(caught.exception.code, "restart_required")

    def test_subscription_flow_with_inputs(self):
        (self.data / "MetaEditor64.exe").parent.mkdir(parents=True, exist_ok=True)
        (self.data / "MetaEditor64.exe").write_bytes(b"")
        handle = FakeHandle(self.data)
        host = bridge.BridgeHost(handle)
        sub = host.subscribe(
            "owner@example.com",
            self.item["id"],
            "XAUUSD",
            15,
            {"InpPeriod": 30},
            500,
            False,
        )
        self.assertTrue(
            (
                self.data
                / "MQL5"
                / "Indicators"
                / "ZoneTrading"
                / f"{self.item['id']}.ex5"
            ).exists()
        )
        # No default template yet: the defaults run first to learn input names.
        self.assertIn("template=\n", self.commands()[-1])
        out = self.files() / "out"
        out.mkdir(parents=True, exist_ok=True)
        (out / f"{sub.id}.state").write_text("state=running\nwindow=0\nbuffers=1\n")
        saved = self.data / "MQL5" / "Profiles" / "Templates"
        saved.mkdir(parents=True, exist_ok=True)
        (saved / f"ZoneTradingBridge_{sub.id}.tpl").write_bytes(
            encode(TEMPLATE.replace("abc", self.item["id"]))
        )
        host.refresh(sub)
        self.assertIsNotNone(library.default_template(self.item["id"]))
        last = self.commands()[-1]
        self.assertIn(f"template={sub.id}.use.tpl", last)
        use = decode((self.files() / "tpl" / f"{sub.id}.use.tpl").read_bytes())
        self.assertIn("InpPeriod=30", use)

        # The re-attached run publishes snapshots; payloads carry deltas.
        (out / f"{sub.id}.state").write_text("state=running\nwindow=0\nbuffers=1\n")
        (saved / f"ZoneTradingBridge_{sub.id}.tpl").write_bytes(
            encode(TEMPLATE.replace("abc", self.item["id"]))
        )
        (out / f"{sub.id}.dat").write_bytes(
            build_snapshot(
                1,
                0,
                [60, 120],
                [[1.0, 2.0]],
                # Trade history arrows of the account are dropped.
                [{"n": "o", "t": 1}, {"n": "autotrade #1 buy 0.1", "t": 31}],
            )
        )
        host.refresh(sub)
        full = host.payload(sub, 0)
        self.assertTrue(full["full"])
        self.assertEqual(full["objects"], [{"n": "o", "t": 1}])
        self.assertEqual(full["template"]["plots"][0]["title"], "BUY")
        time.sleep(0.01)
        (out / f"{sub.id}.dat").write_bytes(
            build_snapshot(2, 0, [60, 120], [[1.0, 2.5]])
        )
        host.refresh(sub)
        delta = host.payload(sub, 1)
        self.assertFalse(delta["full"])
        self.assertEqual(
            (delta["start"], delta["times"], delta["buffers"]), (1, [120], [[2.5]])
        )
        self.assertNotIn("objects", delta)

        host.unsubscribe(sub.id, "owner@example.com")
        self.assertIn("op=detach", self.commands()[-1])
        self.assertNotIn(sub.id, host.subs)

    def test_first_run_without_inputs_attaches_again_through_the_template(self):
        (self.data / "MetaEditor64.exe").parent.mkdir(parents=True, exist_ok=True)
        (self.data / "MetaEditor64.exe").write_bytes(b"")
        host = bridge.BridgeHost(FakeHandle(self.data))
        sub = host.subscribe(
            "owner@example.com", self.item["id"], "XAUUSD", 15, {}, 500, False
        )
        self.assertIn("template=\n", self.commands()[-1])
        self.assertEqual(host.payload(sub, 0)["state"], "loading")
        out = self.files() / "out"
        out.mkdir(parents=True, exist_ok=True)
        (out / f"{sub.id}.state").write_text("state=running\nwindow=0\nbuffers=1\n")
        saved = self.data / "MQL5" / "Profiles" / "Templates"
        saved.mkdir(parents=True, exist_ok=True)
        (saved / f"ZoneTradingBridge_{sub.id}.tpl").write_bytes(
            encode(TEMPLATE.replace("abc", self.item["id"]))
        )
        host.refresh(sub)
        # Objects are drawn on the chart only by a template-loaded indicator.
        self.assertIn(f"template={sub.id}.use.tpl", self.commands()[-1])
        use = decode((self.files() / "tpl" / f"{sub.id}.use.tpl").read_bytes())
        self.assertIn("InpAlertPopup=false", use)
        stored = library.default_template(self.item["id"])
        self.assertIn("InpAlertPopup=true", stored)

    def test_unsupported_timeframe(self):
        host = bridge.BridgeHost(FakeHandle(self.data))
        with self.assertRaises(bridge.BridgeError):
            host.subscribe(
                "owner@example.com", self.item["id"], "XAUUSD", 7, {}, 500, False
            )


if __name__ == "__main__":
    unittest.main()


class AccessTests(unittest.TestCase):
    """Only accounts granted MT5 indicators may use the routes."""

    def setUp(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from BE import user_access
        from BE.mt5_indicators.routes import build_router
        from BE.user_sync import router as auth_router

        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        patcher = mock.patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": os.path.join(self.temp.name, "u.sqlite3"),
                library.DIRECTORY_ENV: os.path.join(self.temp.name, "library"),
            },
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        user_access.invalidate_cache()
        self.access = user_access
        app = FastAPI()
        app.include_router(auth_router)
        app.include_router(build_router())
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def headers(self, email):
        token = self.client.post(
            "/api/auth/login", json={"email": email, "password": "correct-horse-1"}
        ).json()["accessToken"]
        return {"Authorization": f"Bearer {token}"}

    def test_grant_controls_access(self):
        granted = self.access.create_user(
            "granted@example.test", "correct-horse-1", mt5_indicators=True
        )
        other = self.access.create_user("other@example.test", "correct-horse-1")
        self.assertTrue(granted.mt5_indicators)
        self.assertFalse(other.mt5_indicators)
        self.assertTrue(granted.payload()["mt5Indicators"])
        allowed = self.headers("granted@example.test")
        denied = self.headers("other@example.test")
        self.assertEqual(
            self.client.get("/api/mt5-indicators/access", headers=allowed).json(),
            {"allowed": True},
        )
        self.assertEqual(
            self.client.get("/api/mt5-indicators/access", headers=denied).json(),
            {"allowed": False},
        )
        self.assertEqual(
            self.client.get("/api/mt5-indicators/library", headers=allowed).status_code,
            200,
        )
        response = self.client.get("/api/mt5-indicators/library", headers=denied)
        self.assertEqual(response.status_code, 403)
        # Withdrawing the grant (or locking the account) closes the routes.
        self.access.update_user(granted.user_id, mt5_indicators=False)
        self.assertEqual(
            self.client.get("/api/mt5-indicators/library", headers=allowed).status_code,
            403,
        )
        self.access.update_user(other.user_id, mt5_indicators=True)
        self.assertTrue(self.access.mt5_indicators_allowed("OTHER@example.test"))
        self.access.delete_user(other.user_id)
        self.assertFalse(self.access.mt5_indicators_allowed("other@example.test"))
