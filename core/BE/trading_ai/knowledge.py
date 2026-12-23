"""Adapter to the real, pinned OpenMobius lexical retriever; no paid embeddings."""

import json
import logging
import re
import unicodedata
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote

from BE.vendor.openmobius.scripts._lib.retriever import Retriever


def _lexical_notice(record):
    # Upstream's expected Chinese fallback notice cannot be written to some
    # Windows service consoles. Keep its meaning without changing vendor code.
    if "lexical-only" in record.getMessage():
        record.msg = "OpenMobius uses its local lexical retriever; semantic vectors are not enabled."
        record.args = ()
    return True


logging.getLogger(Retriever.__module__).addFilter(_lexical_notice)

ROOT = Path(__file__).resolve().parents[1] / "vendor" / "openmobius"
REVISION = "6b060a5658c024e5b79d529c1d05bc9bf97f072e"
SCHOOLS = json.loads(
    (ROOT / "knowledge_base/schools.json").read_text(encoding="utf-8")
)["schools"]


def normalized(text):
    return "".join(
        char
        for char in unicodedata.normalize("NFD", text.casefold().replace("đ", "d"))
        if not unicodedata.combining(char)
    )


TERMS = {
    "fvg": "Fair Value Gap",
    "fair value gap": "Fair Value Gap",
    "order block": "Order Block",
    "thanh khoan": "Liquidity Sweep",
    "liquidity": "Liquidity Sweep",
    "cau truc": "Market Structure",
    "choch": "Change of Character",
    "bos": "Break of Structure",
    "quan ly von": "Risk Management",
    "rui ro": "Risk Management",
    "tam ly": "Trading Psychology",
    "fibonacci": "Fibonacci",
    "wyckoff": "Wyckoff",
    "elliott": "Elliott Wave",
    "zone": "Order Block Fair Value Gap",
    "canh buy": "Order Block Fair Value Gap",
    "canh mua": "Order Block Fair Value Gap",
    "da khung": "Multi Timeframe Analysis Market Structure",
    "backtest": "Backtesting Risk Management",
    "phan tich": "Market Structure Fair Value Gap Liquidity",
    "ict": "ICT Market Structure",
    "smc": "SMC Market Structure",
    "support": "Support Resistance",
    "ho tro": "Support Resistance",
    "harmonic": "Harmonic Pattern",
    "candlestick": "Candlestick Pattern",
    "chart pattern": "Chart Pattern",
    "vsa": "Volume Spread Analysis",
    "volume spread": "Volume Spread Analysis",
    "moving average": "Moving Average",
    "moving averages": "Moving Average",
    "rsi": "Relative Strength Index",
    "macd": "MACD",
    "psychology": "Trading Psychology",
    "chien luoc": "Trading Strategy",
    "cung cau": "Supply Demand",
    "khang cu": "Support Resistance",
}


def intent(query, history):
    text = normalized(query)
    if re.fullmatch(
        r"\s*(hi|hello|hey|xin chao|chao|cam on|thanks|thank you)[!.\s]*", text
    ):
        return {"kind": "conversation", "query": "", "schools": []}
    explicit = []
    for school in SCHOOLS:
        aliases = [school["name"], *school.get("aliases", [])]
        if any(
            re.search(r"(?<!\w)" + re.escape(normalized(alias)) + r"(?!\w)", text)
            for alias in aliases
        ):
            explicit.append(school["name"])
    related = [
        message["content"][:350]
        for message in history[-4:]
        if message["role"] == "user"
    ]
    follow_up = len(text.split()) < 15 and not explicit
    search = normalized(" ".join([*(related[-1:] if follow_up else []), query]))
    matched = [
        value
        for term, value in TERMS.items()
        if re.search(r"(?<!\w)" + re.escape(term) + r"(?!\w)", search)
    ]
    expansions = [value for value in matched if normalized(value) not in search]
    trading = bool(
        explicit
        or matched
        or re.search(
            r"chart|trade|price|risk|entry|supply|demand|candle|indicator|chi bao|chien luoc|nen|gia vang|xauusd|btc|nas",
            search,
        )
    )
    if not trading:
        return {"kind": "conversation", "query": "", "schools": []}
    # Current explicit school wins. A follow-up can inherit an attributable school.
    if not explicit and follow_up:
        for school in SCHOOLS:
            if normalized(school["name"]) in search:
                explicit.append(school["name"])
    if not explicit:
        categories = {
            "Indicator Based": (
                "moving average",
                "rsi",
                "macd",
                "chi bao",
                "indicator",
            ),
            "Volume Analysis": ("volume spread", "vsa", "volume"),
            "Risk Management": (
                "tam ly",
                "psychology",
                "quan ly von",
                "backtest",
                "risk",
            ),
            "Price Action": (
                "harmonic",
                "chart pattern",
                "candlestick",
                "fibonacci",
                "support",
                "cung cau",
                "ho tro",
                "khang cu",
            ),
        }
        explicit = [
            name
            for name, terms in categories.items()
            if any(term in search for term in terms)
        ]
        if explicit:
            # Cross-cutting concepts (e.g. Fibonacci/psychology) have upstream
            # General projections as well as method-specific case studies.
            explicit.append("General")
    return {
        "kind": "trading",
        "query": " ".join(
            [
                query[:350],
                *(related[-1:] if follow_up else []),
                *dict.fromkeys(expansions),
            ]
        )[:700],
        "schools": explicit or ["ICT", "SMC"],
    }


@lru_cache(maxsize=128)
def _retrieve(query, schools, limit):
    with Retriever.from_source(ROOT / "knowledge_base", layer="school") as retriever:
        cards = retriever.search(
            query,
            top_k=limit,
            filter_schools=schools,
            strict_scope=True,
            search_mode="lexical",
            max_per_canonical=1,
        )
        return tuple(
            {
                "id": card.card_id,
                "title": card.term,
                "school": card.school,
                "url": f"https://github.com/MobiusQuant/OpenMobius-skill/blob/{REVISION}/knowledge_base/{quote(card.file_path, safe='/')}",
                "document": card.document,
            }
            for card in cards
        )


def retrieve(route, limit):
    if route["kind"] != "trading":
        return []
    return [
        dict(card)
        for card in _retrieve(route["query"][:700], tuple(route["schools"]), limit)
    ]


def inventory():
    return [
        {
            "name": school["name"],
            "knowledge": bool(school.get("knowledge_qna")),
            "nativeAnalyzer": school.get("native_market_analyzer"),
        }
        for school in SCHOOLS
    ]
