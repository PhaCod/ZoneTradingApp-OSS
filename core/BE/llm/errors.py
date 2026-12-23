"""Typed LLM errors with FastAPI HTTPException conversions.

Rule: Never fabricate fake fallback data when unconfigured, on provider failure,
or on schema validation failure.
"""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException


class LLMNotConfiguredError(Exception):
    """Raised when no valid LLM provider configuration is available."""

    def __init__(
        self,
        message: str = "No LLM provider is configured. Add an API key or Ollama endpoint in settings or environment variables.",
    ) -> None:
        super().__init__(message)
        self.message = message

    def to_http_exception(self) -> HTTPException:
        return HTTPException(
            status_code=400,
            detail={
                "code": "LLM_NOT_CONFIGURED",
                "message": self.message,
            },
        )


class LLMProviderError(Exception):
    """Raised when an upstream LLM provider call fails or returns invalid data."""

    def __init__(
        self,
        message: str,
        *,
        provider: str = "",
        status_code: int | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.provider = provider
        self.status_code = status_code

    def to_http_exception(self) -> HTTPException:
        return HTTPException(
            status_code=502,
            detail={
                "code": "LLM_PROVIDER_ERROR",
                "message": self.message,
                "provider": self.provider,
            },
        )


class LLMSchemaValidationError(Exception):
    """Raised when structured output fails schema validation after all retries."""

    def __init__(
        self,
        message: str,
        *,
        errors: list[dict[str, Any]] | list[str] | None = None,
        raw_output: str = "",
        attempts: int = 0,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.errors: list[Any] = list(errors) if errors is not None else []
        self.raw_output = raw_output
        self.attempts = attempts

    def to_http_exception(self) -> HTTPException:
        return HTTPException(
            status_code=422,
            detail={
                "code": "LLM_SCHEMA_VALIDATION_FAILED",
                "message": self.message,
                "errors": self.errors,
            },
        )
