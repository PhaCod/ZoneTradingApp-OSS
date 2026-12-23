"""Versioned documents: a workspace owns one layout; layouts own chart instances."""

from __future__ import annotations

import json
from typing import Any, Literal
from uuid import NAMESPACE_URL, uuid5

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from BE.user_sync import _valid_payload

LAYOUT_COUNTS = {
    "1": 1,
    "2-columns": 2,
    "2-rows": 2,
    "3-columns": 3,
    "3-rows": 3,
    "3-left": 3,
    "3-right": 3,
    "3-top": 3,
    "3-bottom": 3,
    "4": 4,
}
TIMEFRAMES = {
    "1s",
    "5s",
    "15s",
    "30s",
    "1m",
    "2m",
    "3m",
    "4m",
    "6m",
    "10m",
    "12m",
    "20m",
    "2h",
    "3h",
    "6h",
    "8h",
    "12h",
    "5m",
    "15m",
    "30m",
    "1h",
    "4h",
    "1d",
    "1w",
}
ALIASES = {
    "SMA 20": "builtin.sma",
    "EMA 50": "builtin.ema",
    "VWAP": "builtin.vwap",
    "Bollinger Bands": "builtin.bollinger",
    "RSI 14": "builtin.rsi",
    "MACD": "builtin.macd",
    "ATR 14": "builtin.atr",
    "Stochastic": "builtin.stochastic",
}


class IndicatorInstance(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str = Field(min_length=1, max_length=100)
    definitionId: str = Field(min_length=1, max_length=200)
    version: int = Field(default=1, ge=1)
    enabled: bool = True
    inputs: dict[str, Any] = Field(default_factory=dict)
    style: dict[str, Any] = Field(default_factory=dict)
    extensions: dict[str, Any] = Field(default_factory=dict)


class ChartSettings(BaseModel):
    model_config = ConfigDict(extra="allow")
    showBidLine: bool = True
    showAskLine: bool = False
    extensions: dict[str, Any] = Field(default_factory=dict)


class ChartDocument(BaseModel):
    model_config = ConfigDict(extra="allow", allow_inf_nan=False)
    id: str = Field(min_length=1, max_length=100)
    symbol: str = Field(min_length=1, max_length=120)
    timeframe: str
    chartType: Literal[
        "candles", "heikin-ashi", "line", "area", "bars", "footprint", "bubble"
    ] = "candles"
    showGrid: bool = False
    settings: ChartSettings = Field(default_factory=ChartSettings)
    indicators: list[IndicatorInstance] = Field(default_factory=list, max_length=100)
    drawings: list[dict[str, Any]] = Field(default_factory=list, max_length=20_000)
    drawingSets: dict[str, list[dict[str, Any]]] = Field(default_factory=dict)
    viewport: dict[str, float] | None = None
    extensions: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="before")
    @classmethod
    def legacy_indicators(cls, value):
        if not isinstance(value, dict):
            return value
        result = dict(value)
        indicators = result.get("indicators", [])
        if isinstance(indicators, list):
            result["indicators"] = [
                (
                    {
                        "id": str(
                            uuid5(NAMESPACE_URL, f"{value.get('id')}:{index}:{item}")
                        ),
                        "definitionId": ALIASES.get(item, item),
                        "version": 1,
                        "enabled": True,
                        "inputs": {
                            "period": (
                                50
                                if item == "EMA 50"
                                else 20 if item in {"SMA 20", "Bollinger Bands"} else 14
                            )
                        },
                        "style": {},
                    }
                    if isinstance(item, str)
                    else item
                )
                for index, item in enumerate(indicators)
            ]
        return result

    @model_validator(mode="after")
    def valid_timeframe(self):
        if self.timeframe not in TIMEFRAMES:
            raise ValueError("Unsupported timeframe")
        if self.viewport is not None and (
            set(self.viewport) != {"from", "to"}
            or self.viewport["from"] >= self.viewport["to"]
        ):
            raise ValueError("Invalid chart viewport")
        return self


class LayoutDocument(BaseModel):
    model_config = ConfigDict(extra="allow")
    version: Literal[1] = 1
    id: str = Field(min_length=1, max_length=100)
    name: str = Field(default="Unnamed Layout", min_length=1, max_length=100)
    arrangement: str = "1"
    activePaneId: str
    panes: list[ChartDocument] = Field(min_length=1, max_length=4)
    extensions: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def valid_layout(self):
        count = LAYOUT_COUNTS.get(self.arrangement)
        ids = [pane.id for pane in self.panes]
        if (
            count is None
            or len(ids) != len(set(ids))
            or len(ids) < count
            or self.activePaneId not in ids[:count]
        ):
            raise ValueError("Invalid chart layout or active chart")
        return self


class WorkspaceDocument(BaseModel):
    model_config = ConfigDict(extra="allow")
    version: Literal[2] = 2
    name: str = Field(min_length=1, max_length=100)
    layout: LayoutDocument

    @model_validator(mode="before")
    @classmethod
    def legacy_workspace(cls, value):
        if (
            isinstance(value, dict)
            and value.get("version") == 1
            and isinstance(value.get("layout"), str)
        ):
            name = value.get("name", "Unnamed Workspace")
            return {
                "version": 2,
                "name": name,
                "layout": {
                    "version": 1,
                    "id": str(
                        uuid5(
                            NAMESPACE_URL, f"layout:{name}:{value.get('activePaneId')}"
                        )
                    ),
                    "name": name,
                    "arrangement": value["layout"],
                    "activePaneId": value.get("activePaneId"),
                    "panes": value.get("panes", []),
                },
            }
        return value

    @model_validator(mode="after")
    def bounded_document(self):
        self.name = self.name.strip()
        if not self.name:
            raise ValueError("Workspace name cannot be blank")
        json.dumps(self.model_dump(), allow_nan=False)
        _valid_payload(self.model_dump())
        return self


class DocumentWrite(BaseModel):
    @model_validator(mode="before")
    @classmethod
    def safe_json(cls, value):
        try:
            encoded = json.dumps(value, allow_nan=False)
        except (TypeError, ValueError):
            raise HTTPException(400, "Document must contain finite JSON values")
        if len(encoded.encode("utf-8")) > 5_000_000:
            raise HTTPException(413, "Document exceeds 5 MB")
        return value


class WorkspaceWrite(DocumentWrite):
    revision: int = Field(ge=0)
    document: WorkspaceDocument


class TemplateDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")
    format: Literal["zonetrading.layout-template"] = "zonetrading.layout-template"
    version: Literal[1] = 1
    name: str = Field(min_length=1, max_length=100)
    layout: LayoutDocument

    @model_validator(mode="after")
    def bounded_document(self):
        json.dumps(self.model_dump(), allow_nan=False)
        _valid_payload(self.model_dump())
        return self


class TemplateWrite(DocumentWrite):
    revision: int = Field(ge=0)
    document: TemplateDocument
