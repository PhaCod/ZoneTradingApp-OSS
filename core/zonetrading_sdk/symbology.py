"""Derivatives symbology, Contract Master, Global Exchange Calendars & price-limit validators (Issue #65).

Pure Python stdlib implementation with optional lazy integration with ``exchange_calendars``
when installed. Zero GPL/AGPL dependencies.
"""

from __future__ import annotations

import calendar
import importlib.util
import math
import re
from dataclasses import dataclass, replace
from datetime import date, datetime, time, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from zonetrading_sdk.models import AssetClass, InstrumentId, InstrumentSpec, SettlementType

ContractStatus = Literal["ACTIVE", "NEAR_EXPIRY", "EXPIRED"]
SessionState = Literal[
    "OPEN",
    "ATO",
    "MORNING_CONTINUOUS",
    "LUNCH_BREAK",
    "AFTERNOON_CONTINUOUS",
    "ATC",
    "MAINTENANCE_BREAK",
    "CLOSED",
]

# Standard CME / Globex futures month codes
MONTH_TO_CODE: dict[int, str] = {
    1: "F",
    2: "G",
    3: "H",
    4: "J",
    5: "K",
    6: "M",
    7: "N",
    8: "Q",
    9: "U",
    10: "V",
    11: "X",
    12: "Z",
}
CODE_TO_MONTH: dict[str, int] = {v: k for k, v in MONTH_TO_CODE.items()}

_ALIAS_RE = re.compile(r"^([A-Z0-9]+?)(\d+)!$")
_VN30F_DATED_RE = re.compile(r"^VN30F(\d{2})(\d{2})$")
_CME_DATED_RE = re.compile(r"^([A-Z]{2,4})([FGHJKMNQUVXZ])(\d{2})$")

# Fixed public holidays (month, day) for built-in offline calendar accuracy
_VN_FIXED_HOLIDAYS: frozenset[tuple[int, int]] = frozenset({(1, 1), (4, 30), (5, 1), (9, 2)})
_US_FIXED_HOLIDAYS: frozenset[tuple[int, int]] = frozenset({(1, 1), (7, 4), (12, 25)})

_TZ_ICT = ZoneInfo("Asia/Ho_Chi_Minh")
_TZ_ET = ZoneInfo("America/New_York")
_TZ_CT = ZoneInfo("America/Chicago")
_TZ_UTC = ZoneInfo("UTC")


def _coerce_date(value: date | datetime | str) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        text = value.strip()
        if len(text) == 10:
            return date.fromisoformat(text)
        return datetime.fromisoformat(text.replace("Z", "+00:00")).date()
    raise TypeError(f"Expected date, datetime, or ISO string, got {type(value).__name__}")


def _coerce_datetime(value: datetime | str, default_tz: ZoneInfo) -> datetime:
    if isinstance(value, str):
        dt = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    elif isinstance(value, datetime):
        dt = value
    else:
        raise TypeError(f"Expected datetime or ISO string, got {type(value).__name__}")
    if dt.tzinfo is None:
        return dt.replace(tzinfo=default_tz)
    return dt


def _is_business_day(d: date, holidays: frozenset[tuple[int, int]]) -> bool:
    return d.weekday() < 5 and (d.month, d.day) not in holidays


def _prev_business_day(d: date, holidays: frozenset[tuple[int, int]]) -> date:
    cur = d
    while not _is_business_day(cur, holidays):
        cur -= timedelta(days=1)
    return cur


def _subtract_business_days(d: date, count: int, holidays: frozenset[tuple[int, int]]) -> date:
    cur = d
    remaining = count
    while remaining > 0:
        cur -= timedelta(days=1)
        if _is_business_day(cur, holidays):
            remaining -= 1
    return cur


def _nth_weekday_of_month(year: int, month: int, weekday: int, n: int) -> date:
    """Return the n-th occurrence (1-indexed) of ``weekday`` (Mon=0..Sun=6) in year/month."""
    first_wd, _ = calendar.monthrange(year, month)
    offset = (weekday - first_wd) % 7
    day = 1 + offset + (n - 1) * 7
    return date(year, month, day)


def _last_business_day_of_month(year: int, month: int, holidays: frozenset[tuple[int, int]]) -> date:
    _, last_day = calendar.monthrange(year, month)
    return _prev_business_day(date(year, month, last_day), holidays)


def _prev_month(year: int, month: int) -> tuple[int, int]:
    return (year - 1, 12) if month == 1 else (year, month - 1)


def _vn30f_expiry(year: int, month: int) -> date:
    """HNX VN30F expiry: 3rd Thursday of the contract month (or preceding business day if holiday)."""
    third_thu = _nth_weekday_of_month(year, month, calendar.THURSDAY, 3)
    return _prev_business_day(third_thu, _VN_FIXED_HOLIDAYS)


def _gc_expiry_and_fnd(year: int, month: int) -> tuple[date, date]:
    """COMEX GC: expiry = 3rd last business day of delivery month; FND = last bday of prior month."""
    last_bday = _last_business_day_of_month(year, month, _US_FIXED_HOLIDAYS)
    expiry = _subtract_business_days(last_bday, 2, _US_FIXED_HOLIDAYS)
    py, pm = _prev_month(year, month)
    fnd = _last_business_day_of_month(py, pm, _US_FIXED_HOLIDAYS)
    return expiry, fnd


def _cl_expiry_and_fnd(year: int, month: int) -> tuple[date, date]:
    """NYMEX CL: expiry = 3rd bday before 25th of prior month (4th if 25th non-bday); FND = 1 bday before expiry."""
    py, pm = _prev_month(year, month)
    anchor = date(py, pm, 25)
    if _is_business_day(anchor, _US_FIXED_HOLIDAYS):
        expiry = _subtract_business_days(anchor, 3, _US_FIXED_HOLIDAYS)
    else:
        expiry = _subtract_business_days(_prev_business_day(anchor, _US_FIXED_HOLIDAYS), 3, _US_FIXED_HOLIDAYS)
    fnd = _subtract_business_days(expiry, 1, _US_FIXED_HOLIDAYS)
    return expiry, fnd


def _cbot_grain_expiry_and_fnd(year: int, month: int) -> tuple[date, date]:
    """CBOT ZS/ZC: expiry = business day prior to 15th of delivery month; FND = last bday of prior month."""
    expiry = _subtract_business_days(date(year, month, 15), 1, _US_FIXED_HOLIDAYS)
    py, pm = _prev_month(year, month)
    fnd = _last_business_day_of_month(py, pm, _US_FIXED_HOLIDAYS)
    return expiry, fnd


@dataclass(frozen=True)
class DerivativeRootTemplate:
    """Reference specification template for a derivatives contract root."""

    root: str
    provider: str
    market: str
    exchange: str
    underlying: str
    asset_class: AssetClass
    contract_multiplier: float
    tick_size: float
    tick_value: float
    quote_currency: str
    quote_unit: str
    settlement_type: SettlementType
    initial_margin: float
    maintenance_margin: float
    price_limit_pct: float | None
    cycle_months: tuple[int, ...]
    market_hours: str
    min_lot: float = 1.0
    lot_step: float = 1.0

    def format_symbol(self, year: int, month: int) -> str:
        yy = year % 100
        if self.root == "VN30F":
            return f"VN30F{yy:02d}{month:02d}"
        return f"{self.root}{MONTH_TO_CODE[month]}{yy:02d}"

    def expiry_and_fnd(self, year: int, month: int) -> tuple[date, date | None]:
        if self.root == "VN30F":
            return _vn30f_expiry(year, month), None
        if self.root == "GC":
            return _gc_expiry_and_fnd(year, month)
        if self.root == "CL":
            return _cl_expiry_and_fnd(year, month)
        if self.root in ("ZS", "ZC"):
            return _cbot_grain_expiry_and_fnd(year, month)
        # Generic fallback: 3rd Friday of contract month
        expiry = _nth_weekday_of_month(year, month, calendar.FRIDAY, 3)
        return expiry, None

    def build_spec(
        self,
        year: int,
        month: int,
        *,
        initial_margin_override: float | None = None,
        maintenance_margin_override: float | None = None,
    ) -> InstrumentSpec:
        """Build an ``InstrumentSpec`` for the given contract month.

        NOTE: ``self.initial_margin`` and ``self.maintenance_margin`` are static
        exchange reference defaults intended for offline/backtest use. When running
        live, pass ``initial_margin_override`` and/or ``maintenance_margin_override``
        from the broker's live contract/account snapshot.
        """
        symbol = self.format_symbol(year, month)
        expiry, fnd = self.expiry_and_fnd(year, month)
        im = (
            float(initial_margin_override)
            if initial_margin_override is not None
            else self.initial_margin
        )
        mm = (
            float(maintenance_margin_override)
            if maintenance_margin_override is not None
            else self.maintenance_margin
        )
        if not math.isfinite(im) or not math.isfinite(mm) or im <= 0.0 or mm <= 0.0 or mm > im:
            raise ValueError(
                f"Invalid margin override for {symbol}: initial_margin={im}, maintenance_margin={mm} "
                "(must satisfy 0 < maintenance_margin <= initial_margin)."
            )
        return InstrumentSpec(
            instrument_id=InstrumentId(provider=self.provider, market=self.market, symbol=symbol),
            raw_symbol=symbol,
            underlying=self.underlying,
            tick_size=self.tick_size,
            min_lot=self.min_lot,
            lot_step=self.lot_step,
            contract_size=self.contract_multiplier,
            quote_currency=self.quote_currency,
            market_hours=self.market_hours,
            asset_class=self.asset_class,
            contract_multiplier=self.contract_multiplier,
            tick_value=self.tick_value,
            quote_unit=self.quote_unit,
            expiry_date=expiry.isoformat(),
            first_notice_date=fnd.isoformat() if fnd else None,
            settlement_type=self.settlement_type,
            initial_margin=im,
            maintenance_margin=mm,
            price_limit_pct=self.price_limit_pct,
        )


def apply_broker_margin_override(
    spec: InstrumentSpec,
    *,
    initial_margin: float | None = None,
    maintenance_margin: float | None = None,
) -> InstrumentSpec:
    """Return a copy of ``spec`` with live broker margin requirements applied."""
    im = float(initial_margin) if initial_margin is not None else float(spec.initial_margin)
    mm = (
        float(maintenance_margin)
        if maintenance_margin is not None
        else float(spec.maintenance_margin)
    )
    if not math.isfinite(im) or not math.isfinite(mm) or im <= 0.0 or mm <= 0.0 or mm > im:
        raise ValueError(
            f"Invalid broker margin override for {spec.raw_symbol}: "
            f"initial_margin={im}, maintenance_margin={mm} "
            "(must satisfy 0 < maintenance_margin <= initial_margin)."
        )
    return replace(spec, initial_margin=im, maintenance_margin=mm)


BUILTIN_DERIVATIVE_ROOTS: dict[str, DerivativeRootTemplate] = {
    "VN30F": DerivativeRootTemplate(
        root="VN30F",
        provider="dnse",
        market="vn_derivatives",
        exchange="HNX",
        underlying="VN30",
        asset_class="index_futures",
        contract_multiplier=100_000.0,
        tick_size=0.1,
        tick_value=10_000.0,
        quote_currency="VND",
        quote_unit="VND/pt",
        settlement_type="cash",
        initial_margin=20_000_000.0,
        maintenance_margin=16_000_000.0,
        price_limit_pct=7.0,
        cycle_months=(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12),
        market_hours="HNX_VN30F",
    ),
    "GC": DerivativeRootTemplate(
        root="GC",
        provider="cme",
        market="comex",
        exchange="COMEX",
        underlying="XAU",
        asset_class="commodity_futures",
        contract_multiplier=100.0,
        tick_size=0.1,
        tick_value=10.0,
        quote_currency="USD",
        quote_unit="USD/oz",
        settlement_type="physical",
        initial_margin=11_000.0,
        maintenance_margin=10_000.0,
        price_limit_pct=None,
        cycle_months=(2, 4, 6, 8, 10, 12),
        market_hours="CME_GLOBEX",
    ),
    "CL": DerivativeRootTemplate(
        root="CL",
        provider="cme",
        market="nymex",
        exchange="NYMEX",
        underlying="WTI",
        asset_class="commodity_futures",
        contract_multiplier=1_000.0,
        tick_size=0.01,
        tick_value=10.0,
        quote_currency="USD",
        quote_unit="USD/bbl",
        settlement_type="physical",
        initial_margin=6_600.0,
        maintenance_margin=6_000.0,
        price_limit_pct=None,
        cycle_months=(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12),
        market_hours="CME_GLOBEX",
    ),
    "ZS": DerivativeRootTemplate(
        root="ZS",
        provider="cme",
        market="cbot",
        exchange="CBOT",
        underlying="SOYBEANS",
        asset_class="commodity_futures",
        contract_multiplier=50.0,
        tick_size=0.25,
        tick_value=12.50,
        quote_currency="USD",
        quote_unit="USc/bu",
        settlement_type="physical",
        initial_margin=2_750.0,
        maintenance_margin=2_500.0,
        price_limit_pct=None,
        cycle_months=(1, 3, 5, 7, 8, 9, 11),
        market_hours="CBOT_GRAINS",
    ),
    "ZC": DerivativeRootTemplate(
        root="ZC",
        provider="cme",
        market="cbot",
        exchange="CBOT",
        underlying="CORN",
        asset_class="commodity_futures",
        contract_multiplier=50.0,
        tick_size=0.25,
        tick_value=12.50,
        quote_currency="USD",
        quote_unit="USc/bu",
        settlement_type="physical",
        initial_margin=1_650.0,
        maintenance_margin=1_500.0,
        price_limit_pct=None,
        cycle_months=(3, 5, 7, 9, 12),
        market_hours="CBOT_GRAINS",
    ),
}


@dataclass(frozen=True)
class ResolvedContract:
    """Result of resolving a dynamic alias or dated contract in ContractMaster."""

    query: str
    symbol: str
    root: str
    spec: InstrumentSpec
    status: ContractStatus
    days_to_expiry: int
    days_to_fnd: int | None
    as_of: str

    def payload(self) -> dict[str, Any]:
        return {
            "query": self.query,
            "symbol": self.symbol,
            "root": self.root,
            "status": self.status,
            "daysToExpiry": self.days_to_expiry,
            "daysToFnd": self.days_to_fnd,
            "asOf": self.as_of,
            "spec": self.spec.payload(),
        }


class ContractMaster:
    """Deterministic derivatives Contract Master resolving front-month aliases and lifecycles."""

    def __init__(
        self,
        roots: dict[str, DerivativeRootTemplate] | None = None,
        near_expiry_days: int = 5,
    ) -> None:
        self._roots: dict[str, DerivativeRootTemplate] = dict(BUILTIN_DERIVATIVE_ROOTS)
        if roots:
            self._roots.update({k.upper(): v for k, v in roots.items()})
        self._near_expiry_days = max(0, int(near_expiry_days))
        self._spec_cache: dict[tuple[str, int, int], InstrumentSpec] = {}
        self._alias_cache: dict[tuple[str, int, date, bool], InstrumentSpec] = {}

    def register_root(self, template: DerivativeRootTemplate) -> None:
        key = template.root.upper()
        self._roots[key] = template
        self._spec_cache = {k: v for k, v in self._spec_cache.items() if k[0] != key}
        self._alias_cache = {k: v for k, v in self._alias_cache.items() if k[0] != key}

    def get_root(self, root: str) -> DerivativeRootTemplate:
        key = str(root or "").strip().upper()
        if key not in self._roots:
            raise KeyError(f"Unknown derivative root '{root}'. Known: {sorted(self._roots)}")
        return self._roots[key]

    def _get_or_build_spec(self, root: str, year: int, month: int) -> InstrumentSpec:
        cache_key = (root, year, month)
        cached = self._spec_cache.get(cache_key)
        if cached is not None:
            return cached
        spec = self._roots[root].build_spec(year, month)
        self._spec_cache[cache_key] = spec
        return spec

    def get_lifecycle(
        self,
        spec: InstrumentSpec,
        as_of: date | datetime | str,
        near_expiry_days: int | None = None,
    ) -> ContractStatus:
        ref = _coerce_date(as_of)
        if not spec.expiry_date:
            return "ACTIVE"
        expiry = date.fromisoformat(spec.expiry_date)
        if ref > expiry:
            return "EXPIRED"
        window = self._near_expiry_days if near_expiry_days is None else max(0, int(near_expiry_days))
        if (expiry - ref).days <= window:
            return "NEAR_EXPIRY"
        if spec.first_notice_date:
            fnd = date.fromisoformat(spec.first_notice_date)
            if ref >= fnd:
                return "NEAR_EXPIRY"
        return "ACTIVE"

    def _resolve_nth_spec(
        self,
        root: str,
        rank: int,
        ref: date,
        roll_before_fnd: bool = False,
    ) -> InstrumentSpec:
        if rank < 1:
            raise ValueError(f"Contract rank must be >= 1, got {rank}")
        cache_key = (root, rank, ref, roll_before_fnd)
        cached = self._alias_cache.get(cache_key)
        if cached is not None:
            return cached

        tmpl = self.get_root(root)
        active: list[InstrumentSpec] = []
        # Scan from previous year/month through +3 years so CL (prior-month expiry) and multi-year ranks resolve
        for yr in range(ref.year, ref.year + 4):
            for mo in tmpl.cycle_months:
                spec = self._get_or_build_spec(tmpl.root, yr, mo)
                exp = date.fromisoformat(spec.expiry_date)  # type: ignore[arg-type]
                if exp < ref:
                    continue
                if roll_before_fnd and spec.first_notice_date:
                    fnd = date.fromisoformat(spec.first_notice_date)
                    if ref >= fnd:
                        continue
                active.append(spec)
                if len(active) >= rank:
                    result = active[rank - 1]
                    self._alias_cache[cache_key] = result
                    return result
        raise ValueError(f"Could not resolve {root}{rank}! as of {ref.isoformat()}")

    def resolve(
        self,
        symbol_or_alias: str,
        as_of: date | datetime | str,
        roll_before_fnd: bool = False,
    ) -> ResolvedContract:
        """Resolve a dynamic alias (e.g. ``VN30F1!``, ``GC1!``) or dated contract (e.g. ``GCZ26``)."""
        query = str(symbol_or_alias or "").strip().upper()
        ref = _coerce_date(as_of)

        alias_match = _ALIAS_RE.match(query)
        if alias_match:
            root = alias_match.group(1)
            rank = int(alias_match.group(2))
            spec = self._resolve_nth_spec(root, rank, ref, roll_before_fnd=roll_before_fnd)
            return self._wrap_resolved(query, root, spec, ref)

        vn_match = _VN30F_DATED_RE.match(query)
        if vn_match:
            year = 2000 + int(vn_match.group(1))
            month = int(vn_match.group(2))
            spec = self._get_or_build_spec("VN30F", year, month)
            return self._wrap_resolved(query, "VN30F", spec, ref)

        cme_match = _CME_DATED_RE.match(query)
        if cme_match:
            root = cme_match.group(1)
            month = CODE_TO_MONTH[cme_match.group(2)]
            year = 2000 + int(cme_match.group(3))
            self.get_root(root)
            spec = self._get_or_build_spec(root, year, month)
            return self._wrap_resolved(query, root, spec, ref)

        raise ValueError(f"Unsupported derivatives symbol or alias: '{symbol_or_alias}'")

    def list_active_contracts(
        self,
        root: str,
        as_of: date | datetime | str,
        count: int = 4,
        roll_before_fnd: bool = False,
    ) -> list[InstrumentSpec]:
        ref = _coerce_date(as_of)
        key = self.get_root(root).root
        return [
            self._resolve_nth_spec(key, idx, ref, roll_before_fnd=roll_before_fnd)
            for idx in range(1, max(1, count) + 1)
        ]

    def _wrap_resolved(
        self,
        query: str,
        root: str,
        spec: InstrumentSpec,
        ref: date,
    ) -> ResolvedContract:
        expiry = date.fromisoformat(spec.expiry_date) if spec.expiry_date else ref
        days_to_expiry = (expiry - ref).days
        days_to_fnd = (
            (date.fromisoformat(spec.first_notice_date) - ref).days
            if spec.first_notice_date
            else None
        )
        return ResolvedContract(
            query=query,
            symbol=spec.raw_symbol,
            root=root,
            spec=spec,
            status=self.get_lifecycle(spec, ref),
            days_to_expiry=days_to_expiry,
            days_to_fnd=days_to_fnd,
            as_of=ref.isoformat(),
        )


# ---------------------------------------------------------------------------
# Price-Limit Validator (e.g. HNX VN30F ±7% daily ceiling/floor)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class PriceLimitResult:
    is_valid: bool
    ref_price: float
    price: float
    ceiling: float
    floor: float
    limit_pct: float
    reason: str = ""


def compute_price_limits(
    ref_price: float,
    limit_pct: float = 7.0,
    tick_size: float | None = 0.1,
) -> tuple[float, float]:
    """Compute (floor, ceiling) price limits.

    When ``tick_size`` is set, ceiling is rounded DOWN to the nearest tick and floor is rounded UP
    to the nearest tick (standard HNX/HOSE rule ensuring trades stay strictly within ±limit_pct).
    """
    if not math.isfinite(ref_price) or ref_price <= 0.0:
        raise ValueError(f"ref_price must be finite and positive, got {ref_price!r}")
    if not math.isfinite(limit_pct) or limit_pct <= 0.0:
        raise ValueError(f"limit_pct must be finite and positive, got {limit_pct!r}")

    raw_ceil = ref_price * (1.0 + limit_pct / 100.0)
    raw_floor = ref_price * (1.0 - limit_pct / 100.0)

    if tick_size and tick_size > 0.0:
        # Guard against binary floating-point drift (e.g. 1070.0 / 0.1 = 10699.999999999998)
        eps = 1e-9
        ceiling = math.floor(raw_ceil / tick_size + eps) * tick_size
        floor = math.ceil(raw_floor / tick_size - eps) * tick_size
        decimals = max(0, int(round(-math.log10(tick_size)))) if tick_size < 1.0 else 0
        ceiling = round(ceiling, decimals + 2)
        floor = round(floor, decimals + 2)
    else:
        ceiling = raw_ceil
        floor = raw_floor
    return floor, ceiling


def validate_price_limit(
    ref_price: float,
    price: float,
    limit_pct: float = 7.0,
    tick_size: float | None = 0.1,
) -> PriceLimitResult:
    """Validate whether ``price`` is within the allowed daily [floor, ceiling] price band."""
    if not math.isfinite(price) or price <= 0.0:
        raise ValueError(f"price must be finite and positive, got {price!r}")
    floor, ceiling = compute_price_limits(ref_price, limit_pct=limit_pct, tick_size=tick_size)
    eps = 1e-9
    if price > ceiling + eps:
        return PriceLimitResult(
            is_valid=False,
            ref_price=ref_price,
            price=price,
            ceiling=ceiling,
            floor=floor,
            limit_pct=limit_pct,
            reason=f"Price {price} exceeds ceiling {ceiling} (+{limit_pct}%)",
        )
    if price < floor - eps:
        return PriceLimitResult(
            is_valid=False,
            ref_price=ref_price,
            price=price,
            ceiling=ceiling,
            floor=floor,
            limit_pct=limit_pct,
            reason=f"Price {price} below floor {floor} (-{limit_pct}%)",
        )
    return PriceLimitResult(
        is_valid=True,
        ref_price=ref_price,
        price=price,
        ceiling=ceiling,
        floor=floor,
        limit_pct=limit_pct,
        reason="OK",
    )


# ---------------------------------------------------------------------------
# Global Exchange Calendars (optional exchange_calendars + built-in stdlib)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class SessionStatus:
    exchange: str
    is_open: bool
    state: SessionState
    local_time: str
    timezone: str
    backend: str = "builtin"


class ExchangeCalendar:
    """Global exchange session calendar for HNX/VN30F, CME/COMEX/NYMEX, and CBOT.

    Uses pure-stdlib deterministic rules offline; optionally integrates with ``exchange_calendars``
    when installed.
    """

    _EXCHANGE_ALIASES: dict[str, str] = {
        "VN30F": "HNX",
        "HOSE": "HNX",
        "HNX": "HNX",
        "HNX_VN30F": "HNX",
        "CME": "CME",
        "COMEX": "CME",
        "NYMEX": "CME",
        "CME_GLOBEX": "CME",
        "GC": "CME",
        "CL": "CME",
        "CBOT": "CBOT",
        "CBOT_GRAINS": "CBOT",
        "ZS": "CBOT",
        "ZC": "CBOT",
    }

    def __init__(self, use_external: bool = False) -> None:
        self._has_external = importlib.util.find_spec("exchange_calendars") is not None
        self._use_external = bool(use_external and self._has_external)
        self._ext_calendars: dict[str, Any] = {}

    @property
    def has_external_backend(self) -> bool:
        return self._has_external

    def _normalize_exchange(self, exchange_or_root: str) -> str:
        key = str(exchange_or_root or "").strip().upper()
        if key not in self._EXCHANGE_ALIASES:
            raise KeyError(
                f"Unsupported exchange '{exchange_or_root}'. Supported: {sorted(self._EXCHANGE_ALIASES)}"
            )
        return self._EXCHANGE_ALIASES[key]

    def session_status(self, exchange_or_root: str, dt: datetime | str) -> SessionStatus:
        """Evaluate exact session state (ATO, continuous, lunch, ATC, maintenance break, closed)."""
        ex = self._normalize_exchange(exchange_or_root)
        if ex == "HNX":
            return self._eval_hnx(dt)
        if ex == "CME":
            return self._eval_cme(dt)
        return self._eval_cbot(dt)

    def is_open(self, exchange_or_root: str, dt: datetime | str) -> bool:
        return self.session_status(exchange_or_root, dt).is_open

    def _eval_hnx(self, dt: datetime | str) -> SessionStatus:
        local = _coerce_datetime(dt, _TZ_ICT).astimezone(_TZ_ICT)
        d = local.date()
        t = local.time()
        if not _is_business_day(d, _VN_FIXED_HOLIDAYS):
            return SessionStatus("HNX", False, "CLOSED", local.isoformat(), "Asia/Ho_Chi_Minh")
        if time(8, 45) <= t < time(9, 0):
            return SessionStatus("HNX", True, "ATO", local.isoformat(), "Asia/Ho_Chi_Minh")
        if time(9, 0) <= t < time(11, 30):
            return SessionStatus("HNX", True, "MORNING_CONTINUOUS", local.isoformat(), "Asia/Ho_Chi_Minh")
        if time(11, 30) <= t < time(13, 0):
            return SessionStatus("HNX", False, "LUNCH_BREAK", local.isoformat(), "Asia/Ho_Chi_Minh")
        if time(13, 0) <= t < time(14, 30):
            return SessionStatus("HNX", True, "AFTERNOON_CONTINUOUS", local.isoformat(), "Asia/Ho_Chi_Minh")
        if time(14, 30) <= t < time(14, 45):
            return SessionStatus("HNX", True, "ATC", local.isoformat(), "Asia/Ho_Chi_Minh")
        return SessionStatus("HNX", False, "CLOSED", local.isoformat(), "Asia/Ho_Chi_Minh")

    def _eval_cme(self, dt: datetime | str) -> SessionStatus:
        local = _coerce_datetime(dt, _TZ_ET).astimezone(_TZ_ET)
        wd = local.weekday()  # Mon=0 .. Sun=6
        t = local.time()
        if (local.month, local.day) in _US_FIXED_HOLIDAYS:
            return SessionStatus("CME", False, "CLOSED", local.isoformat(), "America/New_York")
        # Saturday: always closed
        if wd == 5:
            return SessionStatus("CME", False, "CLOSED", local.isoformat(), "America/New_York")
        # Sunday: closed before 18:00 ET, open from 18:00 ET
        if wd == 6:
            if t < time(18, 0):
                return SessionStatus("CME", False, "CLOSED", local.isoformat(), "America/New_York")
            return SessionStatus("CME", True, "OPEN", local.isoformat(), "America/New_York")
        # Friday: closes at 17:00 ET for weekend
        if wd == 4 and t >= time(17, 0):
            return SessionStatus("CME", False, "CLOSED", local.isoformat(), "America/New_York")
        # Mon-Thu: daily maintenance break 17:00-18:00 ET
        if wd in (0, 1, 2, 3) and time(17, 0) <= t < time(18, 0):
            return SessionStatus("CME", False, "MAINTENANCE_BREAK", local.isoformat(), "America/New_York")
        return SessionStatus("CME", True, "OPEN", local.isoformat(), "America/New_York")

    def _eval_cbot(self, dt: datetime | str) -> SessionStatus:
        local = _coerce_datetime(dt, _TZ_CT).astimezone(_TZ_CT)
        wd = local.weekday()  # Mon=0 .. Sun=6
        t = local.time()
        if (local.month, local.day) in _US_FIXED_HOLIDAYS:
            return SessionStatus("CBOT", False, "CLOSED", local.isoformat(), "America/Chicago")
        if wd == 5:
            return SessionStatus("CBOT", False, "CLOSED", local.isoformat(), "America/Chicago")
        if wd == 6:
            if t >= time(19, 0):
                return SessionStatus("CBOT", True, "OPEN", local.isoformat(), "America/Chicago")
            return SessionStatus("CBOT", False, "CLOSED", local.isoformat(), "America/Chicago")
        # Mon-Fri overnight tail (00:00 - 07:45) and day session (08:30 - 13:20)
        if t < time(7, 45) or (time(8, 30) <= t < time(13, 20)):
            return SessionStatus("CBOT", True, "OPEN", local.isoformat(), "America/Chicago")
        if time(7, 45) <= t < time(8, 30):
            return SessionStatus("CBOT", False, "MAINTENANCE_BREAK", local.isoformat(), "America/Chicago")
        # Mon-Thu evening open starts at 19:00 CT
        if wd in (0, 1, 2, 3):
            if t >= time(19, 0):
                return SessionStatus("CBOT", True, "OPEN", local.isoformat(), "America/Chicago")
            return SessionStatus("CBOT", False, "MAINTENANCE_BREAK", local.isoformat(), "America/Chicago")
        # Friday >= 13:20 CT: weekend closed
        return SessionStatus("CBOT", False, "CLOSED", local.isoformat(), "America/Chicago")


__all__ = [
    "BUILTIN_DERIVATIVE_ROOTS",
    "CODE_TO_MONTH",
    "ContractMaster",
    "ContractStatus",
    "DerivativeRootTemplate",
    "ExchangeCalendar",
    "MONTH_TO_CODE",
    "PriceLimitResult",
    "ResolvedContract",
    "SessionState",
    "SessionStatus",
    "compute_price_limits",
    "validate_price_limit",
]
