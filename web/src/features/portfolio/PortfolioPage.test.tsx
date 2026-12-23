import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../shared/api/http.ts';
import { sessionStore } from '../auth/session.ts';
import {
  formatSymbolId,
  marketSourceLabel,
  parseSymbolId,
} from '../market-data/source.ts';
import * as api from './api.ts';
import { PortfolioHoldingsPanel } from './PortfolioHoldingsPanel.tsx';
import { PortfolioPage } from './PortfolioPage.tsx';
import type {
  AssetHolding,
  ConnectionsListResponse,
  PortfolioSummaryResponse,
  VaultStatus,
} from './types.ts';

vi.mock('./api.ts', () => ({
  getVaultStatus: vi.fn(),
  setupVaultPin: vi.fn(),
  unlockVault: vi.fn(),
  lockVault: vi.fn(),
  exportVaultBackup: vi.fn(),
  importVaultBackup: vi.fn(),
  listConnections: vi.fn(),
  preflightConnection: vi.fn(),
  createConnection: vi.fn(),
  deleteConnection: vi.fn(),
  testConnection: vi.fn(),
  getPortfolioSummary: vi.fn(),
  getPortfolioHistory: vi.fn(),
  getPortfolioHoldings: vi.fn(),
  getPortfolioAllocation: vi.fn(),
  runPortfolioBenchmarkRisk: vi.fn(),
  runPortfolioRebalancePlan: vi.fn(),
  closePosition: vi.fn(),
  emergencyFlattenPortfolio: vi.fn(),
}));

const mockedApi = vi.mocked(api);

const MOCK_SESSION = {
  accessToken: 'test-access-token',
  refreshToken: 'test-refresh-token',
  user: {
    id: 'user-1',
    email: 'trader@zonetrading.dev',
  },
};

const VAULT_UNCONFIGURED: VaultStatus = {
  configured: false,
  locked: true,
  autoLockSeconds: 900,
  dpapiEnabled: true,
  sdkEnabled: true,
};

const VAULT_UNLOCKED: VaultStatus = {
  configured: true,
  locked: false,
  autoLockSeconds: 900,
  dpapiEnabled: true,
  sdkEnabled: true,
};

const VAULT_LOCKED: VaultStatus = {
  configured: true,
  locked: true,
  autoLockSeconds: 900,
  dpapiEnabled: true,
  sdkEnabled: true,
};

const CONNECTIONS_RESPONSE: ConnectionsListResponse = {
  vaultLocked: false,
  sdkEnabled: true,
  connections: [
    {
      providerId: 'binance-futures',
      accountId: 'bn-live-01',
      label: 'Binance Live Main',
      tradeMode: 'real',
      status: 'connected',
      apiKeyPreview: 'bnk_...9821',
      permissions: ['read'],
      capabilities: ['balances', 'positions'],
    },
    {
      providerId: 'vn-dnse',
      accountId: 'dnse-demo-01',
      label: 'DNSE Sandbox',
      tradeMode: 'demo',
      status: 'connected',
      apiKeyPreview: 'dnse...4410',
      permissions: ['read', 'trade'],
      capabilities: ['balances', 'orders'],
    },
  ],
};

const SUMMARY_USD: PortfolioSummaryResponse = {
  reportingCurrency: 'USD',
  fallbackMode: false,
  realSummary: {
    netWorth: 25400.5,
    balance: 25000,
    equity: 25400.5,
    freeMargin: 19200,
    unrealizedPnl: 400.5,
    accountCount: 2,
  },
  virtualSummary: {
    netWorth: 100500,
    balance: 100000,
    equity: 100500,
    freeMargin: 95000,
    unrealizedPnl: 500,
    accountCount: 2,
  },
  accounts: [
    {
      accountKey: 'binance-futures:bn-live-01',
      providerId: 'binance-futures',
      accountId: 'bn-live-01',
      label: 'Binance Live Main',
      tradeMode: 'real',
      status: 'connected',
      currency: 'USD',
      balance: 15000,
      equity: 15400.5,
      freeMargin: 12000,
      unrealizedPnl: 400.5,
      convertedEquity: 15400.5,
    },
    {
      accountKey: 'paper:default',
      providerId: 'paper',
      accountId: 'default',
      label: 'Paper Broker',
      tradeMode: 'paper',
      status: 'connected',
      currency: 'USD',
      balance: 100000,
      equity: 100500,
      freeMargin: 95000,
      unrealizedPnl: 500,
      convertedEquity: 100500,
    },
  ],
  degradedAccounts: [],
  crossProviderExposure: [
    {
      underlying: 'XAU',
      netExposureUsd: 42000,
      grossExposureUsd: 68000,
      providers: ['mt5', 'binance-futures'],
      multiProvider: true,
      positionsCount: 3,
    },
  ],
  asOfMs: 1_765_864_000_000,
};

const SUMMARY_VND: PortfolioSummaryResponse = {
  ...SUMMARY_USD,
  reportingCurrency: 'VND',
  realSummary: {
    netWorth: 635_012_500,
    balance: 625_000_000,
    equity: 635_012_500,
    freeMargin: 480_000_000,
    unrealizedPnl: 10_012_500,
    accountCount: 2,
  },
  virtualSummary: {
    netWorth: 2_512_500_000,
    balance: 2_500_000_000,
    equity: 2_512_500_000,
    freeMargin: 2_375_000_000,
    unrealizedPnl: 12_500_000,
    accountCount: 2,
  },
};

function assertStorageHasNoSecrets(secrets: string[]) {
  for (const storage of [window.localStorage, window.sessionStorage]) {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      const val = key ? storage.getItem(key) ?? '' : '';
      for (const secret of secrets) {
        expect(key ?? '').not.toContain(secret);
        expect(val).not.toContain(secret);
      }
    }
  }
}

describe('PortfolioPage', () => {
  beforeAll(() => {
    if (typeof Element !== 'undefined' && !Element.prototype.getAnimations) {
      Element.prototype.getAnimations = () => [];
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    sessionStore.set(MOCK_SESSION);

    mockedApi.getVaultStatus.mockResolvedValue(VAULT_UNLOCKED);
    mockedApi.listConnections.mockResolvedValue(CONNECTIONS_RESPONSE);
    mockedApi.getPortfolioSummary.mockImplementation(async (currency) =>
      currency === 'VND' ? SUMMARY_VND : SUMMARY_USD,
    );
  });

  afterEach(() => {
    cleanup();
    sessionStore.set(null);
    window.history.replaceState(null, '', '/');
  });

  it('shows a clean sign-in prompt when there is no active session', () => {
    sessionStore.set(null);

    render(<PortfolioPage />);

    expect(
      screen.getByText(/Sign in to access Portfolio & Connections/i),
    ).toBeInTheDocument();
    expect(mockedApi.getVaultStatus).not.toHaveBeenCalled();
  });

  it('supports Vault PIN setup, lock, and unlock with zero localStorage secret writes', async () => {
    const user = userEvent.setup();
    const secretPin = '654321';
    let currentVault: VaultStatus = VAULT_UNCONFIGURED;

    mockedApi.getVaultStatus.mockImplementation(async () => currentVault);
    mockedApi.setupVaultPin.mockImplementation(async () => {
      currentVault = VAULT_UNLOCKED;

      return currentVault;
    });
    mockedApi.lockVault.mockImplementation(async () => {
      currentVault = VAULT_LOCKED;

      return currentVault;
    });
    mockedApi.unlockVault.mockImplementation(async () => {
      currentVault = VAULT_UNLOCKED;

      return currentVault;
    });

    render(<PortfolioPage />);

    await screen.findByText('Real Net Worth (REAL Only)');
    const setupInput = await screen.findByLabelText(/Setup 6-digit Master PIN/i);
    expect(screen.getByText('Not Configured')).toBeInTheDocument();

    await user.type(setupInput, secretPin);
    await user.click(screen.getByRole('button', { name: /Setup Master PIN/i }));

    await waitFor(() => {
      expect(mockedApi.setupVaultPin).toHaveBeenCalledWith(secretPin);
    });
    expect(await screen.findByText('Unlocked')).toBeInTheDocument();

    // Lock vault
    await user.click(screen.getByRole('button', { name: /Lock Vault/i }));
    await waitFor(() => {
      expect(mockedApi.lockVault).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText('Locked')).toBeInTheDocument();

    // Unlock vault
    const unlockInput = screen.getByLabelText(/^Master PIN$/i);
    await user.type(unlockInput, secretPin);
    await user.click(screen.getByRole('button', { name: /Unlock Vault/i }));

    await waitFor(() => {
      expect(mockedApi.unlockVault).toHaveBeenCalledWith(secretPin);
    });
    expect(await screen.findByText('Unlocked')).toBeInTheDocument();

    assertStorageHasNoSecrets([secretPin]);
  });

  it('runs the 3-step Binance wizard, blocks WITHDRAW_PERMISSION_FORBIDDEN, then passes preflight and saves', async () => {
    const user = userEvent.setup();
    const badApiKey = 'BN_KEY_WITHDRAW_ENABLED_999';
    const badApiSecret = 'BN_SECRET_WITHDRAW_999';
    const safeApiKey = 'BN_KEY_SAFE_READONLY_111';
    const safeApiSecret = 'BN_SECRET_SAFE_111';

    mockedApi.preflightConnection
      .mockRejectedValueOnce(
        new ApiError(403, 'API key has withdraw permission enabled', {
          code: 'WITHDRAW_PERMISSION_FORBIDDEN',
        }),
      )
      .mockResolvedValueOnce({
        ok: true,
        providerId: 'binance-futures',
        classification: 'read_only',
        canRead: true,
        canTrade: false,
        canWithdraw: false,
        ipRestricted: true,
      });

    mockedApi.createConnection.mockResolvedValueOnce({
      providerId: 'binance-futures',
      accountId: 'binance-futures-demo',
      label: 'My Safe Testnet',
      tradeMode: 'demo',
      status: 'connected',
      apiKeyPreview: 'BN_K...111',
      permissions: ['read'],
      capabilities: ['balances'],
    });

    render(<PortfolioPage />);

    await screen.findByText('Real Net Worth (REAL Only)');

    // Open wizard
    await user.click(screen.getByRole('button', { name: /\+ Add Broker Account/i }));

    // Step 1: Select Binance Spot / Futures
    await user.click(screen.getByRole('button', { name: /Binance Spot \/ Futures/i }));
    await user.click(screen.getByRole('button', { name: /Continue to Purpose/i }));

    // Step 2: Select Read-Only & Demo/Testnet
    await user.click(screen.getByRole('button', { name: /Read-Only \(Track Assets Only\)/i }));
    await user.click(screen.getByRole('button', { name: /Demo \/ Testnet/i }));
    expect(screen.getByText(/API Key Safety Checklist/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Continue to Credentials/i }));

    // Step 3: Submit key with withdraw permission -> blocked with red error
    await user.type(screen.getByLabelText(/Display Label/i), 'My Safe Testnet');
    await user.type(screen.getByLabelText(/^API Key$/i), badApiKey);
    await user.type(screen.getByLabelText(/^API Secret$/i), badApiSecret);
    await user.click(screen.getByRole('button', { name: /Verify & Connect/i }));

    const blocker = await screen.findByRole('alert');
    expect(blocker).toHaveTextContent(/WITHDRAW_PERMISSION_FORBIDDEN/i);
    expect(mockedApi.createConnection).not.toHaveBeenCalled();

    // Replace with safe key -> preflight passes with green check & saves connection
    const keyInput = screen.getByLabelText(/^API Key$/i);
    const secretInput = screen.getByLabelText(/^API Secret$/i);
    await user.clear(keyInput);
    await user.type(keyInput, safeApiKey);
    await user.clear(secretInput);
    await user.type(secretInput, safeApiSecret);
    await user.click(screen.getByRole('button', { name: /Verify & Connect/i }));

    expect(await screen.findByText(/Preflight Passed/i)).toBeInTheDocument();
    expect(screen.getByText('read_only')).toBeInTheDocument();

    await waitFor(() => {
      expect(mockedApi.createConnection).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'binance-futures',
          accountId: 'binance-futures-demo',
          label: 'My Safe Testnet',
          apiKey: safeApiKey,
          apiSecret: safeApiSecret,
          tradeMode: 'demo',
          permissions: ['read'],
        }),
      );
    });

    assertStorageHasNoSecrets([badApiKey, badApiSecret, safeApiKey, safeApiSecret]);
  });

  it('renders separated REAL vs DEMO/PAPER totals, switches USD/VND, shows Cross-Provider Exposure, and tests/deletes a connection', async () => {
    const user = userEvent.setup();

    mockedApi.testConnection.mockResolvedValueOnce({
      ok: true,
      providerId: 'binance-futures',
      accountId: 'bn-live-01',
      status: 'connected',
      latencyMs: 38,
    });
    mockedApi.deleteConnection.mockResolvedValueOnce({ deleted: true });

    render(<PortfolioPage />);

    // Separated REAL vs DEMO/PAPER cards
    const realCard = await screen.findByRole('article', {
      name: /Real Net Worth \(REAL Only\)/i,
    });
    const virtualCard = screen.getByRole('article', {
      name: /Virtual Accounts \(DEMO \/ PAPER\)/i,
    });

    expect(within(realCard).getAllByText('$25,400.50').length).toBeGreaterThan(0);
    expect(within(virtualCard).getAllByText('$100,500.00').length).toBeGreaterThan(0);

    // Cross-Provider Exposure Alert for XAU
    const exposureAlert = screen.getByRole('region', {
      name: /Cross-Provider Exposure Alert/i,
    });
    expect(within(exposureAlert).getByText('XAU')).toBeInTheDocument();
    expect(within(exposureAlert).getByText(/mt5 \+ binance-futures/i)).toBeInTheDocument();

    // Switch USD -> VND
    await user.click(screen.getByRole('button', { name: /^VND$/i }));
    await waitFor(() => {
      expect(mockedApi.getPortfolioSummary).toHaveBeenCalledWith('VND');
    });
    expect(
      (await within(realCard).findAllByText('635,012,500 VND')).length,
    ).toBeGreaterThan(0);
    expect(
      within(virtualCard).getAllByText('2,512,500,000 VND').length,
    ).toBeGreaterThan(0);

    // Test connection
    await user.click(screen.getByRole('button', { name: /Test Binance Live Main/i }));
    await waitFor(() => {
      expect(mockedApi.testConnection).toHaveBeenCalledWith(
        'binance-futures',
        'bn-live-01',
      );
    });
    expect(await screen.findByText(/Tested OK \(38ms\)/i)).toBeInTheDocument();

    // Delete connection
    await user.click(screen.getByRole('button', { name: /Delete Binance Live Main/i }));
    await waitFor(() => {
      expect(mockedApi.deleteConnection).toHaveBeenCalledWith(
        'binance-futures',
        'bn-live-01',
      );
    });
  });

  it('renders 4 asset-class holdings tabs, supports per-broker drill-down, and runs 1-click Quant Risk & Rebalance (Issue #37)', async () => {
    const user = userEvent.setup();
    mockedApi.getPortfolioHoldings.mockResolvedValue({
      reportingCurrency: 'USD',
      asOfMs: Date.now(),
      count: 4,
      realTotalEquity: 20820,
      virtualTotalEquity: 10250,
      realTotalExposure: 62000,
      virtualTotalExposure: 2665,
      degradedAccounts: [],
      holdings: [
        {
          providerId: 'binance',
          accountId: 'spot-1',
          tradeMode: 'REAL',
          assetClass: 'crypto_spot',
          symbol: 'BTCUSDT',
          underlying: 'BTC',
          quantity: 0.1,
          freeQty: 0.08,
          lockedQty: 0.02,
          avgEntryPrice: 85000,
          marketPrice: 90000,
          marketValue: 9000,
          unrealizedPnl: 500,
          unrealizedPnlPct: 5.88,
          allocationPct: 45,
          currency: 'USD',
          extra: { change24hPct: 2.1 },
        },
        {
          providerId: 'binance-futures',
          accountId: 'bn-live-01',
          tradeMode: 'REAL',
          assetClass: 'crypto_futures',
          symbol: 'ETHUSDT',
          underlying: 'ETH',
          quantity: 20,
          freeQty: 20,
          lockedQty: 0,
          avgEntryPrice: 2475,
          marketPrice: 2500,
          marketValue: 5500,
          unrealizedPnl: 500,
          unrealizedPnlPct: 10.0,
          allocationPct: 27.5,
          currency: 'USD',
          extra: {
            side: 'LONG',
            leverage: 10,
            marginMode: 'cross',
            liquidationPrice: 2250,
            notionalExposure: 50000,
            roePct: 10,
            fundingAccumulated: -12.5,
          },
        },
        {
          providerId: 'dnse',
          accountId: 'dnse-01',
          tradeMode: 'REAL',
          assetClass: 'vn_stock',
          symbol: 'VN:FPT',
          underlying: 'FPT',
          quantity: 1000,
          freeQty: 700,
          lockedQty: 300,
          avgEntryPrice: 3.6,
          marketPrice: 3.82,
          marketValue: 3820,
          unrealizedPnl: 220,
          unrealizedPnlPct: 6.11,
          allocationPct: 19.1,
          currency: 'USD',
          extra: { sector: 'Technology' },
        },
        {
          providerId: 'mt5',
          accountId: 'mt5-demo',
          tradeMode: 'DEMO',
          assetClass: 'forex_cfd',
          symbol: 'XAUUSD',
          underlying: 'XAU',
          quantity: 0.1,
          freeQty: 0.1,
          lockedQty: 0,
          avgEntryPrice: 2640,
          marketPrice: 2665,
          marketValue: 266.5,
          unrealizedPnl: 250,
          unrealizedPnlPct: 9.47,
          allocationPct: 100,
          currency: 'USD',
          extra: { ticket: 'ticket_9901', stopLoss: 2620, takeProfit: 2700, swap: -0.8, commission: -1.5 },
        },
      ],
    });
    mockedApi.getPortfolioAllocation.mockResolvedValue({
      reportingCurrency: 'USD',
      asOfMs: Date.now(),
      byAssetClass: [
        { key: 'crypto_spot', value: 9000, pct: 49.1 },
        { key: 'crypto_futures', value: 5500, pct: 30.0 },
        { key: 'vn_stock', value: 3820, pct: 20.9 },
      ],
      byProvider: [],
      byUnderlying: [],
      degradedAccounts: [],
    });
    mockedApi.runPortfolioBenchmarkRisk.mockResolvedValue({ var95Pct: 4.25 });
    mockedApi.runPortfolioRebalancePlan.mockResolvedValue({ trades: [] });

    render(<PortfolioPage />);

    // Spot tab visible by default
    expect(await screen.findByText('BTCUSDT')).toBeInTheDocument();

    // Switch through Futures, VN-Stock, Forex tabs
    await user.click(screen.getByRole('tab', { name: /Crypto Futures \(1\)/i }));
    expect(await screen.findByText('ETHUSDT')).toBeInTheDocument();
    expect(screen.getByText(/10x/i)).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /Chứng khoán VN \(1\)/i }));
    expect(await screen.findByText('VN:FPT')).toBeInTheDocument();
    expect(screen.getByText('Technology')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /Forex \/ CFD \(1\)/i }));
    expect(await screen.findByText('ticket_9901')).toBeInTheDocument();

    // Click broker drill-down button on Binance Live Main
    await user.click(screen.getByRole('button', { name: /Holdings Binance Live Main/i }));
    expect(await screen.findByText(/Đang lọc sàn:/i)).toBeInTheDocument();

    // Clear filter and trigger 1-click Quant Risk & Rebalance
    await user.click(screen.getByRole('button', { name: /Xóa bộ lọc sàn/i }));
    await user.click(screen.getByRole('button', { name: /Phân tích Rủi ro Danh mục/i }));
    expect(await screen.findByText(/VaR 95%: 4.25%/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Lập kế hoạch Tái cân bằng/i }));
    expect(await screen.findByText(/Đã tạo kế hoạch tái cân bằng đều/i)).toBeInTheDocument();
  });

  it('runs the 3-step OKX CCXT wizard with mandatory passphrase, WITHDRAW_PERMISSION_FORBIDDEN guard, and futures metadata (#75)', async () => {
    const user = userEvent.setup();
    const okxKey = 'OKX_KEY_TEST_1234';
    const okxSecret = 'OKX_SECRET_TEST_5678';
    const okxPass = 'OKX_PASS_SECRET_9012';

    mockedApi.preflightConnection
      .mockRejectedValueOnce(
        new ApiError(403, 'API key has withdraw permission enabled', {
          code: 'WITHDRAW_PERMISSION_FORBIDDEN',
        }),
      )
      .mockResolvedValueOnce({
        ok: true,
        providerId: 'okx',
        classification: 'trade_enabled',
        canRead: true,
        canTrade: true,
        canWithdraw: false,
        ipRestricted: true,
      });

    mockedApi.createConnection.mockResolvedValueOnce({
      providerId: 'okx',
      accountId: 'okx-demo',
      label: 'OKX Futures Demo',
      tradeMode: 'demo',
      status: 'Connected',
      apiKeyPreview: 'OKX_...1234',
      permissions: ['read', 'trade'],
      capabilities: ['balances', 'positions', 'orders'],
    });

    render(<PortfolioPage />);
    await screen.findByText('Real Net Worth (REAL Only)');

    await user.click(screen.getByRole('button', { name: /\+ Add Broker Account/i }));

    // Step 1: Choose OKX / Bybit (CCXT) -> OKX + Futures
    await user.click(screen.getByRole('button', { name: /OKX \/ Bybit \(CCXT\)/i }));
    await user.click(screen.getByRole('button', { name: /^OKX \(okx\)$/i }));
    await user.click(screen.getByRole('button', { name: /Futures \/ Perpetual/i }));
    await user.click(screen.getByRole('button', { name: /Continue to Purpose/i }));

    // Step 2: Trade-Enabled + Demo / Testnet
    await user.click(screen.getByRole('button', { name: /Trade-Enabled \(Allow Orders\)/i }));
    await user.click(screen.getByRole('button', { name: /Demo \/ Testnet/i }));
    await user.click(screen.getByRole('button', { name: /Continue to Credentials/i }));

    // Official OKX API portal button
    expect(screen.getByTestId('broker-api-portal-button')).toHaveAttribute(
      'data-portal-url',
      'https://www.okx.com/account/my-api',
    );

    // Step 3: Guard against missing OKX passphrase before calling preflight
    await user.type(screen.getByLabelText(/Display Label/i), 'OKX Futures Demo');
    await user.type(screen.getByLabelText(/^API Key$/i), okxKey);
    await user.type(screen.getByLabelText(/^API Secret$/i), okxSecret);
    await user.click(screen.getByRole('button', { name: /Verify & Connect/i }));

    expect(
      await screen.findByText(/OKX API credentials require a non-empty Passphrase/i),
    ).toBeInTheDocument();
    expect(mockedApi.preflightConnection).not.toHaveBeenCalled();

    // Enter passphrase -> 403 WITHDRAW_PERMISSION_FORBIDDEN surfaces clearly
    await user.type(screen.getByLabelText(/Passphrase \(Required for OKX\)/i), okxPass);
    await user.click(screen.getByRole('button', { name: /Verify & Connect/i }));

    const blocker = await screen.findByRole('alert');
    expect(blocker).toHaveTextContent(/WITHDRAW_PERMISSION_FORBIDDEN/i);
    expect(mockedApi.createConnection).not.toHaveBeenCalled();

    // Retry with safe key -> preflight + createConnection succeed
    await user.click(screen.getByRole('button', { name: /Verify & Connect/i }));
    expect(await screen.findByText(/Preflight Passed/i)).toBeInTheDocument();

    expect(mockedApi.preflightConnection).toHaveBeenLastCalledWith({
      providerId: 'okx',
      apiKey: okxKey,
      apiSecret: okxSecret,
      passphrase: okxPass,
      testnet: true,
    });
    await waitFor(() => {
      expect(mockedApi.createConnection).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'okx',
          accountId: 'okx-demo',
          label: 'OKX Futures Demo',
          apiKey: okxKey,
          apiSecret: okxSecret,
          passphrase: okxPass,
          tradeMode: 'demo',
          testnet: true,
          permissions: ['read', 'trade'],
          metadata: { market: 'futures' },
        }),
      );
    });

    assertStorageHasNoSecrets([okxKey, okxSecret, okxPass]);
  });

  it('runs the 3-step Bybit CCXT wizard without passphrase in live spot mode (#75)', async () => {
    const user = userEvent.setup();
    const bybitKey = 'BYBIT_KEY_TEST_1234';
    const bybitSecret = 'BYBIT_SECRET_TEST_5678';

    mockedApi.preflightConnection.mockResolvedValueOnce({
      ok: true,
      providerId: 'bybit',
      classification: 'read_only',
      canRead: true,
      canTrade: false,
      canWithdraw: false,
      ipRestricted: false,
    });

    mockedApi.createConnection.mockResolvedValueOnce({
      providerId: 'bybit',
      accountId: 'bybit-main',
      label: 'Bybit Spot Main',
      tradeMode: 'real',
      status: 'Connected',
      apiKeyPreview: 'BYBI...1234',
      permissions: ['read'],
      capabilities: ['balances', 'orders'],
    });

    render(<PortfolioPage />);
    await screen.findByText('Real Net Worth (REAL Only)');

    await user.click(screen.getByRole('button', { name: /\+ Add Broker Account/i }));

    // Step 1: Choose OKX / Bybit (CCXT) -> Bybit + Spot
    await user.click(screen.getByRole('button', { name: /OKX \/ Bybit \(CCXT\)/i }));
    await user.click(screen.getByRole('button', { name: /^Bybit \(bybit\)$/i }));
    await user.click(screen.getByRole('button', { name: /^Spot \(spot\)$/i }));
    await user.click(screen.getByRole('button', { name: /Continue to Purpose/i }));

    // Step 2: Read-Only + Real / Live
    await user.click(screen.getByRole('button', { name: /Read-Only \(Track Assets Only\)/i }));
    await user.click(screen.getByRole('button', { name: /Real \/ Live/i }));
    await user.click(screen.getByRole('button', { name: /Continue to Credentials/i }));

    // Passphrase hidden for Bybit; official Bybit portal URL shown
    expect(screen.queryByLabelText(/Passphrase/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('broker-api-portal-button')).toHaveAttribute(
      'data-portal-url',
      'https://www.bybit.com/app/user/api-management',
    );

    await user.type(screen.getByLabelText(/Display Label/i), 'Bybit Spot Main');
    await user.type(screen.getByLabelText(/^API Key$/i), bybitKey);
    await user.type(screen.getByLabelText(/^API Secret$/i), bybitSecret);
    await user.click(screen.getByRole('button', { name: /Verify & Connect/i }));

    expect(await screen.findByText(/Preflight Passed/i)).toBeInTheDocument();
    expect(mockedApi.preflightConnection).toHaveBeenCalledWith({
      providerId: 'bybit',
      apiKey: bybitKey,
      apiSecret: bybitSecret,
      testnet: false,
    });
    await waitFor(() => {
      expect(mockedApi.createConnection).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'bybit',
          accountId: 'bybit-main',
          label: 'Bybit Spot Main',
          apiKey: bybitKey,
          apiSecret: bybitSecret,
          tradeMode: 'real',
          testnet: false,
          permissions: ['read'],
          metadata: { market: 'spot' },
        }),
      );
    });

    assertStorageHasNoSecrets([bybitKey, bybitSecret]);
  });

  it('routes OKX and Bybit holdings to canonical chart symbols and exposes clean source labels (#75)', async () => {
    const user = userEvent.setup();

    const makeHolding = (
      overrides: Partial<AssetHolding> & Pick<AssetHolding, 'providerId' | 'assetClass' | 'symbol'>,
    ): AssetHolding => ({
      accountId: `${overrides.providerId}-1`,
      tradeMode: 'DEMO',
      underlying: 'BTC',
      quantity: 1,
      freeQty: 1,
      lockedQty: 0,
      avgEntryPrice: 50000,
      marketPrice: 51000,
      marketValue: 51000,
      unrealizedPnl: 1000,
      unrealizedPnlPct: 2,
      allocationPct: 50,
      currency: 'USD',
      extra: {},
      ...overrides,
    });

    expect(marketSourceLabel('okx')).toBe('OKX');
    expect(marketSourceLabel('bybit')).toBe('Bybit');
    expect(parseSymbolId('okx:spot:BTC/USDT', ['okx', 'bybit'])).toEqual({
      source: 'okx',
      code: 'spot:BTC/USDT',
    });
    expect(parseSymbolId('bybit:futures:BTC-USDT-SWAP', ['okx', 'bybit'])).toEqual({
      source: 'bybit',
      code: 'futures:BTC-USDT-SWAP',
    });
    expect(formatSymbolId('okx', 'futures:BTC-USDT-SWAP')).toBe(
      'okx:futures:BTC-USDT-SWAP',
    );

    const spotHoldings = [
      makeHolding({
        providerId: 'okx',
        assetClass: 'crypto_spot',
        symbol: 'BTC/USDT',
      }),
      makeHolding({
        providerId: 'bybit',
        assetClass: 'crypto_spot',
        symbol: 'ETH/USDT',
      }),
      makeHolding({
        providerId: 'okx',
        assetClass: 'crypto_spot',
        symbol: 'okx:spot:SOL/USDT',
      }),
      makeHolding({
        providerId: 'bybit',
        assetClass: 'crypto_spot',
        symbol: 'spot:AVAX/USDT',
      }),
      makeHolding({
        providerId: 'okx',
        assetClass: 'crypto_futures',
        symbol: 'BTC-USDT-SWAP',
        extra: { side: 'LONG', leverage: 10, marginMode: 'cross', notionalExposure: 51000 },
      }),
      makeHolding({
        providerId: 'bybit',
        assetClass: 'crypto_futures',
        symbol: 'futures:ETH-USDT-SWAP',
        extra: { side: 'SHORT', leverage: 5, marginMode: 'isolated', notionalExposure: 51000 },
      }),
      makeHolding({
        providerId: 'binance-futures',
        assetClass: 'crypto_futures',
        symbol: 'ETHUSDT',
        extra: { side: 'LONG', leverage: 10, marginMode: 'cross', notionalExposure: 51000 },
      }),
    ];

    render(
      <PortfolioHoldingsPanel
        currency="USD"
        holdingsResponse={{
          reportingCurrency: 'USD',
          asOfMs: Date.now(),
          count: spotHoldings.length,
          realTotalEquity: 0,
          virtualTotalEquity: 102000,
          realTotalExposure: 0,
          virtualTotalExposure: 102000,
          degradedAccounts: [],
          holdings: spotHoldings,
        }}
        allocationResponse={{
          reportingCurrency: 'USD',
          asOfMs: Date.now(),
          byAssetClass: [],
          byProvider: [],
          byUnderlying: [],
          degradedAccounts: [],
        }}
        selectedBroker={null}
        onClearBroker={() => {}}
      />,
    );

    expect(await screen.findByText('BTC/USDT')).toBeInTheDocument();
    const expectedSpotSymbols = [
      'okx:spot:BTC/USDT',
      'bybit:spot:ETH/USDT',
      'okx:spot:SOL/USDT',
      'bybit:spot:AVAX/USDT',
    ];
    const spotChartButtons = screen.getAllByRole('button', { name: /Mở Chart/i });
    expect(spotChartButtons).toHaveLength(expectedSpotSymbols.length);
    for (const [idx, expectedSymbol] of expectedSpotSymbols.entries()) {
      await user.click(spotChartButtons[idx]!);
      expect(window.location.pathname).toBe('/chart');
      expect(new URLSearchParams(window.location.search).get('symbol')).toBe(
        expectedSymbol,
      );
    }

    await user.click(screen.getByRole('tab', { name: /Crypto Futures \(3\)/i }));
    expect(await screen.findByText('BTC-USDT-SWAP')).toBeInTheDocument();
    const expectedFuturesSymbols = [
      'okx:futures:BTC-USDT-SWAP',
      'bybit:futures:ETH-USDT-SWAP',
      'binance-futures:ETHUSDT',
    ];
    const futuresChartButtons = screen.getAllByRole('button', { name: /Mở Chart/i });
    expect(futuresChartButtons).toHaveLength(expectedFuturesSymbols.length);
    for (const [idx, expectedSymbol] of expectedFuturesSymbols.entries()) {
      await user.click(futuresChartButtons[idx]!);
      expect(window.location.pathname).toBe('/chart');
      expect(new URLSearchParams(window.location.search).get('symbol')).toBe(
        expectedSymbol,
      );
    }
  });
});
