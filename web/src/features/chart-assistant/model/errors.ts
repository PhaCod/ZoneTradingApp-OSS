import { ApiError } from '../../../shared/api/http.ts';
import type { MessageKey } from '../../../shared/i18n/types.ts';

const messages: Record<string, MessageKey> = {
  trading_ai_not_configured: 'assistantTradingNotConfigured',
  trading_ai_busy: 'assistantTradingBusy',
  trading_ai_config_invalid: 'assistantTradingConfigError',
  trading_ai_configuration: 'assistantTradingConfigError',
  trading_ai_invalid_response: 'assistantInvalidResponse',
  trading_ai_failed: 'assistantRequestFailed',
  trading_ai_context_limit: 'assistantContextLimit',
  assistant_timeout: 'assistantTimedOut',
  assistant_models_timeout: 'assistantModelsTimedOut',
  provider_models_timeout: 'assistantModelsTimedOut',
  provider_unavailable: 'assistantProviderUnavailable',
  provider_timeout: 'assistantTimedOut',
  provider_context_limit: 'assistantProviderContextLimit',
  provider_quota_exceeded: 'assistantQuotaExceeded',
  provider_rate_limit: 'assistantRateLimited',
  provider_key_rejected: 'assistantKeyRejected',
  provider_access_denied: 'assistantAccessDenied',
  provider_model_unavailable: 'assistantModelUnavailable',
  provider_request_rejected: 'assistantProviderRejected',
};

export function assistantError(cause: unknown, t: (key: MessageKey) => string) {
  if (cause instanceof ApiError && cause.code && messages[cause.code]) {
    const message = t(messages[cause.code]!);

    return cause.code === 'provider_rate_limit' && cause.retryAfterSeconds
      ? `${message} ${t('assistantRetryAfter')} ${cause.retryAfterSeconds}s.`
      : message;
  }

  return cause instanceof Error ? cause.message : t('assistantRequestFailed');
}
