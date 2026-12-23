"""Compact model-only snapshots without changing chart documents or price precision."""

BASE_COLUMNS = ("time", "open", "high", "low", "close")
ALLOWED_COLUMNS = {*BASE_COLUMNS, "volume"}


def candle_table(value):
    if not isinstance(value, list) or not value:
        return value
    if not all(
        isinstance(bar, dict)
        and set(BASE_COLUMNS).issubset(bar)
        and set(bar).issubset(ALLOWED_COLUMNS)
        for bar in value
    ):
        return value
    columns = [*BASE_COLUMNS]
    if any("volume" in bar for bar in value):
        columns.append("volume")
    return {
        "columns": columns,
        "rows": [[bar.get(column) for column in columns] for bar in value],
    }


def compact_context(source):
    result = dict(source)
    workspace = source.get("workspace")
    if isinstance(workspace, dict) and isinstance(workspace.get("panes"), list):
        panes = workspace["panes"]
        active = next(
            (
                pane
                for pane in panes
                if isinstance(pane, dict)
                and pane.get("paneId") == source.get("targetPaneId")
            ),
            None,
        )
        if active:
            # Target identity remains explicit; duplicate OHLC/indicator data adds no information.
            for field in ("candles", "indicators", "visibleRange"):
                if field in active and source.get(field) == active[field]:
                    result.pop(field, None)
        result["workspace"] = {
            **workspace,
            "panes": [
                (
                    {**pane, "candles": candle_table(pane["candles"])}
                    if isinstance(pane, dict) and "candles" in pane
                    else pane
                )
                for pane in panes
            ],
        }
    if "candles" in result:
        result["candles"] = candle_table(result["candles"])
    return result
