import os
import re
from dataclasses import dataclass, field
from fastapi import HTTPException


def integer(name, default, minimum, maximum):
    try:
        return max(minimum, min(maximum, int(os.getenv(name, str(default)))))
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    key: str = field(repr=False)
    model: str
    base_url: str
    output_tokens: int
    context_budget: int
    retrieval_limit: int
    retrieval_bytes: int
    retries: int
    concurrency: int
    model_override: bool = False
    analysis_temperature: float = 0.2
    reasoning_effort: str = "medium"


def settings():
    # Existing Core configuration is environment-based. No key is required at import/startup.
    base = os.getenv("GROQ_BASE_URL", "https://api.groq.com/openai/v1").rstrip("/")
    if base != "https://api.groq.com/openai/v1":
        raise HTTPException(
            503,
            {
                "code": "trading_ai_configuration",
                "message": "Invalid server Groq endpoint configuration",
            },
        )
    # An explicit GROQ_MODEL is an operator override. Unset selects the strongest model
    # from the live provider list at request time (BE/trading_ai/models.py).
    configured = os.getenv("GROQ_MODEL", "").strip()
    model = configured or "openai/gpt-oss-120b"
    if not re.fullmatch(r"[A-Za-z0-9._/-]{1,160}", model):
        raise HTTPException(
            503,
            {
                "code": "trading_ai_configuration",
                "message": "Invalid server model configuration",
            },
        )
    return Settings(
        os.getenv("GROQ_API_KEY", "").strip(),
        model,
        base,
        integer("GROQ_MAX_OUTPUT_TOKENS", 4096, 256, 8192),
        integer("GROQ_CONTEXT_TOKEN_BUDGET", 64000, 6000, 96000),
        integer("OPENMOBIUS_TOP_K", 3, 1, 6),
        integer("OPENMOBIUS_CONTEXT_BYTES", 3000, 800, 9000),
        integer("GROQ_MAX_RETRIES", 1, 0, 2),
        integer("GROQ_MAX_CONCURRENT_REQUESTS", 2, 1, 8),
        bool(configured),
        integer("GROQ_ANALYSIS_TEMPERATURE_PERCENT", 20, 0, 100) / 100,
        effort(),
    )


def effort():
    value = os.getenv("GROQ_REASONING_EFFORT", "medium").strip().lower()
    return value if value in {"low", "medium", "high"} else "medium"
