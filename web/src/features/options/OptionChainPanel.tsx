import { useMemo, useState } from 'react';

import { Alert, Button, Card, Chip, Tabs } from '../../shared/ui/index.ts';
import type { OptionChainRow, OptionChainSnapshot, PortfolioGreeksSummary } from './types.ts';

export interface OptionChainPanelProps {
  chain: OptionChainSnapshot;
  portfolioSummary?: PortfolioGreeksSummary | null;
  onRefresh?: () => void;
  isRefreshing?: boolean;
}

function fmtNum(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) {
    return '0.00';
  }
  const normalized = Object.is(value, -0) ? 0 : value;

  return normalized.toFixed(decimals);
}

function fmtPct(value: number): string {
  if (!Number.isFinite(value)) {
    return '0.0%';
  }

  return `${(value * 100).toFixed(1)}%`;
}

function formatMoney(value: number): string {
  if (!Number.isFinite(value)) {
    return '$0.00';
  }
  const normalized = Object.is(value, -0) ? 0 : value;

  return `$${normalized.toFixed(2)}`;
}

export function OptionChainPanel({
  chain,
  portfolioSummary,
  onRefresh,
  isRefreshing = false,
}: OptionChainPanelProps) {
  const [selectedExpiry, setSelectedExpiry] = useState<string>(chain.expiries[0] ?? '');
  const activeExpiry = chain.expiries.includes(selectedExpiry)
    ? selectedExpiry
    : (chain.expiries[0] ?? '');

  const rows: OptionChainRow[] = useMemo(
    () => (activeExpiry ? chain.chains[activeExpiry] ?? [] : []),
    [chain.chains, activeExpiry],
  );

  const tabItems = useMemo(
    () =>
      chain.expiries.map((exp) => ({
        id: exp,
        label: exp,
      })),
    [chain.expiries],
  );

  return (
    <div
      className="flex flex-col gap-4"
      data-testid="option-chain-panel"
    >
      {portfolioSummary && (
        <Card
          title={`Portfolio Net Greeks — ${portfolioSummary.underlying}`}
          description={`${portfolioSummary.positionCount} option leg(s) · Mark Value ${formatMoney(portfolioSummary.netValue)}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
              <div>
                <div className="text-xs uppercase opacity-70">Net Delta</div>
                <div
                  className="font-mono text-sm font-semibold"
                  data-testid="net-delta"
                >
                  {fmtNum(portfolioSummary.netDelta, 2)}
                </div>
              </div>
              <div>
                <div className="text-xs uppercase opacity-70">Net Gamma</div>
                <div
                  className="font-mono text-sm font-semibold"
                  data-testid="net-gamma"
                >
                  {fmtNum(portfolioSummary.netGamma, 4)}
                </div>
              </div>
              <div>
                <div className="text-xs uppercase opacity-70">Net Theta / d</div>
                <div
                  className="font-mono text-sm font-semibold"
                  data-testid="net-theta"
                >
                  {fmtNum(portfolioSummary.netTheta, 2)}
                </div>
              </div>
              <div>
                <div className="text-xs uppercase opacity-70">Net Vega / 1%</div>
                <div
                  className="font-mono text-sm font-semibold"
                  data-testid="net-vega"
                >
                  {fmtNum(portfolioSummary.netVega, 2)}
                </div>
              </div>
              <div>
                <div className="text-xs uppercase opacity-70">Net Rho / 1%</div>
                <div
                  className="font-mono text-sm font-semibold"
                  data-testid="net-rho"
                >
                  {fmtNum(portfolioSummary.netRho, 2)}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {portfolioSummary.hasNakedShort ? (
                <Chip color="danger">Naked Short Risk</Chip>
              ) : (
                <Chip color="success">Defined Risk</Chip>
              )}
            </div>
          </div>

          {portfolioSummary.hasNakedShort && portfolioSummary.nakedShortWarnings.length > 0 && (
            <div className="mt-3">
              <Alert
                status="danger"
                title="Unbounded naked short option exposure detected"
              >
                <ul className="list-disc pl-4 text-xs">
                  {portfolioSummary.nakedShortWarnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </Alert>
            </div>
          )}
        </Card>
      )}

      <Card
        title={`${chain.underlying} Option Chain`}
        description={`Spot ${formatMoney(chain.spot)} · Rate ${fmtPct(chain.rate)} · Div ${fmtPct(chain.dividendYield)} · Valued ${chain.valuationDate}`}
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {tabItems.length > 0 && (
            <Tabs
              label="Option expiration dates"
              value={activeExpiry}
              onChange={setSelectedExpiry}
              items={tabItems}
            />
          )}
          {onRefresh && (
            <Button
              size="sm"
              variant="secondary"
              isDisabled={isRefreshing}
              onPress={onRefresh}
            >
              {isRefreshing ? 'Refreshing...' : 'Refresh Chain'}
            </Button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table
            className="w-full border-collapse text-right font-mono text-xs"
            data-testid="option-chain-table"
          >
            <thead>
              <tr className="border-b opacity-80">
                <th
                  className="py-2 pr-2 text-center"
                  colSpan={7}
                >
                  CALLS
                </th>
                <th className="px-3 py-2 text-center">STRIKE</th>
                <th
                  className="py-2 pl-2 text-center"
                  colSpan={7}
                >
                  PUTS
                </th>
              </tr>
              <tr className="border-b text-[11px] uppercase opacity-70">
                <th className="px-1.5 py-1.5">Bid</th>
                <th className="px-1.5 py-1.5">Ask</th>
                <th className="px-1.5 py-1.5">IV</th>
                <th className="px-1.5 py-1.5">Delta</th>
                <th className="px-1.5 py-1.5">Gamma</th>
                <th className="px-1.5 py-1.5">Theta</th>
                <th className="px-1.5 py-1.5">Vega</th>
                <th className="px-3 py-1.5 text-center">Strike</th>
                <th className="px-1.5 py-1.5">Bid</th>
                <th className="px-1.5 py-1.5">Ask</th>
                <th className="px-1.5 py-1.5">IV</th>
                <th className="px-1.5 py-1.5">Delta</th>
                <th className="px-1.5 py-1.5">Gamma</th>
                <th className="px-1.5 py-1.5">Theta</th>
                <th className="px-1.5 py-1.5">Vega</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const isAtm =
                  chain.spot > 0 && Math.abs(row.strike - chain.spot) / chain.spot < 0.015;

                return (
                  <tr
                    key={`${activeExpiry}-${row.strike}`}
                    className={`border-b border-black/10 ${isAtm ? 'font-semibold' : ''}`}
                    data-testid={`strike-row-${row.strike}`}
                  >
                    <td className="px-1.5 py-1.5">{fmtNum(row.call.bid, 2)}</td>
                    <td className="px-1.5 py-1.5">{fmtNum(row.call.ask, 2)}</td>
                    <td className="px-1.5 py-1.5">{fmtPct(row.call.greeks.impliedVol)}</td>
                    <td className="px-1.5 py-1.5">{fmtNum(row.call.greeks.delta, 3)}</td>
                    <td className="px-1.5 py-1.5">{fmtNum(row.call.greeks.gamma, 4)}</td>
                    <td className="px-1.5 py-1.5">{fmtNum(row.call.greeks.theta, 3)}</td>
                    <td className="px-1.5 py-1.5">{fmtNum(row.call.greeks.vega, 3)}</td>
                    <td className="px-3 py-1.5 text-center font-semibold">
                      {fmtNum(row.strike, 2)}
                    </td>
                    <td className="px-1.5 py-1.5">{fmtNum(row.put.bid, 2)}</td>
                    <td className="px-1.5 py-1.5">{fmtNum(row.put.ask, 2)}</td>
                    <td className="px-1.5 py-1.5">{fmtPct(row.put.greeks.impliedVol)}</td>
                    <td className="px-1.5 py-1.5">{fmtNum(row.put.greeks.delta, 3)}</td>
                    <td className="px-1.5 py-1.5">{fmtNum(row.put.greeks.gamma, 4)}</td>
                    <td className="px-1.5 py-1.5">{fmtNum(row.put.greeks.theta, 3)}</td>
                    <td className="px-1.5 py-1.5">{fmtNum(row.put.greeks.vega, 3)}</td>
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td
                    className="py-6 text-center opacity-70"
                    colSpan={15}
                  >
                    No option contracts available for this expiration.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
