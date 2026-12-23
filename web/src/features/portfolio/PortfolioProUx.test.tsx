import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as api from './api.ts';
import { PortfolioDashboard } from './PortfolioDashboard.tsx';
import { PortfolioHoldingsPanel } from './PortfolioHoldingsPanel.tsx';
import { PortfolioNavChart } from './PortfolioNavChart.tsx';
import { buildHoldingsCsv, escapeCsvCell } from './portfolioUtils.ts';
import type {
  AssetHolding,
  ConnectionRecord,
  PortfolioHistorySnapshot,
  PortfolioHoldingsResponse,
  PortfolioSummaryResponse,
  VaultStatus,
} from './types.ts';
import { VaultStatusBar } from './VaultStatusBar.tsx';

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

const DAY_MS = 86_400_000;
const BASE_TS = 1_735_000_000_000;

const VAULT_UNLOCKED: VaultStatus = {
  configured: true,
  locked: false,
  autoLockSeconds: 900,
  dpapiEnabled: true,
  sdkEnabled: true,
};

const SAMPLE_HOLDINGS: AssetHolding[] = [
  {
    providerId: 'binance',
    accountId: 'bn-main',
    tradeMode: 'REAL',
    assetClass: 'crypto_spot',
    symbol: 'BTCUSDT',
    underlying: 'BTC',
    quantity: 2,
    freeQty: 2,
    lockedQty: 0,
    avgEntryPrice: 60000,
    marketPrice: 65000,
    marketValue: 130000,
    unrealizedPnl: 10000,
    unrealizedPnlPct: 8.33,
    allocationPct: 65,
    currency: 'USD',
    extra: { change24hPct: 2.5 },
  },
  {
    providerId: 'binance-futures',
    accountId: 'bn-fut-1',
    tradeMode: 'REAL',
    assetClass: 'crypto_futures',
    symbol: 'ETHUSDT',
    underlying: 'ETH',
    quantity: 10,
    freeQty: 10,
    lockedQty: 0,
    avgEntryPrice: 3200,
    marketPrice: 3000,
    marketValue: 30000,
    unrealizedPnl: -2000,
    unrealizedPnlPct: -6.25,
    allocationPct: 15,
    currency: 'USD',
    extra: {
      side: 'LONG',
      leverage: 10,
      marginMode: 'isolated',
      liquidationPrice: 2880, // 4% away -> AT RISK (<= 10%)
      notionalExposure: 30000,
      roePct: -62.5,
    },
  },
  {
    providerId: 'okx',
    accountId: 'okx-fut-1',
    tradeMode: 'DEMO',
    assetClass: 'crypto_futures',
    symbol: 'SOLUSDT',
    underlying: 'SOL',
    quantity: 50,
    freeQty: 50,
    lockedQty: 0,
    avgEntryPrice: 150,
    marketPrice: 160,
    marketValue: 8000,
    unrealizedPnl: 500,
    unrealizedPnlPct: 6.67,
    allocationPct: 4,
    currency: 'USD',
    extra: {
      side: 'SHORT',
      leverage: 3,
      marginMode: 'cross',
      liquidationPrice: 230, // 43.75% away -> SAFE (> 10%)
      notionalExposure: 8000,
      roePct: 20,
    },
  },
];

const HOLDINGS_RESPONSE: PortfolioHoldingsResponse = {
  reportingCurrency: 'USD',
  asOfMs: BASE_TS,
  holdings: SAMPLE_HOLDINGS,
  count: SAMPLE_HOLDINGS.length,
  realTotalEquity: 160000,
  virtualTotalEquity: 8000,
  realTotalExposure: 160000,
  virtualTotalExposure: 8000,
  degradedAccounts: [],
};

describe('Issue #101 — Portfolio Pro UX', () => {
  beforeAll(() => {
    if (!Element.prototype.getAnimations) {
      Element.prototype.getAnimations = () => [];
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  describe('1. PortfolioNavChart (REAL vs PAPER + Finite Guards)', () => {
    it('strictly separates REAL and PAPER books, filters timeframes, and emits 0 NaN/Infinity SVG coordinates', async () => {
      const user = userEvent.setup();
      const snapshots: PortfolioHistorySnapshot[] = [
        {
          asOfMs: BASE_TS - 120 * DAY_MS,
          realNetWorth: 10000,
          virtualNetWorth: 50000,
        },
        {
          asOfMs: BASE_TS - 10 * DAY_MS,
          realNetWorth: 15000,
          virtualNetWorth: 80000,
        },
        {
          asOfMs: BASE_TS - 2 * DAY_MS,
          realNetWorth: 12000, // -20% drawdown from 15000
          virtualNetWorth: 92000,
        },
        {
          asOfMs: BASE_TS,
          realNetWorth: 13500,
          virtualNetWorth: 95000,
        },
        // Poisoned non-finite snapshots that must be filtered out safely
        {
          asOfMs: BASE_TS + DAY_MS,
          realNetWorth: Number.NaN,
          virtualNetWorth: Number.POSITIVE_INFINITY,
        },
        {
          asOfMs: Number.NaN,
          realNetWorth: 999999,
          virtualNetWorth: 999999,
        },
      ];

      render(
        <PortfolioNavChart
          snapshots={snapshots}
          currency="USD"
        />,
      );

      // Default mode is REAL, default timeframe is 30D (3 valid points: -10d, -2d, 0d)
      expect(screen.getByTestId('nav-latest-value')).toHaveTextContent('$13,500.00');
      expect(screen.getByTestId('nav-max-drawdown')).toHaveTextContent('-20.00%');

      const equitySvg = screen.getByTestId('nav-equity-svg');
      const drawdownSvg = screen.getByTestId('nav-drawdown-svg');
      expect(equitySvg.innerHTML).not.toMatch(/NaN|Infinity/i);
      expect(drawdownSvg.innerHTML).not.toMatch(/NaN|Infinity/i);

      // Switch to PAPER book -> strictly shows virtualNetWorth ($95,000.00), never REAL
      await user.click(screen.getByTestId('nav-mode-paper'));
      expect(screen.getByTestId('nav-latest-value')).toHaveTextContent('$95,000.00');
      expect(screen.getByTestId('nav-equity-svg').innerHTML).not.toMatch(
        /NaN|Infinity/i,
      );

      // Switch timeframe to ALL -> includes the 120-day-old point (4 snapshots)
      await user.click(screen.getByTestId('nav-tf-ALL'));
      expect(screen.getByText('4 snapshots')).toBeInTheDocument();

      // Switch timeframe to 7D -> only -2d and 0d (2 snapshots)
      await user.click(screen.getByTestId('nav-tf-7D'));
      expect(screen.getByText('2 snapshots')).toBeInTheDocument();
    });

    it('renders clean empty state when all snapshots are invalid or empty', () => {
      render(
        <PortfolioNavChart
          snapshots={[
            { asOfMs: BASE_TS, realNetWorth: Number.NaN, virtualNetWorth: Number.NEGATIVE_INFINITY },
          ]}
          currency="USD"
        />,
      );

      expect(screen.getByTestId('nav-chart-empty')).toBeInTheDocument();
      expect(screen.queryByTestId('nav-equity-svg')).not.toBeInTheDocument();
    });
  });

  describe('2. Per-Position Quick Close (50% / 100%, reduceOnly: true) & Liquidation Badge', () => {
    it('closes 50% and 100% via HeroUI confirmation modal with reduceOnly: true', async () => {
      const user = userEvent.setup();
      const onClosed = vi.fn();
      mockedApi.closePosition.mockResolvedValue({ status: 'submitted' });

      render(
        <PortfolioHoldingsPanel
          currency="USD"
          holdingsResponse={HOLDINGS_RESPONSE}
          allocationResponse={null}
          selectedBroker={null}
          onClearBroker={vi.fn()}
          onPositionClosed={onClosed}
        />,
      );

      // Click Close 50% on BTCUSDT (qty 2 -> closes 1)
      await user.click(screen.getByTestId('close-50-BTCUSDT'));

      const dialogDetails = await screen.findByTestId('quick-close-dialog-details');
      expect(dialogDetails).toHaveTextContent('reduceOnly: true');
      expect(dialogDetails).toHaveTextContent('SELL 1 BTCUSDT');

      await user.click(screen.getByRole('button', { name: 'Confirm Close 50%' }));

      await waitFor(() => {
        expect(mockedApi.closePosition).toHaveBeenCalledWith(
          expect.objectContaining({
            accountKey: 'binance:bn-main',
            symbol: 'BTCUSDT',
            side: 'SELL',
            quantity: 1,
            expectedTradeMode: 'LIVE',
            reduceOnly: true,
          }),
        );
      });
      expect(onClosed).toHaveBeenCalledTimes(1);

      // Switch to Crypto Futures tab to verify SHORT Close 100% -> side BUY & Liquidation Warning Badge
      await user.click(screen.getByRole('tab', { name: /Crypto Futures/i }));

      // ETHUSDT has liquidationPrice 2880 vs mark 3000 (4.0% <= 10%) -> danger badge shown
      expect(screen.getByTestId('liq-warning-ETHUSDT')).toHaveTextContent('Liq Risk (4.0%)');
      // SOLUSDT has liquidationPrice 230 vs mark 160 (43.8% > 10%) -> no danger badge
      expect(screen.queryByTestId('liq-warning-SOLUSDT')).not.toBeInTheDocument();

      // Close 100% on SHORT SOLUSDT (qty 50 -> BUY 50, expectedTradeMode DEMO, reduceOnly true)
      await user.click(screen.getByTestId('close-100-SOLUSDT'));
      await user.click(screen.getByRole('button', { name: 'Confirm Close 100%' }));

      await waitFor(() => {
        expect(mockedApi.closePosition).toHaveBeenCalledWith(
          expect.objectContaining({
            accountKey: 'okx:okx-fut-1',
            symbol: 'SOLUSDT',
            side: 'BUY',
            quantity: 50,
            expectedTradeMode: 'DEMO',
            reduceOnly: true,
          }),
        );
      });
    });

    it('gracefully handles 404/405/errors from closePosition without crashing', async () => {
      const user = userEvent.setup();
      mockedApi.closePosition.mockRejectedValue(new Error('405 Method Not Allowed'));

      render(
        <PortfolioHoldingsPanel
          currency="USD"
          holdingsResponse={HOLDINGS_RESPONSE}
          allocationResponse={null}
          selectedBroker={null}
          onClearBroker={vi.fn()}
        />,
      );

      await user.click(screen.getByTestId('close-50-BTCUSDT'));
      await user.click(screen.getByRole('button', { name: 'Confirm Close 50%' }));

      expect(await screen.findByText(/405 Method Not Allowed/i)).toBeInTheDocument();
    });
  });

  describe('3. Client-side CSV Export (Formula-Injection Safe)', () => {
    it('escapes commas, quotes, and neutralizes spreadsheet formula injection', () => {
      expect(escapeCsvCell('=HYPERLINK("http://evil")')).toBe(
        `"'=HYPERLINK(""http://evil"")"`,
      );
      expect(escapeCsvCell('+1+1')).toBe(`'+1+1`);
      expect(escapeCsvCell('-cmd|/C calc')).toBe(`'-cmd|/C calc`);
      expect(escapeCsvCell('@SUM(A1:A2)')).toBe(`'@SUM(A1:A2)`);
      expect(escapeCsvCell(-250.5)).toBe('-250.5');

      const csv = buildHoldingsCsv([
        {
          ...SAMPLE_HOLDINGS[0],
          symbol: '=EVIL,SYM',
        },
      ]);
      expect(csv).toContain(`"'=EVIL,SYM"`);
      expect(csv).toContain('Trade Mode,Provider,Account');
    });

    it('downloads filtered holdings CSV when clicking Export CSV', async () => {
      const user = userEvent.setup();
      const createObjectURL = vi
        .spyOn(URL, 'createObjectURL')
        .mockReturnValue('blob:mock-csv');
      const revokeObjectURL = vi
        .spyOn(URL, 'revokeObjectURL')
        .mockImplementation(() => {});
      const clickSpy = vi
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(() => {});

      render(
        <PortfolioHoldingsPanel
          currency="USD"
          holdingsResponse={HOLDINGS_RESPONSE}
          allocationResponse={null}
          selectedBroker={null}
          onClearBroker={vi.fn()}
        />,
      );

      await user.click(screen.getByTestId('export-holdings-csv-btn'));

      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-csv');
    });
  });

  describe('4. Broker Health & Ping Badges in PortfolioDashboard', () => {
    it('renders status, last synced timestamp, and latency pill per broker', async () => {
      const user = userEvent.setup();
      mockedApi.testConnection.mockResolvedValue({
        ok: true,
        providerId: 'alpaca',
        accountId: 'alpaca-live-1',
        status: 'connected',
        latencyMs: 42,
      });

      const connections: ConnectionRecord[] = [
        {
          providerId: 'alpaca',
          accountId: 'alpaca-live-1',
          label: 'Alpaca US',
          tradeMode: 'real',
          status: 'connected',
          apiKeyPreview: 'PK...1234',
          permissions: ['read', 'trade'],
          capabilities: ['balances', 'positions'],
        },
        {
          providerId: 'binance-futures',
          accountId: 'bn-1',
          label: 'Binance Fut',
          tradeMode: 'real',
          status: 'connected',
          apiKeyPreview: 'BN...9999',
          permissions: ['read'],
          capabilities: ['balances'],
        },
      ];

      const summary: PortfolioSummaryResponse = {
        reportingCurrency: 'USD',
        fallbackMode: false,
        realSummary: {
          netWorth: 50000,
          balance: 49000,
          equity: 50000,
          freeMargin: 40000,
          unrealizedPnl: 1000,
          accountCount: 2,
        },
        virtualSummary: {
          netWorth: 0,
          balance: 0,
          equity: 0,
          freeMargin: 0,
          unrealizedPnl: 0,
          accountCount: 0,
        },
        accounts: [],
        degradedAccounts: [],
        crossProviderExposure: [],
        asOfMs: BASE_TS,
      };

      render(
        <PortfolioDashboard
          currency="USD"
          onCurrencyChange={vi.fn()}
          summary={summary}
          connections={connections}
          vaultLocked={false}
          loading={false}
          onRefresh={vi.fn()}
        />,
      );

      const strip = screen.getByTestId('broker-health-strip');
      for (const id of ['okx', 'bybit', 'binance', 'vn-dnse', 'mt5', 'alpaca']) {
        expect(within(strip).getByTestId(`broker-health-${id}`)).toBeInTheDocument();
      }
      expect(screen.getByTestId('broker-last-synced')).toHaveTextContent('UTC');
      expect(screen.getByTestId('broker-health-alpaca')).toHaveTextContent('Connected');

      // Click Test on Alpaca US -> updates latency pill to 42ms
      await user.click(screen.getByRole('button', { name: 'Test Alpaca US' }));
      await waitFor(() => {
        expect(screen.getByTestId('broker-ping-alpaca')).toHaveTextContent('42ms');
      });
    });
  });

  describe('5. .ztvault Export & Import Controls in VaultStatusBar (0 localStorage writes)', () => {
    it('exports encrypted .ztvault backup with passphrase validation and 0 localStorage writes', async () => {
      const user = userEvent.setup();
      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
      const createObjectURL = vi
        .spyOn(URL, 'createObjectURL')
        .mockReturnValue('blob:mock-vault');
      const revokeObjectURL = vi
        .spyOn(URL, 'revokeObjectURL')
        .mockImplementation(() => {});
      const clickSpy = vi
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(() => {});

      mockedApi.exportVaultBackup.mockResolvedValue({
        format: 'ztvault-v1',
        backupBase64: btoa('encrypted-ztvault-binary-payload'),
        bytes: 32,
      });

      render(
        <VaultStatusBar
          vaultStatus={VAULT_UNLOCKED}
          onVaultChanged={vi.fn()}
        />,
      );

      await user.click(screen.getByTestId('vault-export-open-btn'));

      // Short passphrase rejected
      const exportInput = screen.getByLabelText('Export backup passphrase');
      await user.type(exportInput, 'short');
      await user.click(screen.getByTestId('vault-export-confirm-btn'));
      expect(
        await screen.findByText(/at least 8 characters/i),
      ).toBeInTheDocument();
      expect(mockedApi.exportVaultBackup).not.toHaveBeenCalled();

      // Valid passphrase -> calls POST /api/vault/export & downloads file
      await user.clear(exportInput);
      await user.type(exportInput, 'super-secret-passphrase');
      await user.click(screen.getByTestId('vault-export-confirm-btn'));

      await waitFor(() => {
        expect(mockedApi.exportVaultBackup).toHaveBeenCalledWith(
          'super-secret-passphrase',
        );
      });
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-vault');
      expect(screen.getByTestId('vault-backup-notice')).toHaveTextContent('32 bytes');
      expect(setItemSpy).not.toHaveBeenCalled();
      expect(window.localStorage.length).toBe(0);
    });

    it('imports encrypted .ztvault backup with passphrase and 0 localStorage writes', async () => {
      const user = userEvent.setup();
      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
      const onVaultChanged = vi.fn();

      mockedApi.importVaultBackup.mockResolvedValue({
        ...VAULT_UNLOCKED,
        imported: 3,
      });

      render(
        <VaultStatusBar
          vaultStatus={VAULT_UNLOCKED}
          onVaultChanged={onVaultChanged}
        />,
      );

      await user.click(screen.getByTestId('vault-import-open-btn'));

      const sampleB64 = btoa('encrypted-ztvault-payload-123456');
      await user.type(
        screen.getByPlaceholderText(/Paste base64 \.ztvault payload/i),
        sampleB64,
      );
      await user.type(
        screen.getByLabelText('Import backup passphrase'),
        'restore-passphrase-123',
      );
      await user.click(screen.getByTestId('vault-import-confirm-btn'));

      await waitFor(() => {
        expect(mockedApi.importVaultBackup).toHaveBeenCalledWith({
          passphrase: 'restore-passphrase-123',
          backupBase64: sampleB64,
        });
      });

      expect(onVaultChanged).toHaveBeenCalledWith(
        expect.objectContaining({ imported: 3, locked: false }),
      );
      expect(screen.getByTestId('vault-backup-notice')).toHaveTextContent(
        'Imported 3 encrypted broker credential(s)',
      );
      expect(setItemSpy).not.toHaveBeenCalled();
      expect(window.localStorage.length).toBe(0);
    });
  });
});
