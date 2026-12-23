"""Canonical broker errors with stable machine codes and HTTP mapping."""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException


class CanonicalBrokerError(Exception):
    """A broker or execution failure with a stable machine code and HTTP status."""

    status_code: int = 500
    code: str = "BROKER_ERROR"

    def __init__(
        self,
        message: str,
        *,
        code: str | None = None,
        status_code: int | None = None,
        retry_after: float | None = None,
        extra: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        if code is not None:
            self.code = code
        if status_code is not None:
            self.status_code = status_code
        self.retry_after = retry_after
        self.extra = dict(extra) if extra else {}

    def detail(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "code": self.code,
            "message": str(self),
        }
        if self.retry_after is not None:
            payload["retryAfter"] = self.retry_after
        if self.extra:
            payload.update(self.extra)
        return payload

    def to_http_exception(self) -> HTTPException:
        headers: dict[str, str] | None = None
        if self.retry_after is not None:
            headers = {"Retry-After": str(max(1, int(round(self.retry_after))))}
        return HTTPException(
            status_code=self.status_code,
            detail=self.detail(),
            headers=headers,
        )


class InsufficientMarginError(CanonicalBrokerError):
    status_code = 400
    code = "INSUFFICIENT_MARGIN"


class InvalidQuantityError(CanonicalBrokerError):
    status_code = 422
    code = "INVALID_LOT_STEP"


class StopsTooCloseError(CanonicalBrokerError):
    status_code = 422
    code = "STOPS_TOO_CLOSE"


class MarketClosedError(CanonicalBrokerError):
    status_code = 409
    code = "MARKET_CLOSED"


class RateLimitedError(CanonicalBrokerError):
    status_code = 429
    code = "RATE_LIMITED"


class AuthExpiredError(CanonicalBrokerError):
    status_code = 401
    code = "AUTH_EXPIRED"


class OrderNotFoundError(CanonicalBrokerError):
    status_code = 404
    code = "ORDER_NOT_FOUND"


class OrderUnknownError(CanonicalBrokerError):
    status_code = 502
    code = "ORDER_UNKNOWN"


class CapabilityUnsupportedError(CanonicalBrokerError):
    status_code = 400
    code = "CAPABILITY_UNSUPPORTED"


class BrokerUnavailableError(CanonicalBrokerError):
    status_code = 503
    code = "BROKER_UNAVAILABLE"


class TradeModeMismatchError(CanonicalBrokerError):
    status_code = 409
    code = "TRADE_MODE_MISMATCH"


_MT5_RETCODE_MAP: dict[int, type[CanonicalBrokerError]] = {
    10019: InsufficientMarginError,  # TRADE_RETCODE_NO_MONEY
    10014: InvalidQuantityError,  # TRADE_RETCODE_INVALID_VOLUME
    10016: StopsTooCloseError,  # TRADE_RETCODE_INVALID_STOPS
    10018: MarketClosedError,  # TRADE_RETCODE_MARKET_CLOSED
    10024: RateLimitedError,  # TRADE_RETCODE_TOO_MANY_REQUESTS
    10026: AuthExpiredError,  # TRADE_RETCODE_SERVER_DISABLES_AT
    10027: AuthExpiredError,  # TRADE_RETCODE_CLIENT_DISABLES_AT
    10017: AuthExpiredError,  # TRADE_RETCODE_TRADE_DISABLED
    10031: BrokerUnavailableError,  # TRADE_RETCODE_CONNECTION
    10036: OrderNotFoundError,  # TRADE_RETCODE_POSITION_CLOSED
    10004: BrokerUnavailableError,  # TRADE_RETCODE_REQUOTE
    10021: BrokerUnavailableError,  # TRADE_RETCODE_PRICE_OFF
}


def normalize_mt5_retcode(
    retcode: int | None, message: str = ""
) -> CanonicalBrokerError:
    """Translate an MT5 trade retcode into a canonical SDK error."""

    if retcode is None:
        return OrderUnknownError(
            message or "MT5 order result unknown; reconcile before retrying."
        )
    text = message.strip() if message else f"MT5 rejected order (retcode {retcode})."
    error_cls = _MT5_RETCODE_MAP.get(int(retcode))
    if error_cls is not None:
        if error_cls is RateLimitedError:
            return RateLimitedError(
                text, retry_after=1.0, extra={"retcode": int(retcode)}
            )
        return error_cls(text, extra={"retcode": int(retcode)})
    if int(retcode) in (10013, 10015):  # INVALID / INVALID_PRICE
        return CanonicalBrokerError(
            text,
            code="INVALID_ORDER",
            status_code=422,
            extra={"retcode": int(retcode)},
        )
    return CanonicalBrokerError(
        text,
        code="BROKER_REJECTED",
        status_code=400,
        extra={"retcode": int(retcode)},
    )
