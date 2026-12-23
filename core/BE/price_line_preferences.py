"""Validated account-wide styles, independent of pane/symbol visibility flags."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

COLOR = r"^(#[0-9a-fA-F]{6})?$"


class PriceLineStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    colorBidLine: str = Field(default="", pattern=COLOR)
    colorAskLine: str = Field(default="", pattern=COLOR)
    bidLineWidth: str = "1"
    askLineWidth: str = "1"
    bidLineStyle: Literal["solid", "dashed", "dotted"] = "dashed"
    askLineStyle: Literal["solid", "dashed", "dotted"] = "dashed"
    bidLabelVisible: bool = True
    askLabelVisible: bool = True
    bidLabelTitle: str = Field(default="Bid", max_length=40)
    askLabelTitle: str = Field(default="Ask", max_length=40)
    colorBidLabelBg: str = Field(default="", pattern=COLOR)
    colorAskLabelBg: str = Field(default="", pattern=COLOR)
    colorBidLabelText: str = Field(default="#ffffff", pattern=COLOR)
    colorAskLabelText: str = Field(default="#ffffff", pattern=COLOR)
    colorCurrentPriceBg: str = Field(default="", pattern=COLOR)
    colorCurrentPriceText: str = Field(default="", pattern=COLOR)
    colorCurrentPriceLine: str = Field(default="", pattern=COLOR)
    colorCurrentPriceCountdown: str = Field(default="", pattern=COLOR)
    currentPriceLineWidth: str = "1"
    currentPriceLineStyle: Literal["solid", "dashed", "dotted"] = "dotted"
    currentPriceLabelFontSize: str = "11"
    currentPriceCountdownFontSize: str = ""
    currentPriceCountdownPaddingTop: str = "1.5"
    currentPriceLabelWidth: str = "92"
    currentPriceLabelMarginRight: str = "4"
    currentPriceLabelGap: str = "4"
    currentPriceLabelPaddingLeft: str = "6"
    currentPriceLabelPaddingRight: str = "6"
    currentPriceLabelPaddingY: str = "3"
    currentPriceCountdownPosition: Literal["left", "right", "top", "bottom"] = "left"

    @field_validator(
        "bidLineWidth",
        "askLineWidth",
        "currentPriceLineWidth",
        "currentPriceLabelFontSize",
        "currentPriceCountdownFontSize",
        "currentPriceCountdownPaddingTop",
        "currentPriceLabelWidth",
        "currentPriceLabelMarginRight",
        "currentPriceLabelGap",
        "currentPriceLabelPaddingLeft",
        "currentPriceLabelPaddingRight",
        "currentPriceLabelPaddingY",
    )
    @classmethod
    def valid_dimension(cls, value, info):
        import math

        if value == "":
            return value
        ranges = {
            "bidLineWidth": (1, 4),
            "askLineWidth": (1, 4),
            "currentPriceLineWidth": (1, 4),
            "currentPriceLabelFontSize": (8, 24),
            "currentPriceCountdownFontSize": (8, 24),
            "currentPriceCountdownPaddingTop": (0, 12),
            "currentPriceLabelWidth": (64, 240),
            "currentPriceLabelMarginRight": (0, 40),
            "currentPriceLabelGap": (0, 24),
            "currentPriceLabelPaddingLeft": (0, 24),
            "currentPriceLabelPaddingRight": (0, 24),
            "currentPriceLabelPaddingY": (0, 12),
        }
        number = float(value)
        low, high = ranges[info.field_name]
        if not math.isfinite(number) or not low <= number <= high:
            raise ValueError(f"{info.field_name} must be between {low} and {high}")
        return value
