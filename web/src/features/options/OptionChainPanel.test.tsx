import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { OptionChainPanel } from './OptionChainPanel.tsx';
import type { OptionChainRow, OptionChainSnapshot, PortfolioGreeksSummary } from './types.ts';

function makeRow(expiry: string, strike: number, callBid: number, putBid: number): OptionChainRow {
  return {
    strike,
    call: {
      spec: {
        underlying: 'SPY',
        expiryDate: expiry,
        strike,
        right: 'CALL',
        exerciseStyle: 'EUROPEAN',
        contractMultiplier: 100,
      },
      bid: callBid,
      ask: callBid + 0.2,
      mid: callBid + 0.1,
      last: callBid + 0.1,
      volume: 120,
      openInterest: 1500,
      greeks: {
        price: callBid + 0.1,
        delta: 0.52,
        gamma: 0.0185,
        theta: -0.095,
        vega: 0.42,
        rho: 0.18,
        impliedVol: 0.22,
      },
    },
    put: {
      spec: {
        underlying: 'SPY',
        expiryDate: expiry,
        strike,
        right: 'PUT',
        exerciseStyle: 'EUROPEAN',
        contractMultiplier: 100,
      },
      bid: putBid,
      ask: putBid + 0.2,
      mid: putBid + 0.1,
      last: putBid + 0.1,
      volume: 95,
      openInterest: 1100,
      greeks: {
        price: putBid + 0.1,
        delta: -0.48,
        gamma: 0.0185,
        theta: -0.088,
        vega: 0.42,
        rho: -0.15,
        impliedVol: 0.23,
      },
    },
  };
}

function makeChainFixture(): OptionChainSnapshot {
  const exp1 = '2027-01-15';
  const exp2 = '2027-02-19';

  return {
    underlying: 'SPY',
    spot: 580.0,
    rate: 0.04,
    dividendYield: 0.013,
    valuationDate: '2026-12-23',
    expiries: [exp1, exp2],
    chains: {
      [exp1]: [makeRow(exp1, 575, 14.5, 9.2), makeRow(exp1, 580, 11.1, 10.8)],
      [exp2]: [makeRow(exp2, 570, 24.3, 12.1), makeRow(exp2, 585, 16.4, 19.6)],
    },
  };
}

beforeAll(() => {
  if (typeof Element !== 'undefined' && typeof Element.prototype.getAnimations !== 'function') {
    Element.prototype.getAnimations = () => [];
  }
});

afterEach(() => {
  cleanup();
});

describe('OptionChainPanel', () => {
  it('renders strike ladder, switches expiry tabs, and emits zero NaN/Infinity', async () => {
    const user = userEvent.setup();
    const chain = makeChainFixture();

    const { container } = render(<OptionChainPanel chain={chain} />);

    expect(screen.getByText('SPY Option Chain')).toBeInTheDocument();
    expect(screen.getByTestId('strike-row-575')).toBeInTheDocument();
    expect(screen.getByTestId('strike-row-580')).toBeInTheDocument();

    // Switch to second expiry tab
    const tab2 = screen.getByRole('tab', { name: '2027-02-19' });
    await user.click(tab2);

    expect(screen.getByTestId('strike-row-570')).toBeInTheDocument();
    expect(screen.getByTestId('strike-row-585')).toBeInTheDocument();
    expect(screen.queryByTestId('strike-row-575')).not.toBeInTheDocument();

    // Verify finite numeric output
    expect(container.textContent).not.toMatch(/NaN|Infinity/);
  });

  it('displays Portfolio Net Greeks summary and naked-short danger warning badge', () => {
    const chain = makeChainFixture();
    const summary: PortfolioGreeksSummary = {
      underlying: 'SPY',
      netDelta: -12.5,
      netGamma: -3.25,
      netTheta: 42.15,
      netVega: -88.4,
      netRho: -10.2,
      netValue: -2150.0,
      positionCount: 2,
      hasNakedShort: true,
      nakedShortWarnings: [
        'Naked short CALL on SPY 2027-01-15 K=580 (qty=1): unbounded upside loss exposure.',
      ],
    };

    const { container } = render(
      <OptionChainPanel
        chain={chain}
        portfolioSummary={summary}
      />,
    );

    expect(screen.getByText(/Portfolio Net Greeks — SPY/)).toBeInTheDocument();
    expect(screen.getByTestId('net-delta')).toHaveTextContent('-12.50');
    expect(screen.getByTestId('net-gamma')).toHaveTextContent('-3.2500');
    expect(screen.getByTestId('net-theta')).toHaveTextContent('42.15');
    expect(screen.getByTestId('net-vega')).toHaveTextContent('-88.40');
    expect(screen.getByTestId('net-rho')).toHaveTextContent('-10.20');
    expect(screen.getByText('Naked Short Risk')).toBeInTheDocument();

    const alert = screen.getByRole('alert');
    expect(within(alert).getByText(/unbounded upside loss exposure/i)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/NaN|Infinity/);
  });
});
