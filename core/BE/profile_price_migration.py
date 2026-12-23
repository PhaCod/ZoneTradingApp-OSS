"""Read missing account line styles from an owned ZoneTrading workspace snapshot."""

import json


def object_value(value):
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, TypeError):
            return {}
    return value if isinstance(value, dict) else {}


def workspace_price_preferences(db, user_id):
    row = db.execute(
        "SELECT payload FROM workspace_records WHERE owner_id=? ORDER BY updated_at DESC LIMIT 1",
        ("user:" + user_id,),
    ).fetchone()
    if row is None:
        return {}
    document = object_value(row["payload"])
    layout = object_value(document.get("layout"))
    extensions = object_value(layout.get("extensions"))
    terminal = object_value(extensions.get("terminal"))
    values = object_value(terminal.get("values"))
    preferences = object_value(values.get("trader_prefs:" + user_id))
    contexts = object_value(preferences.get("chartSymbolContextPreferences"))
    active = layout.get("activePaneId")
    for key, context in contexts.items():
        try:
            if json.loads(key) == [active]:
                return {**preferences, **object_value(context)}
        except (ValueError, TypeError):
            continue
    return preferences
