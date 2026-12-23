"""MetaTrader 5 chart templates (.tpl) and input presets (.set).

A template saved by the terminal after the bridge loaded an indicator is the
only place another program can read that indicator's plot styles (draw type,
colours, width, arrow code), levels, sub-window and named inputs. Core then
writes a copy with the chosen input values (by name, never by position) for the
bridge to apply. Chart objects stored in a template are dropped: the indicator
draws its own again.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

# ENUM_DRAW_TYPE as stored in templates (the high bit marks built-in indicators).
DRAW_TYPES = {
    0: "none",
    1: "line",
    2: "histogram",
    3: "arrow",
    4: "section",
    5: "histogram2",
    6: "zigzag",
    7: "filling",
    8: "color_line",
    9: "color_section",
    10: "color_histogram",
    11: "color_histogram2",
    12: "color_arrow",
    13: "color_zigzag",
    14: "bars",
    15: "candles",
    16: "color_bars",
    17: "color_candles",
}

# Indicator buffers used by each draw type, in buffer order (values, then a
# colour index buffer for the color_* types).
BUFFERS = {
    "none": 1,
    "line": 1,
    "histogram": 1,
    "arrow": 1,
    "section": 1,
    "histogram2": 2,
    "zigzag": 2,
    "filling": 2,
    "color_line": 2,
    "color_section": 2,
    "color_histogram": 2,
    "color_histogram2": 3,
    "color_arrow": 2,
    "color_zigzag": 3,
    "bars": 4,
    "candles": 4,
    "color_bars": 5,
    "color_candles": 5,
}

LINE_STYLES = {0: "solid", 1: "dashed", 2: "dotted", 3: "dashed", 4: "dashed"}
IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
COLOR_NAME = re.compile(r"(colou?r|clr)", re.IGNORECASE)
NONE_COLOR = 0xFFFFFFFF


class TemplateError(ValueError):
    pass


def decode(data: bytes) -> str:
    """Templates and presets are UTF-16 (with BOM) when MT5 writes them."""

    if data.startswith(b"\xff\xfe") or data.startswith(b"\xfe\xff"):
        return data.decode("utf-16")
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8")
    if len(data) > 1 and data[1:2] == b"\x00":
        return data.decode("utf-16-le")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("cp1252")


def encode(text: str) -> bytes:
    """As the terminal writes templates: UTF-16 LE with BOM and CRLF lines."""

    body = text.replace("\r\n", "\n").replace("\n", "\r\n")
    return b"\xff\xfe" + body.encode("utf-16-le")


def bgr_hex(value: Any) -> str | None:
    """MQL colour (0x00BBGGRR) as #rrggbb; clrNONE and blanks are None."""

    try:
        number = int(str(value).strip())
    except (TypeError, ValueError):
        return None
    if number < 0 or number >= NONE_COLOR:
        return None
    red, green, blue = number & 0xFF, (number >> 8) & 0xFF, (number >> 16) & 0xFF
    return f"#{red:02x}{green:02x}{blue:02x}"


def hex_bgr(value: str) -> int | None:
    match = re.fullmatch(r"#?([0-9a-fA-F]{6})", value.strip())
    if not match:
        return None
    raw = match.group(1)
    red, green, blue = int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16)
    return red | (green << 8) | (blue << 16)


@dataclass
class Plot:
    title: str
    draw: str
    style: str
    width: int
    colors: list[str | None]
    arrow: int | None = None
    shift: int = 0


@dataclass
class Level:
    value: float
    color: str | None
    style: str
    width: int
    text: str


@dataclass
class Input:
    name: str
    value: str
    kind: str  # group, bool, number, color, text
    group: str = ""


@dataclass
class IndicatorTemplate:
    path: str
    window: int
    plots: list[Plot] = field(default_factory=list)
    levels: list[Level] = field(default_factory=list)
    inputs: list[Input] = field(default_factory=list)
    fixed_min: float | None = None
    fixed_max: float | None = None

    def to_json(self) -> dict[str, Any]:
        return {
            "path": self.path,
            "window": self.window,
            "plots": [vars(plot) for plot in self.plots],
            "levels": [vars(level) for level in self.levels],
            "inputs": [vars(item) for item in self.inputs],
            "scale": {"min": self.fixed_min, "max": self.fixed_max},
        }


def _blocks(lines: list[str], tag: str) -> list[tuple[int, int]]:
    """(start, end) line indexes of top-level ``<tag>`` blocks inside ``lines``."""

    found: list[tuple[int, int]] = []
    depth = 0
    start = -1
    for index, line in enumerate(lines):
        if line == f"<{tag}>":
            if depth == 0:
                start = index
            depth += 1
        elif line == f"</{tag}>" and depth:
            depth -= 1
            if depth == 0:
                found.append((start, index))
    return found


def _fields(lines: list[str]) -> dict[str, list[str]]:
    values: dict[str, list[str]] = {}
    for line in lines:
        if "=" in line and not line.startswith("<"):
            key, _, value = line.partition("=")
            values.setdefault(key, []).append(value)
    return values


def _number(value: str | None, default: float = 0.0) -> float:
    try:
        return float(value) if value not in (None, "") else default
    except ValueError:
        return default


def input_kind(name: str, value: str) -> str:
    if value == "" and not IDENTIFIER.match(name):
        return "group"
    lowered = value.strip().lower()
    if lowered in ("true", "false"):
        return "bool"
    if re.fullmatch(r"-?\d+", value.strip()):
        return "color" if COLOR_NAME.search(name) else "number"
    if re.fullmatch(r"-?\d+\.\d*(e-?\d+)?", lowered):
        return "number"
    return "text"


def parse_inputs(lines: list[str]) -> list[Input]:
    inputs: list[Input] = []
    group = ""
    for line in lines:
        if "=" not in line:
            continue
        name, _, value = line.partition("=")
        kind = input_kind(name, value)
        if kind == "group":
            group = name
        inputs.append(Input(name=name, value=value, kind=kind, group=group))
    return inputs


def parse_template(text: str, path_hint: str = "") -> IndicatorTemplate:
    """The first custom indicator of a template (``path_hint`` picks one)."""

    lines = [line.strip() for line in text.replace("\r", "").split("\n")]
    for window_index, (w_start, w_end) in enumerate(_blocks(lines, "window")):
        window = lines[w_start + 1 : w_end]
        for start, end in _blocks(window, "indicator"):
            block = window[start + 1 : end]
            head = _fields([line for line in block if not line.startswith("<")][:40])
            path = (head.get("path") or [""])[0]
            if not path or (path_hint and path_hint.lower() not in path.lower()):
                continue
            result = IndicatorTemplate(path=path, window=window_index)
            if (head.get("scale_fix_min") or ["0"])[0] == "1":
                result.fixed_min = _number((head.get("scale_fix_min_val") or [""])[0])
            if (head.get("scale_fix_max") or ["0"])[0] == "1":
                result.fixed_max = _number((head.get("scale_fix_max_val") or [""])[0])
            for g_start, g_end in _blocks(block, "graph"):
                values = _fields(block[g_start + 1 : g_end])
                raw = int(_number((values.get("draw") or ["1"])[0], 1))
                draw = DRAW_TYPES.get(raw & 0x7F, "line")
                colors = [
                    bgr_hex(part)
                    for entry in values.get("color", [])
                    for part in entry.split(",")
                    if part != ""
                ]
                arrow = values.get("arrow")
                result.plots.append(
                    Plot(
                        title=(values.get("name") or [""])[0],
                        draw=draw,
                        style=LINE_STYLES.get(
                            int(_number((values.get("style") or ["0"])[0])), "solid"
                        ),
                        width=max(
                            1, int(_number((values.get("width") or ["1"])[0], 1))
                        ),
                        colors=colors,
                        arrow=int(_number(arrow[0])) if arrow else None,
                        shift=int(_number((values.get("shift") or ["0"])[0])),
                    )
                )
            for l_start, l_end in _blocks(block, "level"):
                values = _fields(block[l_start + 1 : l_end])
                result.levels.append(
                    Level(
                        value=_number((values.get("level") or ["0"])[0]),
                        color=bgr_hex((values.get("color") or [""])[0]),
                        style=LINE_STYLES.get(
                            int(_number((values.get("style") or ["2"])[0], 2)), "dotted"
                        ),
                        width=max(
                            1, int(_number((values.get("width") or ["1"])[0], 1))
                        ),
                        text=(values.get("descr") or [""])[0],
                    )
                )
            for i_start, i_end in _blocks(block, "inputs"):
                result.inputs = parse_inputs(block[i_start + 1 : i_end])
            return result
    raise TemplateError("indicator_not_in_template")


def parse_set(text: str) -> dict[str, str]:
    """An MT5 preset: ``name=value`` (optimisation fields after ``||`` ignored)."""

    values: dict[str, str] = {}
    for raw in text.replace("\r", "").split("\n"):
        line = raw.strip()
        if not line or line.startswith(";") or line.startswith("#") or "=" not in line:
            continue
        name, _, value = line.partition("=")
        name = name.strip()
        if name:
            values[name] = value.split("||", 1)[0]
    return values


# Bool inputs that make the indicator notify (popups, sounds, push, e-mail).
_NOTIFY = re.compile(r"alert|popup|sound|push|mail|notif", re.IGNORECASE)


def muted_inputs(text: str, path: str) -> dict[str, bool]:
    """Notification switches turned off: the server terminal runs unattended."""

    return {
        item.name: False
        for item in parse_template(text, path).inputs
        if item.kind == "bool" and _NOTIFY.search(item.name)
    }


def normalise_value(item: Input, value: Any) -> str | None:
    """A user value in template syntax, or None when it does not fit the input."""

    if item.kind == "group":
        return None
    if item.kind == "bool":
        if isinstance(value, bool):
            return "true" if value else "false"
        text = str(value).strip().lower()
        return text if text in ("true", "false") else None
    if item.kind == "color":
        if isinstance(value, str) and value.startswith("#"):
            converted = hex_bgr(value)
            return None if converted is None else str(converted)
    if item.kind in ("number", "color"):
        if isinstance(value, bool):
            return None
        try:
            number = float(value)
        except (TypeError, ValueError):
            return None
        if number != number or number in (float("inf"), float("-inf")):
            return None
        if re.fullmatch(r"-?\d+", item.value.strip()):
            return str(int(number))
        return repr(number)
    text = str(value)
    return None if "\n" in text or "\r" in text or len(text) > 1000 else text


def with_inputs(text: str, path: str, values: dict[str, Any]) -> str:
    """The template with ``values`` (by input name) and without stored objects."""

    lines = text.replace("\r", "").split("\n")
    stripped = [line.strip() for line in lines]
    # Objects drawn by an earlier run would otherwise come back as stale drawings.
    keep = [True] * len(lines)
    for start, end in _blocks(stripped, "object"):
        for index in range(start, end + 1):
            keep[index] = False
    output: list[str] = []
    in_target = False
    in_inputs = False
    defaults = {item.name: item for item in parse_template(text, path).inputs}
    for index, line in enumerate(lines):
        if not keep[index]:
            continue
        clean = stripped[index]
        if clean.startswith("path="):
            in_target = clean[5:].lower() == path.lower()
        if in_target and clean == "<inputs>":
            in_inputs = True
        elif clean == "</inputs>":
            in_inputs = False
        elif in_inputs and "=" in clean:
            name, _, _old = clean.partition("=")
            item = defaults.get(name)
            if item is not None and name in values:
                value = normalise_value(item, values[name])
                if value is not None:
                    line = f"{name}={value}"
        output.append(line)
    return "\n".join(output)
