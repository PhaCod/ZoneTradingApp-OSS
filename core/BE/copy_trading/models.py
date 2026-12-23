"""Validated models for account routes and direct orders."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator


class MappingRules(BaseModel):
    pairs: dict[str, str] = Field(default_factory=dict)
    prefix: str = ""
    suffix: str = ""


class DirectOrderTarget(BaseModel):
    instanceId: str = Field(pattern=r"^[a-z0-9]{1,16}$")
    tradeSymbol: str | None = Field(default=None, min_length=1, max_length=64)


class DirectOrderInput(BaseModel):
    requestId: str = Field(min_length=8, max_length=60, pattern=r"^[A-Za-z0-9._-]+$")
    symbol: str = Field(min_length=1, max_length=80)
    side: Literal["BUY", "SELL"]
    kind: Literal["MARKET", "LIMIT", "STOP"] = "MARKET"
    quantity: float = Field(gt=0, le=10000, allow_inf_nan=False)
    price: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    stopLoss: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    takeProfit: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    targets: list[DirectOrderTarget] = Field(min_length=1, max_length=16)
    timeoutSeconds: float = Field(default=20, ge=1, le=60)
    expectedMode: Literal["paper", "live"] | None = None

    @field_validator("targets")
    @classmethod
    def _unique_targets(
        cls, values: list[DirectOrderTarget]
    ) -> list[DirectOrderTarget]:
        ids = [item.instanceId for item in values]
        if len(set(ids)) != len(ids):
            raise ValueError("duplicate trading account")
        return values


class MappingInput(BaseModel):
    pairs: dict[str, str] = Field(default_factory=dict)
    prefix: str = ""
    suffix: str = ""


class SuggestInput(BaseModel):
    symbols: list[str] = Field(min_length=1, max_length=200)


class ConfirmInput(BaseModel):
    dataSymbol: str = Field(min_length=1, max_length=64)
    tradeSymbol: str = Field(min_length=1, max_length=64)
