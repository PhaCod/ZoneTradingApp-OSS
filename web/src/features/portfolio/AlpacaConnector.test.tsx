import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ALPACA_SOURCE,
  formatSymbolId,
  marketSourceLabel,
  parseSymbolId,
} from '../market-data/source.ts';
import { AddConnectionWizard } from './AddConnectionWizard.tsx';
import * as api from './api.ts';
import { PortfolioHoldingsPanel } from './PortfolioHoldingsPanel.tsx';
import type { AssetHolding, PortfolioHoldingsResponse } from './types.ts';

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

describe('Issue #76 — Alpaca US Equities & ETFs Connector UI', () => {
  beforeAll(() => {
    if (!Element.prototype.getAnimations) {
      Element.prototype.getAnimations = () => [];
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.preflightConnection.mockResolvedValue({
      ok: true,
      providerId: 'alpaca',
      classification: 'trade_enabled',
      canRead: true,
      canTrade: true,
      canWithdraw: false,
      ipRestricted: false,
    });
    mockedApi.createConnection.mockResolvedValue({
      providerId: 'alpaca',
      accountId: 'alpaca-demo',
      label: 'Alpaca Paper',
      tradeMode: 'demo',
      status: 'Connected',
      apiKeyPreview: 'PK_...99',
      permissions: ['read', 'trade'],
      capabilities: [],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('registers alpaca market source label and parses canonical alpaca:stock:VNM', () => {
    expect(ALPACA_SOURCE).toBe('alpaca');
    expect(marketSourceLabel('alpaca')).toBe('Alpaca US Equities');
    expect(formatSymbolId('alpaca', 'stock:VNM')).toBe('alpaca:stock:VNM');
    expect(parseSymbolId('alpaca:stock:VNM', ['alpaca'])).toEqual({
      source: 'alpaca',
      code: 'stock:VNM',
    });
  });

  it('supports Alpaca Paper and Live URL selection in AddConnectionWizard and submits credentials', async () => {
    const user = userEvent.setup();
    const onConnected = vi.fn();
    const onClose = vi.fn();

    render(
      <AddConnectionWizard
        vaultLocked={false}
        onClose={onClose}
        onConnected={onConnected}
      />,
    );

    // Step 1: Select Alpaca US Equities & ETFs
    await user.click(screen.getByRole('button', { name: /Alpaca US Equities/i }));
    await user.click(
      screen.getByRole('button', { name: /Continue to Purpose & Safety/i }),
    );

    // Step 2: Verify both Paper and Live Alpaca URLs are shown
    expect(screen.getByText(/https:\/\/paper-api\.alpaca\.markets/i)).toBeInTheDocument();
    expect(screen.getByText(/https:\/\/api\.alpaca\.markets/i)).toBeInTheDocument();

    // Switch to Live then back to Paper
    await user.click(screen.getByRole('button', { name: /Live Brokerage/i }));
    expect(screen.getByText(/Live Capital Warning/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Paper Trading/i }));

    await user.click(
      screen.getByRole('button', { name: /Continue to Credentials/i }),
    );

    // Step 3: Passphrase is hidden for Alpaca, endpoint chip is visible
    expect(screen.getByText('https://paper-api.alpaca.markets')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Passphrase/i)).not.toBeInTheDocument();

    await user.type(screen.getByPlaceholderText(/APCA-API-KEY-ID/i), 'PK_TEST_123');
    await user.type(screen.getByPlaceholderText(/APCA-API-SECRET-KEY/i), 'SK_TEST_456');
    await user.click(screen.getByRole('button', { name: /Verify & Connect/i }));

    await waitFor(() => {
      expect(mockedApi.createConnection).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'alpaca',
          testnet: true,
          metadata: { baseUrl: 'https://paper-api.alpaca.markets' },
        }),
      );
    });
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  it('displays alpaca:stock:VNM (US Equities) separately from dnse:stock:VNM (VN Stocks) with zero collision', async () => {
    const user = userEvent.setup();
    const holdings: AssetHolding[] = [
      {
        providerId: 'alpaca',
        accountId: 'alpaca-paper-01',
        tradeMode: 'DEMO',
        assetClass: 'us_stock',
        symbol: 'VNM',
        underlying: 'VNM',
        quantity: 12.5,
        freeQty: 12.5,
        lockedQty: 0,
        avgEntryPrice: 14.0,
        marketPrice: 14.25,
        marketValue: 178.125,
        unrealizedPnl: 3.125,
        unrealizedPnlPct: 1.79,
        allocationPct: 23.5,
        currency: 'USD',
        extra: {
          exchange: 'ARCA',
          canonicalId: 'alpaca:stock:VNM',
          assetClass: 'us_stock',
        },
      },
      {
        providerId: 'vn-dnse',
        accountId: 'dnse-real-01',
        tradeMode: 'REAL',
        assetClass: 'vn_stock',
        symbol: 'VNM',
        underlying: 'VNM',
        quantity: 200,
        freeQty: 200,
        lockedQty: 0,
        avgEntryPrice: 70000,
        marketPrice: 72500,
        marketValue: 14500000,
        unrealizedPnl: 500000,
        unrealizedPnlPct: 3.57,
        allocationPct: 76.5,
        currency: 'VND',
        extra: {
          sector: 'Consumer Staples',
          canonicalId: 'dnse:stock:VNM',
        },
      },
    ];

    const holdingsResponse: PortfolioHoldingsResponse = {
      reportingCurrency: 'USD',
      asOfMs: 1734800000000,
      holdings,
      count: 2,
      realTotalEquity: 580,
      virtualTotalEquity: 178.125,
      realTotalExposure: 580,
      virtualTotalExposure: 178.125,
      degradedAccounts: [],
    };

    render(
      <PortfolioHoldingsPanel
        currency="USD"
        holdingsResponse={holdingsResponse}
        allocationResponse={null}
        selectedBroker={null}
        onClearBroker={vi.fn()}
      />,
    );

    // Switch to US Equities tab -> shows Alpaca badge, canonical alpaca:stock:VNM, fractional qty 12.5000
    await user.click(screen.getByRole('tab', { name: /US Equities \(1\)/i }));
    expect(screen.getByText('Alpaca · ARCA')).toBeInTheDocument();
    expect(screen.getByText('alpaca:stock:VNM')).toBeInTheDocument();
    expect(screen.getByText('12.5000')).toBeInTheDocument();
    expect(screen.queryByText('vn-dnse')).not.toBeInTheDocument();

    // Switch to VN Stocks tab -> shows vn-dnse badge and 200 shares, not Alpaca
    await user.click(screen.getByRole('tab', { name: /Chứng khoán VN \(1\)/i }));
    expect(screen.getByText('vn-dnse')).toBeInTheDocument();
    expect(screen.queryByText('Alpaca · ARCA')).not.toBeInTheDocument();
  });
});
