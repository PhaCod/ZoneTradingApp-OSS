import { accountRequest } from '../auth/api.ts';
import type { LlmConfig } from './chatApi.ts';

export type OAuthProviderKind = 'llm' | 'broker' | (string & {});

export interface OAuthProviderInfo {
  id: string;
  label: string;
  kind: OAuthProviderKind;
  configured: boolean;
  oauthSupported: boolean;
  keyPortalUrl: string;
}

export interface LlmKeyPortals {
  openai: string;
  anthropic: string;
  gemini: string;
  groq: string;
  openrouter: string;
  [key: string]: string | undefined;
}

export interface OAuthProvidersResponse {
  providers: OAuthProviderInfo[];
  llmKeyPortals: LlmKeyPortals;
}

export interface StartOAuthRequest {
  callbackUrl: string;
  returnTo: string;
}

export interface StartOAuthResponse {
  authorizeUrl: string;
  state: string;
  provider: string;
  expiresInSeconds: number;
}

export interface ExchangeOpenRouterOAuthRequest {
  code: string;
  state: string;
  model?: string;
}

export interface ExchangeOpenRouterOAuthResponse {
  ok: boolean;
  provider: string;
  returnTo: string;
  llmConfig: LlmConfig;
}

export interface CompleteBrokerOAuthRequest {
  code: string;
  state: string;
  accountId?: string;
  tradeMode?: string;
}

export interface CompleteBrokerOAuthResponse {
  ok: boolean;
  provider: string;
  accountId: string;
  returnTo: string;
  apiKeyPreview: string;
}

export type OAuthStorageKind = 'vault' | 'llm_config' | 'none';

export interface OAuthStatusResponse {
  provider: string;
  connected: boolean;
  configured: boolean;
  apiKeyPreview: string;
  storage: OAuthStorageKind;
  updatedAt: string | null;
}

export interface DisconnectOAuthResponse {
  provider: string;
  disconnected: boolean;
}

export const DEFAULT_LLM_KEY_PORTALS: Readonly<
  Record<'openai' | 'anthropic' | 'gemini' | 'groq' | 'openrouter', string>
> = {
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://console.anthropic.com/settings/keys',
  gemini: 'https://aistudio.google.com/app/apikey',
  groq: 'https://console.groq.com/keys',
  openrouter: 'https://openrouter.ai/keys',
};

export interface BrokerKeyPortalInfo {
  providerKey: string;
  buttonLabel: string;
  url: string;
}

export const DEFAULT_BROKER_KEY_PORTALS: Readonly<Record<string, BrokerKeyPortalInfo>> = {
  binance: {
    providerKey: 'binance',
    buttonLabel: 'Open Binance API Management',
    url: 'https://www.binance.com/en/my/settings/api-management',
  },
  'binance-futures': {
    providerKey: 'binance',
    buttonLabel: 'Open Binance API Management',
    url: 'https://www.binance.com/en/my/settings/api-management',
  },
  okx: {
    providerKey: 'okx',
    buttonLabel: 'Open OKX API Management',
    url: 'https://www.okx.com/account/my-api',
  },
  bybit: {
    providerKey: 'bybit',
    buttonLabel: 'Open Bybit API Management',
    url: 'https://www.bybit.com/app/user/api-management',
  },
  dnse: {
    providerKey: 'dnse',
    buttonLabel: 'Open DNSE LightSpeed Portal',
    url: 'https://entradex.dnse.com.vn/',
  },
  'vn-dnse': {
    providerKey: 'dnse',
    buttonLabel: 'Open DNSE LightSpeed Portal',
    url: 'https://entradex.dnse.com.vn/',
  },
};

export async function getOAuthProviders(): Promise<OAuthProvidersResponse> {
  return accountRequest<OAuthProvidersResponse>('/oauth/providers');
}

export async function startOpenRouterOAuth(
  body: StartOAuthRequest,
): Promise<StartOAuthResponse> {
  return accountRequest<StartOAuthResponse>('/oauth/openrouter/start', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function exchangeOpenRouterOAuth(
  body: ExchangeOpenRouterOAuthRequest,
): Promise<ExchangeOpenRouterOAuthResponse> {
  return accountRequest<ExchangeOpenRouterOAuthResponse>('/oauth/openrouter/exchange', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function startBrokerOAuth(
  provider: string,
  body: StartOAuthRequest,
): Promise<StartOAuthResponse> {
  return accountRequest<StartOAuthResponse>(
    `/oauth/${encodeURIComponent(provider)}/start`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export async function completeBrokerOAuth(
  provider: string,
  body: CompleteBrokerOAuthRequest,
): Promise<CompleteBrokerOAuthResponse> {
  return accountRequest<CompleteBrokerOAuthResponse>(
    `/oauth/${encodeURIComponent(provider)}/callback`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export async function fetchOAuthStatus(provider: string): Promise<OAuthStatusResponse> {
  return accountRequest<OAuthStatusResponse>(
    `/oauth/${encodeURIComponent(provider)}/status`,
  );
}

export async function disconnectOAuthProvider(
  provider: string,
): Promise<DisconnectOAuthResponse> {
  return accountRequest<DisconnectOAuthResponse>(
    `/oauth/${encodeURIComponent(provider)}/disconnect`,
    {
      method: 'POST',
    },
  );
}

export function redirectToExternalUrl(url: string): void {
  window.location.assign(url);
}

export function openExternalPortal(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}
