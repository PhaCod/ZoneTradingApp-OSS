"""Unified LLM resolver, provider adapters, typed errors, and structured output retries."""

from BE.llm.configured_llm import (
    ResolvedLLM,
    SUPPORTED_PROVIDERS,
    delete_user_llm_config,
    get_user_llm_config_public,
    lookup_context_window,
    mask_api_key,
    resolve_llm,
    save_user_llm_config,
)
from BE.llm.errors import (
    LLMNotConfiguredError,
    LLMProviderError,
    LLMSchemaValidationError,
)
from BE.llm.providers import (
    AnthropicClient,
    GeminiClient,
    HttpTransport,
    LLMClient,
    LLMResponse,
    LLMStreamEvent,
    LLMUsage,
    OpenAICompatibleClient,
    ToolCall,
)
from BE.llm.structured import (
    generate_structured_with_schema_retries,
    strip_markdown_fences,
)

__all__ = [
    "AnthropicClient",
    "GeminiClient",
    "HttpTransport",
    "LLMClient",
    "LLMNotConfiguredError",
    "LLMProviderError",
    "LLMResponse",
    "LLMSchemaValidationError",
    "LLMStreamEvent",
    "LLMUsage",
    "OpenAICompatibleClient",
    "ResolvedLLM",
    "SUPPORTED_PROVIDERS",
    "ToolCall",
    "delete_user_llm_config",
    "generate_structured_with_schema_retries",
    "get_user_llm_config_public",
    "lookup_context_window",
    "mask_api_key",
    "resolve_llm",
    "save_user_llm_config",
    "strip_markdown_fences",
]
