import {
  Check,
  Cpu,
  ExternalLink,
  KeyRound,
  LogOut,
  Save,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

import {
  Button,
  Chip,
  Input,
  NumberField,
  Select,
  type SelectOption,
} from '../../shared/ui/index.ts';
import {
  getLlmConfig,
  saveLlmConfig,
  type LlmConfig,
  type LlmProvider,
} from './chatApi.ts';
import {
  DEFAULT_LLM_KEY_PORTALS,
  disconnectOAuthProvider,
  fetchOAuthStatus,
  openExternalPortal,
  redirectToExternalUrl,
  startOpenRouterOAuth,
  type OAuthStatusResponse,
} from './oauthApi.ts';

interface ProviderMeta {
  label: string;
  modelPlaceholder: string;
  baseUrlPlaceholder: string;
  requiresKey: boolean;
  defaultContextWindow: number;
}

const PROVIDER_META: Record<LlmProvider, ProviderMeta> = {
  openai: {
    label: 'OpenAI',
    modelPlaceholder: 'gpt-4o-mini',
    baseUrlPlaceholder: 'https://api.openai.com/v1 (optional)',
    requiresKey: true,
    defaultContextWindow: 128_000,
  },
  gemini: {
    label: 'Google Gemini',
    modelPlaceholder: 'gemini-2.5-flash',
    baseUrlPlaceholder: 'https://generativelanguage.googleapis.com/v1beta (optional)',
    requiresKey: true,
    defaultContextWindow: 1_000_000,
  },
  anthropic: {
    label: 'Anthropic Claude',
    modelPlaceholder: 'claude-3-5-sonnet-latest',
    baseUrlPlaceholder: 'https://api.anthropic.com (optional)',
    requiresKey: true,
    defaultContextWindow: 200_000,
  },
  groq: {
    label: 'Groq',
    modelPlaceholder: 'llama-3.3-70b-versatile',
    baseUrlPlaceholder: 'https://api.groq.com/openai/v1 (optional)',
    requiresKey: true,
    defaultContextWindow: 64_000,
  },
  openrouter: {
    label: 'OpenRouter',
    modelPlaceholder: 'openai/gpt-4o-mini',
    baseUrlPlaceholder: 'https://openrouter.ai/api/v1 (optional)',
    requiresKey: true,
    defaultContextWindow: 128_000,
  },
  ollama: {
    label: 'Ollama (Local)',
    modelPlaceholder: 'llama3.1',
    baseUrlPlaceholder: 'http://127.0.0.1:11434/v1',
    requiresKey: false,
    defaultContextWindow: 32_000,
  },
};

const PROVIDER_ORDER: LlmProvider[] = [
  'openai',
  'gemini',
  'anthropic',
  'groq',
  'openrouter',
  'ollama',
];

const PROVIDER_OPTIONS: SelectOption[] = PROVIDER_ORDER.map((id) => ({
  value: id,
  label: PROVIDER_META[id].label,
}));

function normalizeProvider(value: string | null | undefined): LlmProvider {
  if (value && value in PROVIDER_META) {
    return value as LlmProvider;
  }

  return 'openai';
}

export interface LlmSettingsPanelProps {
  compact?: boolean;
  initialConfig?: LlmConfig | null;
  onSaved?: (config: LlmConfig) => void;
  onRedirect?: (url: string) => void;
  onOpenPortal?: (url: string) => void;
}

export function LlmSettingsPanel({
  compact = false,
  initialConfig,
  onSaved,
  onRedirect = redirectToExternalUrl,
  onOpenPortal = openExternalPortal,
}: LlmSettingsPanelProps) {
  const [config, setConfig] = useState<LlmConfig | null>(initialConfig ?? null);
  const [provider, setProvider] = useState<LlmProvider>(() =>
    normalizeProvider(initialConfig?.provider),
  );
  const [model, setModel] = useState(initialConfig?.model ?? '');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(initialConfig?.baseUrl ?? '');
  const [contextWindow, setContextWindow] = useState<number>(
    initialConfig?.contextWindow ??
      PROVIDER_META[normalizeProvider(initialConfig?.provider)].defaultContextWindow,
  );
  const [loading, setLoading] = useState(initialConfig === undefined);
  const [saving, setSaving] = useState(false);
  const [oauthStarting, setOauthStarting] = useState(false);
  const [oauthDisconnecting, setOauthDisconnecting] = useState(false);
  const [oauthStatus, setOauthStatus] = useState<OAuthStatusResponse | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void fetchOAuthStatus('openrouter')
      .then((status) => {
        if (active) {
          setOauthStatus(status);
        }
      })
      .catch(() => {
        // OAuth status endpoint is optional in older/mocked environments.
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (initialConfig !== undefined) {
      return;
    }

    let active = true;
    void getLlmConfig()
      .then((data) => {
        if (!active) {
          return;
        }
        const nextProvider = normalizeProvider(data.provider);
        setConfig(data);
        setProvider(nextProvider);
        setModel(data.model ?? '');
        setBaseUrl(data.baseUrl ?? '');
        setContextWindow(
          data.contextWindow ?? PROVIDER_META[nextProvider].defaultContextWindow,
        );
        setError(null);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            err instanceof Error ? err.message : 'Failed to load LLM configuration.',
          );
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [initialConfig]);

  const meta = PROVIDER_META[provider];
  const keyPortalUrl =
    provider === 'ollama' ? null : DEFAULT_LLM_KEY_PORTALS[provider];

  const handleOpenRouterSignIn = async () => {
    setOauthStarting(true);
    setSaved(false);
    setError(null);
    try {
      const callbackUrl = `${window.location.origin}/oauth/callback`;
      const returnTo = window.location.pathname || '/agent-console';
      const result = await startOpenRouterOAuth({ callbackUrl, returnTo });
      onRedirect(result.authorizeUrl);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to start OpenRouter OAuth sign-in.',
      );
    } finally {
      setOauthStarting(false);
    }
  };

  const handleOpenRouterDisconnect = async () => {
    setOauthDisconnecting(true);
    setSaved(false);
    setError(null);
    try {
      await disconnectOAuthProvider('openrouter');
      setOauthStatus((prev) => ({
        provider: prev?.provider ?? 'openrouter',
        connected: false,
        configured: prev?.configured ?? true,
        apiKeyPreview: '',
        storage: 'none',
        updatedAt: null,
      }));
      setConfig((prev) =>
        prev && prev.provider === 'openrouter'
          ? {
              ...prev,
              hasApiKey: false,
              apiKeyPreview: '',
              configured: false,
            }
          : prev,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to disconnect OpenRouter OAuth.',
      );
    } finally {
      setOauthDisconnecting(false);
    }
  };

  const handleProviderChange = (nextValue: string) => {
    const next = normalizeProvider(nextValue);
    setSaved(false);
    setError(null);
    setProvider(next);
    setContextWindow(PROVIDER_META[next].defaultContextWindow);
    if (next === 'ollama' && !baseUrl.trim()) {
      setBaseUrl('http://127.0.0.1:11434/v1');
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setSaved(false);
    setError(null);

    try {
      const trimmedKey = apiKey.trim();
      const updated = await saveLlmConfig({
        provider,
        model: model.trim() || meta.modelPlaceholder,
        apiKey: trimmedKey ? trimmedKey : undefined,
        baseUrl: baseUrl.trim() || null,
        contextWindow:
          Number.isFinite(contextWindow) && contextWindow >= 1024
            ? Math.round(contextWindow)
            : null,
      });
      setConfig(updated);
      setModel(updated.model ?? '');
      setBaseUrl(updated.baseUrl ?? '');
      setContextWindow(
        updated.contextWindow ?? PROVIDER_META[normalizeProvider(updated.provider)].defaultContextWindow,
      );
      setApiKey('');
      setSaved(true);
      onSaved?.(updated);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to save LLM configuration.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-label="LLM Provider Settings"
      data-testid="llm-settings-panel"
      className={
        compact
          ? 'rounded-lg border border-[var(--border)] bg-[var(--background)] p-3'
          : 'rounded-xl border border-[var(--border)] bg-[var(--surface,var(--background))] p-4'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Cpu
            size={compact ? 14 : 16}
            className="text-[var(--accent)]"
            aria-hidden="true"
          />
          <div>
            <h2
              className={
                compact
                  ? 'text-xs font-semibold text-[var(--foreground)]'
                  : 'text-sm font-semibold text-[var(--foreground)]'
              }
            >
              LLM Provider Configuration
            </h2>
            {!compact && (
              <p className="text-xs text-[var(--muted)]">
                Stored server-side per account. API keys are never persisted in browser
                storage.
              </p>
            )}
          </div>
        </div>

        {config?.hasApiKey && (
          <span
            data-testid="llm-api-key-preview"
            className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-400"
          >
            <KeyRound
              size={11}
              aria-hidden="true"
            />
            <span>Key saved: {config.apiKeyPreview || 'configured'}</span>
          </span>
        )}
      </div>

      <div
        data-testid="openrouter-oauth-banner"
        className={
          compact
            ? 'mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent)]/10 p-2.5'
            : 'mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent)]/10 p-3.5'
        }
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--foreground)]">
              <Sparkles
                size={14}
                className="shrink-0 text-[var(--accent)]"
                aria-hidden="true"
              />
              <span>Instant AI Setup — Đăng nhập nhanh với OpenRouter (OAuth)</span>
            </p>
            {oauthStatus?.connected && (
              <span
                data-testid="openrouter-connected-status"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400"
              >
                <ShieldCheck
                  size={12}
                  aria-hidden="true"
                />
                <span>
                  Connected
                  {oauthStatus.apiKeyPreview ? ` (${oauthStatus.apiKeyPreview})` : ''}
                </span>
              </span>
            )}
            {oauthStatus?.connected && oauthStatus.storage !== 'none' && (
              <span data-testid="openrouter-storage-badge">
                <Chip color="success">{oauthStatus.storage}</Chip>
              </span>
            )}
          </div>
          {!compact && (
            <p className="text-xs text-[var(--muted)]">
              Authorize once with OpenRouter PKCE to unlock Claude, GPT, and Gemini models
              securely stored on the server.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={oauthStatus?.connected ? 'secondary' : 'primary'}
            size={compact ? 'sm' : 'md'}
            isDisabled={oauthStarting || oauthDisconnecting}
            onPress={() => {
              void handleOpenRouterSignIn();
            }}
          >
            <Sparkles size={13} />
            <span>
              {oauthStarting
                ? 'Redirecting to OpenRouter…'
                : oauthStatus?.connected
                  ? 'Reconnect OpenRouter'
                  : 'Sign in with OpenRouter (1-Click: Claude / GPT / Gemini)'}
            </span>
          </Button>
          {oauthStatus?.connected && (
            <Button
              type="button"
              variant="outline"
              size={compact ? 'sm' : 'md'}
              data-testid="openrouter-disconnect-button"
              isDisabled={oauthDisconnecting || oauthStarting}
              onPress={() => {
                void handleOpenRouterDisconnect();
              }}
            >
              <LogOut size={13} />
              <span>{oauthDisconnecting ? 'Disconnecting…' : 'Disconnect'}</span>
            </Button>
          )}
        </div>
      </div>

      {loading ? (
        <p className="mt-3 text-xs text-[var(--muted)]">Loading LLM configuration…</p>
      ) : (
        <form
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
          className={compact ? 'mt-3 space-y-2.5' : 'mt-4 space-y-4'}
        >
          <div className={compact ? 'space-y-2.5' : 'grid gap-3 sm:grid-cols-2'}>
            <Select
              label="Provider"
              value={provider}
              options={PROVIDER_OPTIONS}
              onChange={handleProviderChange}
            />

            <Input
              label="Model"
              value={model}
              onChange={(value) => {
                setSaved(false);
                setModel(value);
              }}
              placeholder={meta.modelPlaceholder}
              inputProps={{ id: compact ? 'llm-model-compact' : 'llm-model' }}
            />
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <Input
                label={
                  meta.requiresKey
                    ? config?.hasApiKey
                      ? 'API Key (leave blank to keep existing key)'
                      : 'API Key'
                    : 'API Key (optional for Ollama)'
                }
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(value) => {
                  setSaved(false);
                  setApiKey(value);
                }}
                placeholder={
                  config?.hasApiKey
                    ? `Current: ${config.apiKeyPreview || 'saved'} — enter new key to replace`
                    : meta.requiresKey
                      ? 'Enter provider API key'
                      : 'Not required for local Ollama'
                }
                inputProps={{ id: compact ? 'llm-api-key-compact' : 'llm-api-key' }}
              />
            </div>

            {keyPortalUrl && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="get-api-key-button"
                data-portal-url={keyPortalUrl}
                onPress={() => onOpenPortal(keyPortalUrl)}
              >
                <span>Get API Key ↗</span>
                <ExternalLink
                  size={12}
                  aria-hidden="true"
                />
              </Button>
            )}
          </div>

          <div className={compact ? 'space-y-2.5' : 'grid gap-3 sm:grid-cols-2'}>
            <Input
              label={
                provider === 'ollama'
                  ? 'Ollama Base URL'
                  : 'Custom Base URL (optional)'
              }
              value={baseUrl}
              onChange={(value) => {
                setSaved(false);
                setBaseUrl(value);
              }}
              placeholder={meta.baseUrlPlaceholder}
              description={
                provider === 'ollama'
                  ? 'Point to your local or self-hosted Ollama OpenAI-compatible endpoint.'
                  : undefined
              }
              inputProps={{ id: compact ? 'llm-base-url-compact' : 'llm-base-url' }}
            />

            <NumberField
              label="Context Window (tokens)"
              min={1024}
              max={10_000_000}
              step={1024}
              value={contextWindow}
              onChange={(value) => {
                setSaved(false);
                setContextWindow(
                  Number.isNaN(value) ? meta.defaultContextWindow : Math.round(value),
                );
              }}
            />
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400"
            >
              {error}
            </div>
          )}

          {saved && (
            <div
              role="status"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-500"
            >
              <Check size={14} />
              <span>LLM configuration saved.</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <Button
              type="submit"
              variant="primary"
              isDisabled={saving}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Save size={13} />
              <span>{saving ? 'Saving…' : 'Save LLM Config'}</span>
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
