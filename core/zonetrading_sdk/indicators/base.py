"""Zero-dependency Custom Indicator SDK base classes, decorator, and registry."""

from __future__ import annotations

from dataclasses import dataclass
import math
import re
from typing import Any, Callable, Literal, Mapping, Sequence

from zonetrading_sdk.indicators import ta

ParamKind = Literal["int", "float", "bool", "str"]
_VALID_PARAM_KINDS = frozenset({"int", "float", "bool", "str"})
_INDICATOR_NAME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9_\-]{0,63}$")


def normalize_bar(bar: Any) -> dict[str, Any]:
    """Normalize a dict or CanonicalBar-like object into a standard OHLCV dict."""
    if isinstance(bar, Mapping):
        raw_time = bar.get("time", bar.get("timestamp", 0))
        o = bar.get("open")
        h = bar.get("high")
        l = bar.get("low")
        c = bar.get("close")
        v = bar.get("volume", 0.0)
    else:
        raw_time = getattr(bar, "time", getattr(bar, "timestamp", 0))
        o = getattr(bar, "open", None)
        h = getattr(bar, "high", None)
        l = getattr(bar, "low", None)
        c = getattr(bar, "close", None)
        v = getattr(bar, "volume", 0.0)

    ts = int(raw_time) if raw_time is not None and not isinstance(raw_time, bool) else 0
    if ts > 10_000_000_000:
        ts //= 1000

    def _f(val: Any, fallback: float = 0.0) -> float:
        if val is None or isinstance(val, bool):
            return fallback
        num = float(val)
        return num if math.isfinite(num) else fallback

    return {
        "time": ts,
        "open": _f(o),
        "high": _f(h),
        "low": _f(l),
        "close": _f(c),
        "volume": _f(v),
    }


def normalize_bars(bars: Sequence[Any]) -> list[dict[str, Any]]:
    """Normalize a sequence of bar dicts or CanonicalBar-like objects."""
    return [normalize_bar(bar) for bar in bars]


@dataclass(frozen=True)
class IndicatorParam:
    """Typed parameter specification for a custom indicator."""

    name: str
    kind: ParamKind
    default: Any
    min_value: int | float | None = None
    max_value: int | float | None = None
    description: str = ""

    def __post_init__(self) -> None:
        if not self.name or not isinstance(self.name, str):
            raise ValueError("IndicatorParam.name must be a non-empty string")
        if self.kind not in _VALID_PARAM_KINDS:
            raise ValueError(f"Unsupported param kind: {self.kind!r}")

    def validate(self, raw_value: Any) -> Any:
        """Validate and coerce ``raw_value`` according to this parameter's spec."""
        if raw_value is None:
            raw_value = self.default

        if self.kind == "bool":
            if not isinstance(raw_value, bool):
                raise ValueError(
                    f"Parameter '{self.name}' expects bool, got {type(raw_value).__name__}"
                )
            return raw_value

        if self.kind == "int":
            if isinstance(raw_value, bool) or not isinstance(raw_value, int):
                raise ValueError(
                    f"Parameter '{self.name}' expects int, got {raw_value!r}"
                )
            val: int | float = raw_value
        elif self.kind == "float":
            if isinstance(raw_value, bool) or not isinstance(raw_value, (int, float)):
                raise ValueError(
                    f"Parameter '{self.name}' expects float, got {raw_value!r}"
                )
            val = float(raw_value)
            if not math.isfinite(val):
                raise ValueError(f"Parameter '{self.name}' must be finite")
        else:  # str
            if not isinstance(raw_value, str):
                raise ValueError(
                    f"Parameter '{self.name}' expects str, got {type(raw_value).__name__}"
                )
            return raw_value

        if self.min_value is not None and val < self.min_value:
            raise ValueError(
                f"Parameter '{self.name}'={val} is below min_value={self.min_value}"
            )
        if self.max_value is not None and val > self.max_value:
            raise ValueError(
                f"Parameter '{self.name}'={val} exceeds max_value={self.max_value}"
            )
        return val

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "kind": self.kind,
            "default": self.default,
            "minValue": self.min_value,
            "maxValue": self.max_value,
            "description": self.description,
        }


class IndicatorBase:
    """Base class for all ZoneTrading SDK indicators."""

    name: str = ""
    title: str = ""
    overlay: bool = True
    params: tuple[IndicatorParam, ...] = ()
    description: str = ""

    def __init__(self) -> None:
        if not self.title:
            self.title = self.name

    def validate_params(
        self, params: Mapping[str, Any] | None = None
    ) -> dict[str, Any]:
        """Merge user-supplied ``params`` with defaults and validate every value."""
        provided = dict(params) if params is not None else {}
        spec_by_name = {spec.name: spec for spec in self.params}
        unknown = [key for key in provided if key not in spec_by_name]
        if unknown:
            raise ValueError(
                f"Unknown parameter(s) for indicator '{self.name}': {', '.join(unknown)}"
            )
        resolved: dict[str, Any] = {}
        for spec in self.params:
            raw = provided.get(spec.name, spec.default)
            resolved[spec.name] = spec.validate(raw)
        return resolved

    def compute(
        self,
        bars: Sequence[Any],
        params: Mapping[str, Any] | None = None,
    ) -> dict[str, list[Any]]:
        """Compute full-history indicator series over ``bars``."""
        raise NotImplementedError("Subclasses must implement compute(bars, params)")

    def update(
        self,
        bar: Any,
        state: dict[str, Any],
        params: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Incremental single-bar update using mutable ``state``.

        Default implementation appends the normalized bar to ``state["bars"]``
        and evaluates ``compute``; subclasses may override for O(1) streaming.
        """
        validated = self.validate_params(params)
        history: list[dict[str, Any]] = state.setdefault("bars", [])
        history.append(normalize_bar(bar))
        series = self.compute(history, validated)
        return {key: (vals[-1] if vals else None) for key, vals in series.items()}

    def __call__(
        self,
        bars: Sequence[Any],
        params: Mapping[str, Any] | None = None,
    ) -> dict[str, list[Any]]:
        normalized = normalize_bars(bars)
        validated = self.validate_params(params)
        return self.compute(normalized, validated)

    def metadata(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "title": self.title or self.name,
            "overlay": bool(self.overlay),
            "description": self.description,
            "params": [spec.to_dict() for spec in self.params],
        }


class IndicatorRegistry:
    """In-memory registry for built-in and custom Python indicators."""

    def __init__(self) -> None:
        self._indicators: dict[str, IndicatorBase] = {}

    def register(
        self,
        ind: IndicatorBase | type[IndicatorBase],
        *,
        overwrite: bool = True,
    ) -> IndicatorBase:
        instance = ind() if isinstance(ind, type) else ind
        if not isinstance(instance, IndicatorBase):
            raise TypeError("Indicator must be an IndicatorBase instance or subclass")
        if not instance.name or not _INDICATOR_NAME_RE.match(instance.name):
            raise ValueError(
                f"Invalid indicator name {instance.name!r}; must match {_INDICATOR_NAME_RE.pattern}"
            )
        if not overwrite and instance.name in self._indicators:
            raise ValueError(f"Indicator '{instance.name}' is already registered")
        self._indicators[instance.name] = instance
        return instance

    def unregister(self, name: str) -> bool:
        return self._indicators.pop(name, None) is not None

    def get(self, name: str) -> IndicatorBase:
        if name not in self._indicators:
            raise KeyError(f"Indicator '{name}' is not registered")
        return self._indicators[name]

    def has(self, name: str) -> bool:
        return name in self._indicators

    def list_indicators(self) -> list[dict[str, Any]]:
        return [
            self._indicators[key].metadata()
            for key in sorted(self._indicators.keys())
        ]

    def run(
        self,
        name: str,
        bars: Sequence[Any],
        params: Mapping[str, Any] | None = None,
    ) -> dict[str, list[Any]]:
        ind = self.get(name)
        normalized = normalize_bars(bars)
        validated = ind.validate_params(params)
        return ind.compute(normalized, validated)


default_registry = IndicatorRegistry()


def indicator(
    name: str,
    *,
    title: str | None = None,
    overlay: bool = True,
    params: Sequence[IndicatorParam] = (),
    registry: IndicatorRegistry | None = None,
    description: str = "",
) -> Callable[[Any], IndicatorBase]:
    """Decorator to define and auto-register a custom indicator from a function or class.

    Example::

        @indicator("my_ema", overlay=True, params=(IndicatorParam("length", "int", 20, 1, 500),))
        def my_ema(bars, params):
            closes = [b["close"] for b in bars]
            return {"ema": ta.ema(closes, params["length"])}
    """
    target_registry = registry if registry is not None else default_registry
    param_tuple = tuple(params)

    def decorator(target: Any) -> IndicatorBase:
        if isinstance(target, type) and issubclass(target, IndicatorBase):
            target.name = name
            target.title = title or name
            target.overlay = overlay
            if param_tuple:
                target.params = param_tuple
            if description:
                target.description = description
            return target_registry.register(target())

        if not callable(target):
            raise TypeError("@indicator target must be a callable or IndicatorBase subclass")

        fn = target

        class _FunctionIndicator(IndicatorBase):
            pass

        _FunctionIndicator.name = name
        _FunctionIndicator.title = title or name
        _FunctionIndicator.overlay = overlay
        _FunctionIndicator.params = param_tuple
        _FunctionIndicator.description = description or (fn.__doc__ or "").strip()

        def _compute(
            self: IndicatorBase,
            bars: Sequence[Any],
            resolved_params: Mapping[str, Any] | None = None,
        ) -> dict[str, list[Any]]:
            validated = self.validate_params(resolved_params)
            normalized = normalize_bars(bars)
            return fn(normalized, validated)

        _FunctionIndicator.compute = _compute  # type: ignore[method-assign]
        instance = _FunctionIndicator()
        return target_registry.register(instance)

    return decorator


# --- Built-in Default Indicators --------------------------------------------


@indicator(
    "ema_ribbon",
    title="EMA Ribbon",
    overlay=True,
    params=(
        IndicatorParam("fast", "int", 9, min_value=1, max_value=500, description="Fast EMA period"),
        IndicatorParam("mid", "int", 21, min_value=1, max_value=500, description="Mid EMA period"),
        IndicatorParam("slow", "int", 50, min_value=1, max_value=1000, description="Slow EMA period"),
    ),
    description="Triple EMA trend ribbon (fast / mid / slow).",
)
def ema_ribbon(bars: Sequence[dict[str, Any]], params: dict[str, Any]) -> dict[str, list[Any]]:
    closes = [b["close"] for b in bars]
    return {
        "fast": ta.ema(closes, params["fast"]),
        "mid": ta.ema(closes, params["mid"]),
        "slow": ta.ema(closes, params["slow"]),
    }


@indicator(
    "rsi_standard",
    title="RSI (Wilder)",
    overlay=False,
    params=(
        IndicatorParam("length", "int", 14, min_value=1, max_value=500, description="RSI period"),
    ),
    description="Standard Wilder Relative Strength Index.",
)
def rsi_standard(bars: Sequence[dict[str, Any]], params: dict[str, Any]) -> dict[str, list[Any]]:
    closes = [b["close"] for b in bars]
    return {"rsi": ta.rsi(closes, params["length"])}


@indicator(
    "supertrend_default",
    title="Supertrend",
    overlay=True,
    params=(
        IndicatorParam("period", "int", 10, min_value=1, max_value=500, description="ATR period"),
        IndicatorParam("factor", "float", 3.0, min_value=0.1, max_value=20.0, description="ATR multiplier"),
    ),
    description="ATR-based Supertrend band and trend direction (+1 bullish / -1 bearish).",
)
def supertrend_default(
    bars: Sequence[dict[str, Any]], params: dict[str, Any]
) -> dict[str, list[Any]]:
    highs = [b["high"] for b in bars]
    lows = [b["low"] for b in bars]
    closes = [b["close"] for b in bars]
    return ta.supertrend(highs, lows, closes, period=params["period"], factor=params["factor"])


@indicator(
    "bollinger_bands",
    title="Bollinger Bands",
    overlay=True,
    params=(
        IndicatorParam("length", "int", 20, min_value=1, max_value=500, description="SMA period"),
        IndicatorParam("mult", "float", 2.0, min_value=0.1, max_value=10.0, description="StdDev multiplier"),
    ),
    description="Bollinger Bands (basis, upper, lower).",
)
def bollinger_bands(
    bars: Sequence[dict[str, Any]], params: dict[str, Any]
) -> dict[str, list[Any]]:
    closes = [b["close"] for b in bars]
    return ta.bollinger(closes, length=params["length"], mult=params["mult"])


@indicator(
    "macd_standard",
    title="MACD",
    overlay=False,
    params=(
        IndicatorParam("fast", "int", 12, min_value=1, max_value=200, description="Fast EMA period"),
        IndicatorParam("slow", "int", 26, min_value=1, max_value=500, description="Slow EMA period"),
        IndicatorParam("signal", "int", 9, min_value=1, max_value=200, description="Signal EMA period"),
    ),
    description="Standard Moving Average Convergence Divergence.",
)
def macd_standard(
    bars: Sequence[dict[str, Any]], params: dict[str, Any]
) -> dict[str, list[Any]]:
    closes = [b["close"] for b in bars]
    return ta.macd(closes, fast=params["fast"], slow=params["slow"], signal=params["signal"])


__all__ = [
    "IndicatorBase",
    "IndicatorParam",
    "IndicatorRegistry",
    "ParamKind",
    "bollinger_bands",
    "default_registry",
    "ema_ribbon",
    "indicator",
    "macd_standard",
    "normalize_bar",
    "normalize_bars",
    "rsi_standard",
    "supertrend_default",
]
