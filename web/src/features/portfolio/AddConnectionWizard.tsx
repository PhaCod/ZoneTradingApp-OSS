import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Coins,
  ExternalLink,
  FlaskConical,
  Globe,
  Monitor,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

import { ApiError } from '../../shared/api/http.ts';
import { Alert, Button, Chip, Input } from '../../shared/ui/index.ts';
import {
  DEFAULT_BROKER_KEY_PORTALS,
  getOAuthProviders,
  openExternalPortal,
  redirectToExternalUrl,
  startBrokerOAuth,
  type OAuthProviderInfo,
} from '../agent-console/oauthApi.ts';
import { createConnection, preflightConnection } from './api.ts';
import type { PreflightConnectionResponse, TradeMode } from './types.ts';

type ProviderFamily = 'binance' | 'ccxt' | 'vn-stocks' | 'alpaca' | 'mt5' | 'paper';
type CcxtMarket = 'spot' | 'futures';
type ConnectionPurpose = 'read_only' | 'trade_enabled';
type ConnectionEnvironment = 'testnet' | 'live';
type WizardStep = 1 | 2 | 3;

export interface AddConnectionWizardProps {
  vaultLocked: boolean;
  onClose: () => void;
  onConnected: () => void;
  onRedirect?: (url: string) => void;
  onOpenPortal?: (url: string) => void;
}

const SAFETY_CHECKLIST = [
  'Disable Withdraw permission on your exchange API key — ZoneTrading automatically blocks any key with withdrawal rights.',
  'Enable IP Whitelist on your exchange or broker API settings when supported.',
  'Start with Read-Only or Demo / Testnet before enabling live order execution.',
] as const;

function isWithdrawForbiddenError(error: unknown): boolean {
  if (error instanceof ApiError) {
    if (
      error.status === 403 ||
      error.code === 'WITHDRAW_PERMISSION_FORBIDDEN' ||
      error.message.includes('WITHDRAW_PERMISSION_FORBIDDEN')
    ) {
      return true;
    }
    const detailCode = error.detail?.code;
    if (typeof detailCode === 'string' && detailCode === 'WITHDRAW_PERMISSION_FORBIDDEN') {
      return true;
    }
  }

  if (error instanceof Error && error.message.includes('WITHDRAW_PERMISSION_FORBIDDEN')) {
    return true;
  }

  return false;
}

function defaultAccountIdFor(providerId: string, env: ConnectionEnvironment): string {
  const suffix = env === 'testnet' ? 'demo' : 'main';

  return `${providerId}-${suffix}`;
}

export function AddConnectionWizard({
  vaultLocked,
  onClose,
  onConnected,
  onRedirect = redirectToExternalUrl,
  onOpenPortal = openExternalPortal,
}: AddConnectionWizardProps) {
  const [step, setStep] = useState<WizardStep>(1);
  const [family, setFamily] = useState<ProviderFamily | null>(null);
  const [providerId, setProviderId] = useState<string>('binance-futures');
  const [ccxtMarket, setCcxtMarket] = useState<CcxtMarket>('spot');
  const [purpose, setPurpose] = useState<ConnectionPurpose>('read_only');
  const [environment, setEnvironment] = useState<ConnectionEnvironment>('testnet');

  const [accountId, setAccountId] = useState('');
  const [label, setLabel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [passphraseError, setPassphraseError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [oauthStarting, setOauthStarting] = useState(false);
  const [oauthProviders, setOauthProviders] = useState<OAuthProviderInfo[]>([]);
  const [withdrawBlocked, setWithdrawBlocked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preflightResult, setPreflightResult] =
    useState<PreflightConnectionResponse | null>(null);
  const [savedSuccess, setSavedSuccess] = useState(false);

  useEffect(() => {
    let active = true;
    void getOAuthProviders()
      .then((res) => {
        if (active && Array.isArray(res?.providers)) {
          setOauthProviders(res.providers);
        }
      })
      .catch(() => {
        // Gracefully fall back to built-in official broker portal URLs when offline/error.
      });

    return () => {
      active = false;
    };
  }, []);

  const defaultPortal = DEFAULT_BROKER_KEY_PORTALS[providerId] ?? null;
  const matchedOAuthProvider =
    oauthProviders.find((item) => {
      const id = item.id.toLowerCase();
      if (id === providerId.toLowerCase()) {
        return true;
      }
      if (defaultPortal && id === defaultPortal.providerKey) {
        return true;
      }

      return false;
    }) ?? null;

  const isBrokerOAuthConfigured = matchedOAuthProvider?.configured === true;
  const brokerPortalUrl =
    matchedOAuthProvider?.keyPortalUrl || defaultPortal?.url || null;
  const brokerPortalButtonLabel = defaultPortal
    ? `${defaultPortal.buttonLabel} ↗`
    : matchedOAuthProvider?.label
      ? `Open ${matchedOAuthProvider.label} API Portal ↗`
      : null;

  const handleBrokerOAuthStart = async () => {
    if (!matchedOAuthProvider) {
      return;
    }
    setOauthStarting(true);
    setError(null);
    try {
      const callbackUrl = `${window.location.origin}/oauth/callback?provider=${encodeURIComponent(matchedOAuthProvider.id)}`;
      const returnTo = window.location.pathname || '/portfolio';
      const result = await startBrokerOAuth(matchedOAuthProvider.id, {
        callbackUrl,
        returnTo,
      });
      onRedirect(result.authorizeUrl);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to start Broker OAuth sign-in.',
      );
    } finally {
      setOauthStarting(false);
    }
  };

  const renderBrokerQuickConnect = () => {
    if (!isBrokerOAuthConfigured && !brokerPortalUrl) {
      return null;
    }

    if (isBrokerOAuthConfigured && matchedOAuthProvider) {
      return (
        <div
          data-testid="broker-oauth-connect-box"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent)]/10 p-3.5"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="flex items-center gap-1.5 text-xs font-semibold">
              <Globe
                size={14}
                className="shrink-0 text-[var(--accent)]"
                aria-hidden="true"
              />
              <span>Connect {matchedOAuthProvider.label} via OAuth</span>
            </p>
            <p className="text-xs text-[var(--muted)]">
              Sign in directly on the broker website without copying API secrets manually.
            </p>
          </div>
          <Button
            type="button"
            variant="primary"
            size="sm"
            data-testid="broker-oauth-login-button"
            isDisabled={oauthStarting || vaultLocked}
            onPress={() => {
              void handleBrokerOAuthStart();
            }}
          >
            <Globe size={13} />
            <span>
              {oauthStarting
                ? 'Redirecting…'
                : 'Sign in via Broker Website (OAuth)'}
            </span>
          </Button>
        </div>
      );
    }

    if (brokerPortalUrl && brokerPortalButtonLabel) {
      return (
        <div
          data-testid="broker-api-portal-box"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--background)]/70 p-3.5"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="text-xs font-semibold">
              Need an API Key? Create one in your broker portal
            </p>
            <p className="text-xs text-[var(--muted)]">
              Keep <strong>Withdraw</strong> permission disabled for safety — ZoneTrading
              rejects any key with withdrawal rights.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="broker-api-portal-button"
            data-portal-url={brokerPortalUrl}
            onPress={() => onOpenPortal(brokerPortalUrl)}
          >
            <span>{brokerPortalButtonLabel}</span>
            <ExternalLink
              size={12}
              aria-hidden="true"
            />
          </Button>
        </div>
      );
    }

    return null;
  };

  const selectFamily = (nextFamily: ProviderFamily) => {
    setFamily(nextFamily);
    setWithdrawBlocked(false);
    setError(null);
    setPassphraseError(null);
    setPreflightResult(null);
    setSavedSuccess(false);
    setAccountId('');

    if (nextFamily === 'binance') {
      setProviderId('binance-futures');
    } else if (nextFamily === 'ccxt') {
      setProviderId('okx');
      setCcxtMarket('spot');
    } else if (nextFamily === 'vn-stocks') {
      setProviderId('vn-dnse');
    } else if (nextFamily === 'alpaca') {
      setProviderId('alpaca');
    } else if (nextFamily === 'mt5') {
      setProviderId('mt5');
    } else {
      setProviderId('paper');
    }
  };

  const requiresApiCredentials =
    family === 'binance' ||
    family === 'ccxt' ||
    family === 'vn-stocks' ||
    family === 'alpaca';
  const requiresPassphrase = providerId === 'okx';
  const hidePassphrase = providerId === 'bybit' || providerId === 'alpaca';
  const alpacaBaseUrl =
    environment === 'testnet'
      ? 'https://paper-api.alpaca.markets'
      : 'https://api.alpaca.markets';

  const handleGoToStep3 = () => {
    if (!accountId.trim()) {
      setAccountId(defaultAccountIdFor(providerId, environment));
    }
    setWithdrawBlocked(false);
    setError(null);
    setPassphraseError(null);
    setPreflightResult(null);
    setSavedSuccess(false);
    setStep(3);
  };

  const handleVerifyAndConnect = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedAccountId = accountId.trim();
    const trimmedApiKey = apiKey.trim();
    const trimmedApiSecret = apiSecret.trim();
    const trimmedPassphrase = passphrase.trim();

    if (!trimmedAccountId) {
      setError('Please enter an Account ID.');

      return;
    }
    if (!trimmedApiKey || !trimmedApiSecret) {
      setError('Both API Key and API Secret are required.');

      return;
    }
    if (requiresPassphrase && !trimmedPassphrase) {
      setPassphraseError('Passphrase is required for OKX.');
      setError('OKX API credentials require a non-empty Passphrase.');

      return;
    }

    setSubmitting(true);
    setWithdrawBlocked(false);
    setError(null);
    setPassphraseError(null);
    setPreflightResult(null);
    setSavedSuccess(false);

    const isTestnet = environment === 'testnet';
    const passphraseField =
      !hidePassphrase && trimmedPassphrase ? { passphrase: trimmedPassphrase } : {};

    try {
      const preflight = await preflightConnection({
        providerId,
        apiKey: trimmedApiKey,
        apiSecret: trimmedApiSecret,
        ...passphraseField,
        testnet: isTestnet,
      });

      if (preflight.canWithdraw) {
        setWithdrawBlocked(true);

        return;
      }

      setPreflightResult(preflight);

      const tradeMode: TradeMode = isTestnet ? 'demo' : 'real';
      const permissions =
        purpose === 'trade_enabled' && preflight.canTrade
          ? ['read', 'trade']
          : ['read'];

      await createConnection({
        providerId,
        accountId: trimmedAccountId,
        label: label.trim() || trimmedAccountId,
        apiKey: trimmedApiKey,
        apiSecret: trimmedApiSecret,
        ...passphraseField,
        tradeMode,
        permissions,
        testnet: isTestnet,
        ...(family === 'ccxt'
          ? { metadata: { market: ccxtMarket } }
          : family === 'alpaca'
            ? { metadata: { baseUrl: alpacaBaseUrl } }
            : {}),
      });

      setApiKey('');
      setApiSecret('');
      setPassphrase('');
      setSavedSuccess(true);
      onConnected();
    } catch (err) {
      if (isWithdrawForbiddenError(err)) {
        setWithdrawBlocked(true);
      } else {
        setError(
          err instanceof Error
            ? err.message
            : 'Connection verification failed. Check your API credentials and try again.',
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      aria-label="Add Broker Account Wizard"
      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-sm"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
        <div>
          <h2 className="text-base font-semibold">Add Broker Account</h2>
          <p className="text-xs text-[var(--muted)]">
            Step {step} of 3 —{' '}
            {step === 1
              ? 'Choose Provider'
              : step === 2
                ? 'Purpose & Environment'
                : 'Credentials & Safety Preflight'}
          </p>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Close Add Broker Account wizard"
          onPress={onClose}
        >
          <X size={15} />
          <span>Close</span>
        </Button>
      </div>

      {/* Step 1: Choose Provider */}
      {step === 1 && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Button
              type="button"
              variant={family === 'binance' ? 'primary' : 'outline'}
              className="h-auto flex-col items-start justify-start gap-1.5 rounded-xl p-4 text-left"
              onPress={() => selectFamily('binance')}
            >
              <div className="flex w-full items-center justify-between">
                <span className="flex items-center gap-2 font-semibold">
                  <Coins size={16} />
                  Binance Spot / Futures
                </span>
                <Chip color="accent">Crypto</Chip>
              </div>
              <span className="text-xs opacity-80">
                Connect Binance Spot or USD-M Futures via read-only or trade-enabled API key.
              </span>
            </Button>

            <Button
              type="button"
              variant={family === 'ccxt' ? 'primary' : 'outline'}
              className="h-auto flex-col items-start justify-start gap-1.5 rounded-xl p-4 text-left"
              onPress={() => selectFamily('ccxt')}
            >
              <div className="flex w-full items-center justify-between">
                <span className="flex items-center gap-2 font-semibold">
                  <Coins size={16} />
                  OKX / Bybit (CCXT)
                </span>
                <Chip color="accent">Crypto CCXT</Chip>
              </div>
              <span className="text-xs opacity-80">
                Connect OKX or Bybit Spot / Perpetual Futures via read-only or trade-enabled API key.
              </span>
            </Button>

            <Button
              type="button"
              variant={family === 'vn-stocks' ? 'primary' : 'outline'}
              className="h-auto flex-col items-start justify-start gap-1.5 rounded-xl p-4 text-left"
              onPress={() => selectFamily('vn-stocks')}
            >
              <div className="flex w-full items-center justify-between">
                <span className="flex items-center gap-2 font-semibold">
                  <Building2 size={16} />
                  VN Stocks (DNSE / SSI)
                </span>
                <Chip color="accent">VN Equities</Chip>
              </div>
              <span className="text-xs opacity-80">
                Track and trade Vietnamese stock accounts via DNSE or SSI Open API.
              </span>
            </Button>

            <Button
              type="button"
              variant={family === 'alpaca' ? 'primary' : 'outline'}
              className="h-auto flex-col items-start justify-start gap-1.5 rounded-xl p-4 text-left"
              onPress={() => selectFamily('alpaca')}
            >
              <div className="flex w-full items-center justify-between">
                <span className="flex items-center gap-2 font-semibold">
                  <Building2 size={16} />
                  Alpaca US Equities &amp; ETFs
                </span>
                <Chip color="accent">US Equities</Chip>
              </div>
              <span className="text-xs opacity-80">
                Connect Alpaca for US stocks &amp; ETFs with free Paper Trading and fractional shares.
              </span>
            </Button>

            <Button
              type="button"
              variant={family === 'mt5' ? 'primary' : 'outline'}
              className="h-auto flex-col items-start justify-start gap-1.5 rounded-xl p-4 text-left"
              onPress={() => selectFamily('mt5')}
            >
              <div className="flex w-full items-center justify-between">
                <span className="flex items-center gap-2 font-semibold">
                  <Monitor size={16} />
                  MetaTrader 5 (Exness / ICMarkets)
                </span>
                <Chip color="default">Desktop Bridge</Chip>
              </div>
              <span className="text-xs opacity-80">
                Connect local MT5 terminals through ZoneTrading Desktop Launcher — no API key needed.
              </span>
            </Button>

            <Button
              type="button"
              variant={family === 'paper' ? 'primary' : 'outline'}
              className="h-auto flex-col items-start justify-start gap-1.5 rounded-xl p-4 text-left"
              onPress={() => selectFamily('paper')}
            >
              <div className="flex w-full items-center justify-between">
                <span className="flex items-center gap-2 font-semibold">
                  <FlaskConical size={16} />
                  Paper Broker
                </span>
                <Chip color="default">Built-in Virtual</Chip>
              </div>
              <span className="text-xs opacity-80">
                Built-in simulated trading account for strategy testing with zero real capital risk.
              </span>
            </Button>
          </div>

          {family === 'binance' && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] p-3">
              <span className="text-xs font-medium text-[var(--muted)]">
                Binance market:
              </span>
              <Button
                type="button"
                size="sm"
                variant={providerId === 'binance-futures' ? 'primary' : 'outline'}
                onPress={() => setProviderId('binance-futures')}
              >
                Binance Futures (binance-futures)
              </Button>
              <Button
                type="button"
                size="sm"
                variant={providerId === 'binance' ? 'primary' : 'outline'}
                onPress={() => setProviderId('binance')}
              >
                Binance Spot (binance)
              </Button>
            </div>
          )}

          {family === 'ccxt' && (
            <div className="space-y-2 rounded-lg border border-[var(--border)] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-[var(--muted)]">
                  CCXT exchange:
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant={providerId === 'okx' ? 'primary' : 'outline'}
                  onPress={() => {
                    setProviderId('okx');
                    setAccountId('');
                    setPassphraseError(null);
                  }}
                >
                  OKX (okx)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={providerId === 'bybit' ? 'primary' : 'outline'}
                  onPress={() => {
                    setProviderId('bybit');
                    setAccountId('');
                    setPassphrase('');
                    setPassphraseError(null);
                  }}
                >
                  Bybit (bybit)
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-[var(--muted)]">
                  Market type:
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant={ccxtMarket === 'spot' ? 'primary' : 'outline'}
                  onPress={() => setCcxtMarket('spot')}
                >
                  Spot (spot)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={ccxtMarket === 'futures' ? 'primary' : 'outline'}
                  onPress={() => setCcxtMarket('futures')}
                >
                  Futures / Perpetual (futures)
                </Button>
              </div>
            </div>
          )}

          {family === 'vn-stocks' && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] p-3">
              <span className="text-xs font-medium text-[var(--muted)]">
                VN Securities Broker:
              </span>
              <Button
                type="button"
                size="sm"
                variant={providerId === 'vn-dnse' ? 'primary' : 'outline'}
                onPress={() => setProviderId('vn-dnse')}
              >
                DNSE (vn-dnse)
              </Button>
              <Button
                type="button"
                size="sm"
                variant={providerId === 'vn-ssi' ? 'primary' : 'outline'}
                onPress={() => setProviderId('vn-ssi')}
              >
                SSI (vn-ssi)
              </Button>
            </div>
          )}

          {family === 'mt5' && (
            <Alert
              status="default"
              title="Connect MetaTrader 5 via Desktop Launcher"
            >
              MetaTrader 5 accounts (Exness, ICMarkets, etc.) do not use REST API keys.
              Open the ZoneTrading Desktop Launcher and attach your running MT5 terminal;
              your account balance, equity, and positions will sync automatically into this dashboard.
            </Alert>
          )}

          {family === 'paper' && (
            <Alert
              status="success"
              title="Paper Broker is Ready Built-In"
            >
              Your built-in Paper Broker virtual account is automatically available in the
              Virtual Accounts (DEMO / PAPER) section — no API key setup is required.
            </Alert>
          )}

          <div className="flex justify-end gap-2 pt-2">
            {requiresApiCredentials && (
              <Button
                type="button"
                variant="primary"
                onPress={() => setStep(2)}
              >
                <span>Continue to Purpose &amp; Safety</span>
                <ArrowRight size={14} />
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Step 2: Purpose & Environment */}
      {step === 2 && (
        <div className="space-y-4">
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
              1. Connection Purpose
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Button
                type="button"
                variant={purpose === 'read_only' ? 'primary' : 'outline'}
                className="h-auto flex-col items-start gap-1 rounded-xl p-3 text-left"
                onPress={() => setPurpose('read_only')}
              >
                <span className="font-semibold">Read-Only (Track Assets Only)</span>
                <span className="text-xs opacity-80">
                  Safest option. Reads balances, equity, and open positions without order placement.
                </span>
              </Button>

              <Button
                type="button"
                variant={purpose === 'trade_enabled' ? 'primary' : 'outline'}
                className="h-auto flex-col items-start gap-1 rounded-xl p-3 text-left"
                onPress={() => setPurpose('trade_enabled')}
              >
                <span className="font-semibold">Trade-Enabled (Allow Orders)</span>
                <span className="text-xs opacity-80">
                  Allows order routing subject to Risk Gate limits. Withdrawals remain strictly forbidden.
                </span>
              </Button>
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
              2. Environment
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Button
                type="button"
                variant={environment === 'testnet' ? 'primary' : 'outline'}
                className="h-auto flex-col items-start gap-1 rounded-xl p-3 text-left"
                onPress={() => setEnvironment('testnet')}
              >
                <span className="font-semibold">
                  {family === 'alpaca' ? 'Paper Trading (Free)' : 'Demo / Testnet'}
                </span>
                <span className="text-xs opacity-80">
                  {family === 'alpaca'
                    ? 'https://paper-api.alpaca.markets — Simulated USD paper account.'
                    : 'Simulated funds. Displayed separately in Virtual Accounts (DEMO / PAPER).'}
                </span>
              </Button>

              <Button
                type="button"
                variant={environment === 'live' ? 'primary' : 'outline'}
                className="h-auto flex-col items-start gap-1 rounded-xl p-3 text-left"
                onPress={() => setEnvironment('live')}
              >
                <span className="font-semibold">
                  {family === 'alpaca' ? 'Live Brokerage' : 'Real / Live'}
                </span>
                <span className="text-xs opacity-80">
                  {family === 'alpaca'
                    ? 'https://api.alpaca.markets — Real USD brokerage capital.'
                    : 'Live brokerage capital. Included in your Real Net Worth (REAL Only) card.'}
                </span>
              </Button>
            </div>
          </div>

          {environment === 'live' && (
            <Alert
              status="warning"
              title="Live Capital Warning"
            >
              You selected Real / Live mode. Double-check that your API key has Withdrawals
              disabled and only grant Trade permission if you intend to place live orders.
            </Alert>
          )}

          <div className="rounded-lg border border-[var(--border)] bg-[var(--background)]/60 p-3">
            <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold">
              <ShieldCheck
                size={14}
                className="text-emerald-500"
              />
              API Key Safety Checklist
            </p>
            <ul className="list-disc space-y-1 pl-5 text-xs text-[var(--muted)]">
              {SAFETY_CHECKLIST.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>

          {renderBrokerQuickConnect()}

          {error && (
            <Alert
              status="danger"
              title="OAuth connection error"
              onDismiss={() => setError(null)}
            >
              {error}
            </Alert>
          )}

          <div className="flex items-center justify-between pt-2">
            <Button
              type="button"
              variant="ghost"
              onPress={() => setStep(1)}
            >
              <ArrowLeft size={14} />
              <span>Back</span>
            </Button>

            <Button
              type="button"
              variant="primary"
              onPress={handleGoToStep3}
            >
              <span>Continue to Credentials</span>
              <ArrowRight size={14} />
            </Button>
          </div>
        </div>
      )}

      {/* Step 3: Credentials & Safety Preflight */}
      {step === 3 && (
        <form
          onSubmit={(event) => void handleVerifyAndConnect(event)}
          className="space-y-4"
        >
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Chip color="accent">{providerId}</Chip>
            {family === 'ccxt' && (
              <Chip color="default">
                {ccxtMarket === 'futures' ? 'Futures' : 'Spot'}
              </Chip>
            )}
            {family === 'alpaca' && (
              <Chip color="default">{alpacaBaseUrl}</Chip>
            )}
            <Chip color={environment === 'live' ? 'danger' : 'default'}>
              {environment === 'live' ? 'REAL / LIVE' : 'DEMO / TESTNET'}
            </Chip>
            <Chip color="default">
              {purpose === 'read_only' ? 'Read-Only' : 'Trade-Enabled'}
            </Chip>
          </div>

          {vaultLocked && (
            <Alert
              status="warning"
              title="Local Vault is Locked"
            >
              Unlock your Local Vault above before saving new encrypted broker credentials.
            </Alert>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Account ID"
              placeholder={`e.g. ${defaultAccountIdFor(providerId, environment)}`}
              value={accountId}
              onChange={setAccountId}
              autoComplete="off"
            />
            <Input
              label="Display Label (Optional)"
              placeholder={
                family === 'ccxt'
                  ? `e.g. ${providerId.toUpperCase()} ${ccxtMarket === 'futures' ? 'Futures' : 'Spot'}`
                  : 'e.g. Binance Futures Testnet'
              }
              value={label}
              onChange={setLabel}
              autoComplete="off"
            />
          </div>

          {renderBrokerQuickConnect()}

          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="API Key"
              placeholder={
                family === 'alpaca'
                  ? 'Paste APCA-API-KEY-ID'
                  : 'Paste exchange API Key'
              }
              value={apiKey}
              onChange={setApiKey}
              autoComplete="off"
            />
            <Input
              label="API Secret"
              type="password"
              placeholder={
                family === 'alpaca'
                  ? 'Paste APCA-API-SECRET-KEY'
                  : 'Paste exchange API Secret'
              }
              value={apiSecret}
              onChange={setApiSecret}
              autoComplete="new-password"
            />
          </div>

          {!hidePassphrase && (
            <Input
              label={
                requiresPassphrase
                  ? 'Passphrase (Required for OKX)'
                  : 'Passphrase (Optional)'
              }
              type="password"
              placeholder={
                requiresPassphrase
                  ? 'Enter OKX API passphrase'
                  : 'Only if required by broker'
              }
              description={
                requiresPassphrase
                  ? 'OKX requires the API Passphrase configured when creating this key.'
                  : undefined
              }
              error={passphraseError ?? undefined}
              value={passphrase}
              onChange={(value) => {
                setPassphrase(value);
                if (passphraseError && value.trim()) {
                  setPassphraseError(null);
                }
              }}
              autoComplete="new-password"
            />
          )}

          {withdrawBlocked && (
            <div
              role="alert"
              className="rounded-xl border-2 border-rose-500 bg-rose-500/10 p-4 text-rose-600 dark:text-rose-400"
            >
              <div className="flex items-start gap-2.5">
                <ShieldAlert
                  size={20}
                  className="mt-0.5 shrink-0"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <p className="text-sm font-bold">
                    Safety Blocker: Withdraw Permission Forbidden (WITHDRAW_PERMISSION_FORBIDDEN)
                  </p>
                  <p className="text-xs">
                    This API key has Withdraw permissions enabled and was rejected to protect
                    your funds. Disable Withdrawals on your exchange API key management page
                    and try again.
                  </p>
                </div>
              </div>
            </div>
          )}

          {error && (
            <Alert
              status="danger"
              title="Verification failed"
              onDismiss={() => setError(null)}
            >
              {error}
            </Alert>
          )}

          {preflightResult && !withdrawBlocked && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/50 bg-emerald-500/10 p-3 text-emerald-700 dark:text-emerald-300"
            >
              <CheckCircle2
                size={18}
                aria-hidden="true"
              />
              <span className="text-sm font-semibold">
                Preflight Passed — Safe Key ({preflightResult.classification})
              </span>
              <Chip color="success">{preflightResult.classification}</Chip>
              {preflightResult.ipRestricted && (
                <Chip color="accent">IP Restricted</Chip>
              )}
              {savedSuccess && (
                <span className="text-xs font-medium">
                  · Connection saved to encrypted Local Vault.
                </span>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <Button
              type="button"
              variant="ghost"
              onPress={() => setStep(2)}
              isDisabled={submitting}
            >
              <ArrowLeft size={14} />
              <span>Back</span>
            </Button>

            <div className="flex items-center gap-2">
              {environment === 'live' && (
                <span className="inline-flex items-center gap-1 text-xs text-amber-500">
                  <AlertTriangle size={13} />
                  Live account
                </span>
              )}
              <Button
                type="submit"
                variant="primary"
                isDisabled={submitting || vaultLocked}
              >
                <ShieldCheck size={15} />
                <span>{submitting ? 'Verifying & Connecting...' : 'Verify & Connect'}</span>
              </Button>
            </div>
          </div>
        </form>
      )}
    </section>
  );
}
