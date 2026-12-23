import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as navigation from '../../shared/navigation/navigation.ts';
import { sessionStore, type Session } from '../auth/session.ts';
import { AddConnectionWizard } from '../portfolio/AddConnectionWizard.tsx';
import type { LlmConfig } from './chatApi.ts';
import { LlmSettingsPanel } from './LlmSettingsPanel.tsx';
import { OAuthCallbackPage } from './OAuthCallbackPage.tsx';
import { DEFAULT_LLM_KEY_PORTALS, type OAuthProvidersResponse } from './oauthApi.ts';

const TEST_SESSION: Session = {
  accessToken: 'jwt-oauth-test-token',
  refreshToken: 'refresh-oauth-test-token',
  user: { id: 'user-oauth-1', email: 'oauth-trader@example.com' },
};

const BASE_LLM_CONFIG: LlmConfig = {
  ownerId: 'user-oauth-1',
  provider: 'openai',
  model: 'gpt-4o-mini',
  baseUrl: '',
  contextWindow: 128_000,
  hasApiKey: false,
  apiKeyPreview: '',
  updatedAt: null,
  configured: false,
  supportedProviders: [
    'openai',
    'groq',
    'gemini',
    'anthropic',
    'openrouter',
    'ollama',
  ],
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('OAuth Web Connect Flows', () => {
  const originalFetch = globalThis.fetch;

  beforeAll(() => {
    if (typeof Element !== 'undefined' && !Element.prototype.getAnimations) {
      Element.prototype.getAnimations = () => [];
    }
    if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    sessionStore.set(TEST_SESSION);
  });

  afterEach(() => {
    cleanup();
    sessionStore.set(null);
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('triggers POST /api/oauth/openrouter/start, redirects to authorizeUrl, opens official Get API Key portal, and writes zero secrets to storage', async () => {
    const user = userEvent.setup();
    const localStorageSetSpy = vi.spyOn(Storage.prototype, 'setItem');
    const redirectMock = vi.fn();
    const openPortalMock = vi.fn();

    const authorizeUrl =
      'https://openrouter.ai/auth?callback_url=http%3A%2F%2Flocalhost%3A3000%2Foauth%2Fcallback&code_challenge=abc123&code_challenge_method=S256';

    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/oauth/openrouter/start') {
        return jsonResponse({
          authorizeUrl,
          state: 'st_openrouter_123',
          provider: 'openrouter',
          expiresInSeconds: 600,
        });
      }

      return jsonResponse({ detail: `Unexpected URL ${url}` }, 404);
    });
    globalThis.fetch = fetchMock;

    render(
      <LlmSettingsPanel
        initialConfig={BASE_LLM_CONFIG}
        onRedirect={redirectMock}
        onOpenPortal={openPortalMock}
      />,
    );

    // 1. Verify "Get API Key ↗" points to the OpenAI portal for default OpenAI provider
    const getKeyButton = screen.getByTestId('get-api-key-button');
    expect(getKeyButton).toHaveTextContent(/Get API Key/i);
    expect(getKeyButton).toHaveAttribute(
      'data-portal-url',
      DEFAULT_LLM_KEY_PORTALS.openai,
    );
    await user.click(getKeyButton);
    expect(openPortalMock).toHaveBeenCalledWith('https://platform.openai.com/api-keys');

    // 2. Click "Sign in with OpenRouter" button
    const signInButton = screen.getByRole('button', {
      name: /Sign in with OpenRouter/i,
    });
    await user.click(signInButton);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/oauth/openrouter/start',
        expect.objectContaining({
          method: 'POST',
        }),
      );
    });

    const startCall = fetchMock.mock.calls.find(
      (call) => call[0] === '/api/oauth/openrouter/start',
    );
    expect(startCall).toBeDefined();
    const body = JSON.parse(String((startCall?.[1] as RequestInit).body)) as {
      callbackUrl: string;
      returnTo: string;
    };
    expect(body.callbackUrl).toBe(`${window.location.origin}/oauth/callback`);
    expect(redirectMock).toHaveBeenCalledWith(authorizeUrl);

    // 3. Assert zero localStorage / sessionStorage writes during OAuth flow
    expect(localStorageSetSpy).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i) ?? '';
      expect(key).not.toMatch(/oauth|openrouter|verifier|apikey|secret/i);
    }
  });

  it('exchanges code and state on OAuthCallbackPage via POST /api/oauth/openrouter/exchange and shows success state', async () => {
    const navigateSpy = vi.spyOn(navigation, 'navigate').mockImplementation(() => {});
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/oauth/openrouter/exchange') {
        return jsonResponse({
          ok: true,
          provider: 'openrouter',
          returnTo: '/agent-console',
          llmConfig: {
            ...BASE_LLM_CONFIG,
            provider: 'openrouter',
            model: 'openai/gpt-4o-mini',
            hasApiKey: true,
            apiKeyPreview: 'sk-o...4321',
            configured: true,
          },
        });
      }

      return jsonResponse({ detail: `Unexpected URL ${url}` }, 404);
    });
    globalThis.fetch = fetchMock;

    render(
      <OAuthCallbackPage
        search="?code=or_code_777&state=or_state_888"
        autoNavigateDelayMs={60_000}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('oauth-callback-success')).toBeInTheDocument();
    });

    expect(screen.getByText(/Connected via OAuth!/i)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/oauth/openrouter/exchange',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ code: 'or_code_777', state: 'or_state_888' }),
      }),
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Return to Agent Console/i }));
    expect(navigateSpy).toHaveBeenCalledWith('/agent-console');
  });

  it('renders official Binance API deep-link button in AddConnectionWizard when Partner OAuth is NOT configured', async () => {
    const user = userEvent.setup();
    const openPortalMock = vi.fn();

    const unconfiguredProviders: OAuthProvidersResponse = {
      providers: [
        {
          id: 'binance',
          label: 'Binance',
          kind: 'broker',
          configured: false,
          oauthSupported: true,
          keyPortalUrl: 'https://www.binance.com/en/my/settings/api-management',
        },
        {
          id: 'dnse',
          label: 'DNSE',
          kind: 'broker',
          configured: false,
          oauthSupported: true,
          keyPortalUrl: 'https://entradex.dnse.com.vn/',
        },
      ],
      llmKeyPortals: { ...DEFAULT_LLM_KEY_PORTALS },
    };

    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/oauth/providers') {
        return jsonResponse(unconfiguredProviders);
      }

      return jsonResponse({ detail: `Unexpected URL ${url}` }, 404);
    });

    render(
      <AddConnectionWizard
        vaultLocked={false}
        onClose={vi.fn()}
        onConnected={vi.fn()}
        onOpenPortal={openPortalMock}
      />,
    );

    // Step 1 -> Select Binance -> Step 2 -> Step 3
    await user.click(screen.getByRole('button', { name: /Binance Spot \/ Futures/i }));
    await user.click(screen.getByRole('button', { name: /Continue to Purpose/i }));
    await user.click(screen.getByRole('button', { name: /Continue to Credentials/i }));

    const portalButton = await screen.findByTestId('broker-api-portal-button');
    expect(portalButton).toHaveTextContent(/Open Binance API Management/i);
    expect(portalButton).toHaveAttribute(
      'data-portal-url',
      'https://www.binance.com/en/my/settings/api-management',
    );
    expect(screen.queryByTestId('broker-oauth-login-button')).not.toBeInTheDocument();

    await user.click(portalButton);
    expect(openPortalMock).toHaveBeenCalledWith(
      'https://www.binance.com/en/my/settings/api-management',
    );
  });

  it('renders Broker OAuth web login button in AddConnectionWizard when Partner OAuth IS configured', async () => {
    const user = userEvent.setup();
    const redirectMock = vi.fn();

    const configuredProviders: OAuthProvidersResponse = {
      providers: [
        {
          id: 'binance',
          label: 'Binance',
          kind: 'broker',
          configured: true,
          oauthSupported: true,
          keyPortalUrl: 'https://www.binance.com/en/my/settings/api-management',
        },
      ],
      llmKeyPortals: { ...DEFAULT_LLM_KEY_PORTALS },
    };

    const binanceAuthorizeUrl =
      'https://accounts.binance.com/en/oauth/authorize?client_id=partner_123&state=bn_state_999';

    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/oauth/providers') {
        return jsonResponse(configuredProviders);
      }
      if (url === '/api/oauth/binance/start') {
        return jsonResponse({
          authorizeUrl: binanceAuthorizeUrl,
          state: 'bn_state_999',
          provider: 'binance',
          expiresInSeconds: 600,
        });
      }

      return jsonResponse({ detail: `Unexpected URL ${url}` }, 404);
    });
    globalThis.fetch = fetchMock;

    render(
      <AddConnectionWizard
        vaultLocked={false}
        onClose={vi.fn()}
        onConnected={vi.fn()}
        onRedirect={redirectMock}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Binance Spot \/ Futures/i }));
    await user.click(screen.getByRole('button', { name: /Continue to Purpose/i }));

    const oauthButton = await screen.findByTestId('broker-oauth-login-button');
    expect(oauthButton).toHaveTextContent(/Sign in via Broker Website \(OAuth\)/i);
    expect(screen.queryByTestId('broker-api-portal-button')).not.toBeInTheDocument();

    await user.click(oauthButton);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/oauth/binance/start',
        expect.objectContaining({ method: 'POST' }),
      );
    });
    expect(redirectMock).toHaveBeenCalledWith(binanceAuthorizeUrl);
  });

  it('loads OpenRouter OAuth status on mount, shows vault storage badge, and disconnects via POST /api/oauth/openrouter/disconnect', async () => {
    const user = userEvent.setup();
    const storageSetSpy = vi.spyOn(Storage.prototype, 'setItem');

    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/oauth/openrouter/status') {
        return jsonResponse({
          provider: 'openrouter',
          connected: true,
          configured: true,
          apiKeyPreview: 'sk-o...7788',
          storage: 'vault',
          updatedAt: '2026-12-16T05:00:00+00:00',
        });
      }
      if (url === '/api/oauth/openrouter/disconnect') {
        return jsonResponse({
          provider: 'openrouter',
          disconnected: true,
        });
      }

      return jsonResponse({ detail: `Unexpected URL ${url}` }, 404);
    });
    globalThis.fetch = fetchMock;

    render(
      <LlmSettingsPanel
        initialConfig={{
          ...BASE_LLM_CONFIG,
          provider: 'openrouter',
          model: 'openai/gpt-4o-mini',
          hasApiKey: true,
          apiKeyPreview: 'sk-o...7788',
          configured: true,
        }}
      />,
    );

    expect(
      await screen.findByTestId('openrouter-connected-status'),
    ).toHaveTextContent(/Connected \(sk-o\.\.\.7788\)/i);
    expect(screen.getByTestId('openrouter-storage-badge')).toHaveTextContent('vault');

    const disconnectBtn = screen.getByTestId('openrouter-disconnect-button');
    expect(disconnectBtn).toHaveTextContent(/Disconnect/i);
    await user.click(disconnectBtn);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/oauth/openrouter/disconnect',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    await waitFor(() => {
      expect(
        screen.queryByTestId('openrouter-connected-status'),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.queryByTestId('openrouter-storage-badge'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId('openrouter-disconnect-button'),
    ).not.toBeInTheDocument();
    expect(storageSetSpy).not.toHaveBeenCalled();
  });

  it('displays llm_config storage badge when OpenRouter status uses llm_config storage', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/oauth/openrouter/status') {
        return jsonResponse({
          provider: 'openrouter',
          connected: true,
          configured: true,
          apiKeyPreview: 'sk-o...1122',
          storage: 'llm_config',
          updatedAt: '2026-12-16T05:10:00+00:00',
        });
      }

      return jsonResponse({ detail: `Unexpected URL ${url}` }, 404);
    });

    render(<LlmSettingsPanel initialConfig={BASE_LLM_CONFIG} />);

    expect(await screen.findByTestId('openrouter-storage-badge')).toHaveTextContent(
      'llm_config',
    );
  });
});
