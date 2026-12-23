import { AlertTriangle, ArrowRight, CheckCircle2, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { navigate } from '../../shared/navigation/navigation.ts';
import { Alert, Button, Card, Spinner } from '../../shared/ui/index.ts';
import { completeBrokerOAuth, exchangeOpenRouterOAuth } from './oauthApi.ts';

export interface OAuthCallbackPageProps {
  onReady?: () => void;
  search?: string;
  autoNavigateDelayMs?: number;
}

type CallbackState =
  | { phase: 'loading'; key: string }
  | { phase: 'success'; key: string; returnTo: string; summary: string }
  | { phase: 'error'; key: string; returnTo: string; errorMessage: string };

function sanitizeReturnTo(value: string | null | undefined, fallback: string): string {
  if (!value) {
    return fallback;
  }
  const trimmed = value.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return fallback;
  }

  return trimmed;
}

function labelForReturnPath(path: string): string {
  if (path.startsWith('/portfolio')) {
    return 'Return to Portfolio';
  }
  if (path.startsWith('/chart')) {
    return 'Return to Chart';
  }

  return 'Return to Agent Console';
}

export function OAuthCallbackPage({
  onReady,
  search,
  autoNavigateDelayMs = 1500,
}: OAuthCallbackPageProps) {
  const effectiveSearch =
    search !== undefined
      ? search
      : typeof window !== 'undefined'
        ? window.location.search
        : '';

  const query = new URLSearchParams(effectiveSearch);
  const provider = (query.get('provider') || 'openrouter').trim().toLowerCase();
  const isOpenRouter = provider === 'openrouter';
  const defaultReturnTo = isOpenRouter ? '/agent-console' : '/portfolio';
  const oauthError = query.get('error');
  const oauthErrorDescription = query.get('error_description');
  const code = query.get('code')?.trim() ?? '';
  const state = query.get('state')?.trim() ?? '';
  const exchangeKey = `${provider}:${code}:${state}`;

  const validationError = oauthError
    ? oauthErrorDescription || `OAuth authorization was denied (${oauthError}).`
    : !code || !state
      ? 'Missing required OAuth callback parameters (code or state). Please start the sign-in flow again.'
      : null;

  const [callbackState, setCallbackState] = useState<CallbackState>({
    phase: 'loading',
    key: exchangeKey,
  });
  const exchangedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    onReady?.();
  }, [onReady]);

  useEffect(() => {
    if (validationError || !code || !state) {
      return;
    }

    if (exchangedKeyRef.current === exchangeKey) {
      return;
    }
    exchangedKeyRef.current = exchangeKey;

    let active = true;

    const runExchange = async () => {
      if (isOpenRouter) {
        const result = await exchangeOpenRouterOAuth({ code, state });
        if (!active) {
          return;
        }
        setCallbackState({
          phase: 'success',
          key: exchangeKey,
          returnTo: sanitizeReturnTo(result.returnTo, '/agent-console'),
          summary: result.llmConfig?.model
            ? `OpenRouter connected (${result.llmConfig.model}).`
            : 'OpenRouter API key securely stored on the server.',
        });
      } else {
        const result = await completeBrokerOAuth(provider, { code, state });
        if (!active) {
          return;
        }
        setCallbackState({
          phase: 'success',
          key: exchangeKey,
          returnTo: sanitizeReturnTo(result.returnTo, '/portfolio'),
          summary: result.accountId
            ? `${result.provider} account "${result.accountId}" connected (${result.apiKeyPreview || 'secured'}).`
            : `${result.provider} connected via OAuth.`,
        });
      }
    };

    void runExchange().catch((err: unknown) => {
      if (!active) {
        return;
      }
      setCallbackState({
        phase: 'error',
        key: exchangeKey,
        returnTo: defaultReturnTo,
        errorMessage:
          err instanceof Error
            ? err.message
            : 'Failed to complete OAuth sign-in. Please try again.',
      });
    });

    return () => {
      active = false;
    };
  }, [code, defaultReturnTo, exchangeKey, isOpenRouter, provider, state, validationError]);

  const effectiveState: CallbackState = validationError
    ? {
        phase: 'error',
        key: exchangeKey,
        returnTo: defaultReturnTo,
        errorMessage: validationError,
      }
    : callbackState.key === exchangeKey
      ? callbackState
      : { phase: 'loading', key: exchangeKey };

  const targetReturnTo =
    effectiveState.phase === 'loading' ? defaultReturnTo : effectiveState.returnTo;

  const isSuccess = effectiveState.phase === 'success';

  useEffect(() => {
    if (!isSuccess || autoNavigateDelayMs < 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      navigate(targetReturnTo);
    }, autoNavigateDelayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [isSuccess, targetReturnTo, autoNavigateDelayMs]);

  return (
    <main
      data-testid="oauth-callback-page"
      className="flex min-h-screen items-center justify-center bg-[var(--background)] px-4 py-10 text-[var(--foreground)]"
    >
      <Card className="w-full max-w-md border border-[var(--border)] bg-[var(--surface,var(--background))] p-6 shadow-sm">
        <div className="space-y-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck
              size={20}
              className="text-[var(--accent)]"
              aria-hidden="true"
            />
            <div>
              <h1 className="text-base font-semibold">OAuth Connection</h1>
              <p className="text-xs text-[var(--muted)]">
                Provider: <span className="font-medium">{provider}</span>
              </p>
            </div>
          </div>

          {effectiveState.phase === 'loading' && (
            <div
              role="status"
              data-testid="oauth-callback-loading"
              className="flex flex-col items-center gap-3 py-6 text-center"
            >
              <Spinner />
              <p className="text-sm font-medium">Completing OAuth sign-in…</p>
              <p className="text-xs text-[var(--muted)]">
                Exchanging authorization code securely on the server.
              </p>
            </div>
          )}

          {effectiveState.phase === 'success' && (
            <div
              role="status"
              data-testid="oauth-callback-success"
              className="space-y-4 py-2"
            >
              <div className="flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-emerald-600 dark:text-emerald-400">
                <CheckCircle2
                  size={20}
                  className="mt-0.5 shrink-0"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <p className="text-sm font-semibold">Connected via OAuth!</p>
                  {effectiveState.summary && (
                    <p className="text-xs opacity-90">{effectiveState.summary}</p>
                  )}
                  <p className="text-xs opacity-75">
                    Redirecting to {targetReturnTo}…
                  </p>
                </div>
              </div>

              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="primary"
                  onPress={() => navigate(targetReturnTo)}
                >
                  <span>{labelForReturnPath(targetReturnTo)}</span>
                  <ArrowRight size={14} />
                </Button>
              </div>
            </div>
          )}

          {effectiveState.phase === 'error' && (
            <div
              data-testid="oauth-callback-error"
              className="space-y-4 py-2"
            >
              <Alert
                status="danger"
                title="OAuth connection failed"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle
                    size={15}
                    className="mt-0.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>
                    {effectiveState.errorMessage || 'Unable to complete OAuth callback.'}
                  </span>
                </div>
              </Alert>

              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="primary"
                  onPress={() => navigate(targetReturnTo)}
                >
                  <span>{labelForReturnPath(targetReturnTo)}</span>
                  <ArrowRight size={14} />
                </Button>
              </div>
            </div>
          )}
        </div>
      </Card>
    </main>
  );
}
