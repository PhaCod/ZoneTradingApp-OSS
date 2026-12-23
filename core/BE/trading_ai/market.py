"""Run upstream's pure local tools on current workspace candles, never external feeds."""

import math
from datetime import datetime, timezone
from BE.vendor.openmobius.scripts.kb_klines import _analyze_one_dict


def market_context(context):
    workspace = context.get("workspace") or {}
    raw_panes = workspace.get("panes", []) if isinstance(workspace, dict) else []
    if not isinstance(raw_panes, list):
        raw_panes = []
    if not raw_panes and isinstance(context.get("candles"), list):
        raw_panes = [
            {
                "paneId": context.get("targetPaneId"),
                "symbol": context.get("symbol"),
                "timeframe": context.get("timeframe"),
                "candles": context["candles"],
            }
        ]
    panes = []
    for pane in raw_panes[:4]:
        if not isinstance(pane, dict):
            continue
        rows = []
        candles = pane.get("candles")
        for bar in (candles if isinstance(candles, list) else [])[-180:]:
            if not isinstance(bar, dict):
                continue
            values = [bar.get(key) for key in ("time", "open", "high", "low", "close")]
            if not all(
                isinstance(value, (int, float))
                and not isinstance(value, bool)
                and math.isfinite(value)
                for value in values
            ):
                continue
            if values[2] < max(values[1], values[3], values[4]) or values[3] > min(
                values[1], values[2], values[4]
            ):
                continue
            volume = bar.get("volume")
            rows.append(
                [
                    *values,
                    (
                        volume
                        if isinstance(volume, (int, float)) and math.isfinite(volume)
                        else 0
                    ),
                ]
            )
        rows = sorted({row[0]: row for row in rows}.values(), key=lambda row: row[0])
        result = {
            "paneId": str(pane.get("paneId", ""))[:80],
            "symbol": str(pane.get("symbol", ""))[:80],
            "timeframe": str(pane.get("timeframe", ""))[:20],
            "barCount": len(rows),
            "replay": bool(pane.get("replay")),
            "source": "ZoneTrading workspace snapshot; not independently refreshed",
            "priceBasis": "broker",
        }
        if rows:
            features = _analyze_one_dict(
                {"candles": rows, "interval": result["timeframe"]}, label="workspace"
            )
            result.update(
                {
                    "lastBarTime": rows[-1][0],
                    "lastClose": rows[-1][4],
                    "atr14": features["atr14"],
                    "range": features["range"],
                    "trendPct": features["trend_pct"],
                    "structure": {
                        key: value[-4:] if isinstance(value, list) else value
                        for key, value in features["structure"].items()
                    },
                    "fvgs": features["fvgs"][-3:],
                    "orderBlocks": features["order_blocks"][-3:],
                    "sweeps": features["sweeps"][-3:],
                    "swings": features["swings"][-6:],
                    "recentCandles": rows[-3:],
                    "volumeSource": "broker/tick volume when supplied; missing volume is not evidence",
                }
            )
        else:
            result["status"] = "unavailable"
        panes.append(result)
    return {
        "capturedAt": datetime.now(timezone.utc).isoformat(),
        "targetPaneId": str(context.get("targetPaneId", ""))[:80],
        "panes": panes,
        "tool": "OpenMobius local OHLCV feature extractor (heuristic ICT/SMC, not every school's native analyzer)",
    }
