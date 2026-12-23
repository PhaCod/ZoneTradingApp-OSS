import {
  AlertTriangle,
  CandlestickChart,
  Download,
  PieChart,
  Scale,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';

import { navigate } from '../../shared/navigation/navigation.ts';
import {
  Alert,
  Button,
  Card,
  Chip,
  ConfirmationDialog,
  Tabs,
} from '../../shared/ui/index.ts';
import {
  closePosition,
  runPortfolioBenchmarkRisk,
  runPortfolioRebalancePlan,
} from './api.ts';
import { buildHoldingsCsv, getLiquidationRisk } from './portfolioUtils.ts';
import type {
  AssetHolding,
  PortfolioAllocationResponse,
  PortfolioHoldingsResponse,
  ReportingCurrency,
} from './types.ts';

export interface SelectedBrokerFilter {
  providerId: string;
  accountId: string;
  label: string;
}

interface PortfolioHoldingsPanelProps {
  currency: ReportingCurrency;
  holdingsResponse: PortfolioHoldingsResponse | null;
  allocationResponse: PortfolioAllocationResponse | null;
  selectedBroker: SelectedBrokerFilter | null;
  onClearBroker: () => void;
  onPositionClosed?: () => void;
}

interface PendingQuickClose {
  holding: AssetHolding;
  closePct: 50 | 100;
  closeQty: number;
  side: 'BUY' | 'SELL';
  expectedTradeMode: 'PAPER' | 'DEMO' | 'LIVE';
}

function mapExpectedTradeMode(rawMode: string): 'PAPER' | 'DEMO' | 'LIVE' {
  const upper = rawMode.trim().toUpperCase();
  if (upper === 'REAL' || upper === 'LIVE') {
    return 'LIVE';
  }
  if (upper === 'DEMO') {
    return 'DEMO';
  }

  return 'PAPER';
}

function inferCloseSide(holding: AssetHolding): 'BUY' | 'SELL' {
  const sideRaw = String(holding.extra?.side ?? '').trim().toUpperCase();
  if (sideRaw === 'SHORT' || sideRaw === 'SELL' || holding.quantity < 0) {
    return 'BUY';
  }

  return 'SELL';
}

function fmtMoney(value: number, currency: ReportingCurrency | string): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  const isVnd = currency.toUpperCase() === 'VND';
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: isVnd ? 0 : 2,
    maximumFractionDigits: isVnd ? 0 : 2,
  }).format(value);

  return isVnd ? `${formatted} VND` : `$${formatted}`;
}

function fmtNum(value: unknown, digits = 2): string {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) {
    return '—';
  }

  return num.toFixed(digits);
}

function modeChipColor(mode: string): 'danger' | 'warning' | 'accent' {
  const upper = mode.toUpperCase();
  if (upper === 'REAL') {
    return 'danger';
  }
  if (upper === 'DEMO') {
    return 'warning';
  }

  return 'accent';
}

function chartSymbolForHolding(holding: AssetHolding): string {
  const pid = holding.providerId.trim().toLowerCase();
  if (pid === 'alpaca' || holding.assetClass === 'us_stock') {
    if (holding.symbol.toLowerCase().startsWith('alpaca:')) {
      return holding.symbol;
    }
    if (holding.symbol.toLowerCase().startsWith('stock:')) {
      return `alpaca:${holding.symbol}`;
    }

    return `alpaca:stock:${holding.symbol}`;
  }
  if (pid === 'okx' || pid === 'bybit') {
    if (holding.symbol.toLowerCase().startsWith(`${pid}:`)) {
      return holding.symbol;
    }
    if (/^(?:spot|futures):/i.test(holding.symbol)) {
      return `${pid}:${holding.symbol}`;
    }
    const market = holding.assetClass === 'crypto_futures' ? 'futures' : 'spot';

    return `${pid}:${market}:${holding.symbol}`;
  }
  if (holding.assetClass === 'crypto_spot' || holding.assetClass === 'crypto_futures') {
    if (holding.symbol.includes(':')) {
      return holding.symbol;
    }
    const sourcePrefix = pid === 'binance-futures' ? 'binance-futures' : 'binance';

    return `${sourcePrefix}:${holding.symbol}`;
  }

  return holding.symbol;
}

export function PortfolioHoldingsPanel({
  currency,
  holdingsResponse,
  allocationResponse,
  selectedBroker,
  onClearBroker,
  onPositionClosed,
}: PortfolioHoldingsPanelProps) {
  const [activeTab, setActiveTab] = useState('crypto_spot');
  const [quantBusy, setQuantBusy] = useState(false);
  const [quantFeedback, setQuantFeedback] = useState<{
    status: 'success' | 'warning' | 'danger';
    title: string;
    message: string;
  } | null>(null);
  const [pendingClose, setPendingClose] = useState<PendingQuickClose | null>(null);
  const [closingBusy, setClosingBusy] = useState(false);

  const filteredHoldings = useMemo(() => {
    const all = holdingsResponse?.holdings ?? [];
    if (!selectedBroker) {
      return all;
    }

    return all.filter(
      (h) =>
        h.providerId.toLowerCase() === selectedBroker.providerId.toLowerCase() &&
        h.accountId === selectedBroker.accountId,
    );
  }, [holdingsResponse?.holdings, selectedBroker]);

  const spotHoldings = useMemo(
    () =>
      filteredHoldings.filter(
        (h) => h.assetClass === 'crypto_spot' || h.assetClass === 'cash',
      ),
    [filteredHoldings],
  );
  const futuresHoldings = useMemo(
    () => filteredHoldings.filter((h) => h.assetClass === 'crypto_futures'),
    [filteredHoldings],
  );
  const vnStockHoldings = useMemo(
    () => filteredHoldings.filter((h) => h.assetClass === 'vn_stock'),
    [filteredHoldings],
  );
  const usStockHoldings = useMemo(
    () =>
      filteredHoldings.filter(
        (h) =>
          h.assetClass === 'us_stock' ||
          (h.providerId.toLowerCase() === 'alpaca' && h.assetClass !== 'cash'),
      ),
    [filteredHoldings],
  );
  const forexHoldings = useMemo(
    () =>
      filteredHoldings.filter(
        (h) =>
          h.assetClass === 'forex_cfd' &&
          h.providerId.toLowerCase() !== 'alpaca',
      ),
    [filteredHoldings],
  );

  const handleBenchmarkRisk = async () => {
    const investable = filteredHoldings.filter(
      (h) => h.assetClass !== 'cash' && h.marketValue > 0,
    );
    if (investable.length === 0) {
      setQuantFeedback({
        status: 'warning',
        title: 'Chưa có tài sản rủi ro để phân tích',
        message: 'Kết nối ít nhất 1 tài khoản có vị thế để chạy Benchmark Risk (VaR/CVaR).',
      });

      return;
    }
    setQuantBusy(true);
    setQuantFeedback(null);
    try {
      const total = investable.reduce((acc, h) => acc + h.marketValue, 0);
      const weights: Record<string, number> = {};
      for (const h of investable) {
        weights[h.symbol] = (weights[h.symbol] ?? 0) + h.marketValue / total;
      }
      const res = await runPortfolioBenchmarkRisk({
        symbols: Object.keys(weights),
        weights,
      });
      const var95 =
        typeof res.var95Pct === 'number'
          ? `${res.var95Pct.toFixed(2)}%`
          : typeof res.var95 === 'number'
            ? `${res.var95.toFixed(2)}%`
            : 'đã tính';
      setQuantFeedback({
        status: 'success',
        title: 'Phân tích Rủi ro Danh mục hoàn tất',
        message: `Đã đánh giá ${Object.keys(weights).length} tài sản (VaR 95%: ${var95}).`,
      });
    } catch (err) {
      setQuantFeedback({
        status: 'warning',
        title: 'Không thể chạy Benchmark Risk',
        message:
          err instanceof Error
            ? err.message
            : 'Lỗi khi gọi POST /api/quant/benchmark-risk.',
      });
    } finally {
      setQuantBusy(false);
    }
  };

  const handleRebalancePlan = async () => {
    const investable = filteredHoldings.filter(
      (h) => h.assetClass !== 'cash' && h.marketValue > 0,
    );
    if (investable.length === 0) {
      setQuantFeedback({
        status: 'warning',
        title: 'Chưa có tài sản để tái cân bằng',
        message: 'Cần ít nhất 1 tài sản đang nắm giữ để lập kế hoạch tái cân bằng.',
      });

      return;
    }
    setQuantBusy(true);
    setQuantFeedback(null);
    try {
      const uniqueSymbols = [...new Set(investable.map((h) => h.symbol))];
      const equalW = 1 / uniqueSymbols.length;
      const targetWeights: Record<string, number> = {};
      for (const sym of uniqueSymbols) {
        targetWeights[sym] = equalW;
      }
      const hasVnStock = investable.some((h) => h.assetClass === 'vn_stock');
      await runPortfolioRebalancePlan({
        holdings: investable.map((h) => ({
          symbol: h.symbol,
          quantity: h.quantity,
          price: h.marketPrice,
        })),
        targetWeights,
        lotSize: hasVnStock ? 100 : 1,
        supportsShort: false,
      });
      setQuantFeedback({
        status: 'success',
        title: 'Đã lập kế hoạch Tái cân bằng',
        message: `Đã tạo kế hoạch tái cân bằng đều cho ${uniqueSymbols.length} mã${hasVnStock ? ' (tôn trọng lô 100 VN-Stock, không bán khống)' : ''}.`,
      });
    } catch (err) {
      setQuantFeedback({
        status: 'warning',
        title: 'Không thể lập kế hoạch Tái cân bằng',
        message:
          err instanceof Error
            ? err.message
            : 'Lỗi khi gọi POST /api/quant/rebalance/plan.',
      });
    } finally {
      setQuantBusy(false);
    }
  };

  const openQuickClose = (holding: AssetHolding, closePct: 50 | 100) => {
    const absQty = Math.abs(holding.quantity);
    if (!Number.isFinite(absQty) || absQty <= 0) {
      return;
    }
    const rawQty = (absQty * closePct) / 100;
    const closeQty = Number(rawQty.toFixed(8));
    if (!Number.isFinite(closeQty) || closeQty <= 0) {
      return;
    }
    setPendingClose({
      holding,
      closePct,
      closeQty,
      side: inferCloseSide(holding),
      expectedTradeMode: mapExpectedTradeMode(holding.tradeMode),
    });
  };

  const handleConfirmQuickClose = async () => {
    if (!pendingClose) {
      return;
    }
    setClosingBusy(true);
    setQuantFeedback(null);
    const { holding, closePct, closeQty, side, expectedTradeMode } = pendingClose;
    try {
      await closePosition({
        accountKey: `${holding.providerId}:${holding.accountId}`,
        clientOrderId: `qclose-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        symbol: holding.symbol,
        side,
        quantity: closeQty,
        expectedTradeMode,
        reduceOnly: true,
      });
      setQuantFeedback({
        status: 'success',
        title: `Closed ${closePct}% of ${holding.symbol}`,
        message: `Submitted reduce-only ${side} order for ${closeQty} ${holding.symbol} on ${holding.providerId}.`,
      });
      setPendingClose(null);
      onPositionClosed?.();
    } catch (err) {
      setQuantFeedback({
        status: 'danger',
        title: `Unable to close ${holding.symbol}`,
        message:
          err instanceof Error
            ? err.message
            : 'Quick-close endpoint returned an error or is unavailable.',
      });
      setPendingClose(null);
    } finally {
      setClosingBusy(false);
    }
  };

  const handleExportCsv = () => {
    const csv = buildHoldingsCsv(filteredHoldings);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().slice(0, 10);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `portfolio-holdings-${stamp}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const renderQuickCloseButtons = (h: AssetHolding) => {
    if (h.assetClass === 'cash' || !Number.isFinite(h.quantity) || Math.abs(h.quantity) <= 0) {
      return null;
    }

    return (
      <>
        <Button
          size="sm"
          variant="outline"
          aria-label={`Close 50% ${h.symbol}`}
          data-testid={`close-50-${h.symbol}`}
          onPress={() => openQuickClose(h, 50)}
        >
          <span>Close 50%</span>
        </Button>
        <Button
          size="sm"
          variant="danger-soft"
          aria-label={`Close 100% ${h.symbol}`}
          data-testid={`close-100-${h.symbol}`}
          onPress={() => openQuickClose(h, 100)}
        >
          <span>Close 100%</span>
        </Button>
      </>
    );
  };

  const spotTab = (
    <div className="overflow-x-auto pt-3">
      <table
        className="w-full min-w-[700px] border-collapse text-left text-xs"
        aria-label="Crypto Spot holdings"
      >
        <thead>
          <tr className="border-b border-[var(--border)] text-[11px] text-[var(--muted)]">
            <th className="py-2 pr-3">Mode</th>
            <th className="py-2 pr-3">Coin / Mã</th>
            <th className="py-2 pr-3 text-right">Free / Locked</th>
            <th className="py-2 pr-3 text-right">Giá realtime</th>
            <th className="py-2 pr-3 text-right">Giá trị</th>
            <th className="py-2 pr-3 text-right">% Tỷ trọng</th>
            <th className="py-2 pr-3 text-right">24h %</th>
            <th className="py-2 pr-3 text-right">PnL</th>
            <th className="py-2 text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {spotHoldings.length === 0 ? (
            <tr>
              <td
                colSpan={9}
                className="py-6 text-center text-[var(--muted)]"
              >
                Chưa có tài sản Crypto Spot / Cash nào.
              </td>
            </tr>
          ) : (
            spotHoldings.map((h, idx) => (
              <tr
                key={`${h.providerId}-${h.accountId}-${h.symbol}-${idx}`}
                className="border-b border-[var(--border)]/50"
              >
                <td className="py-2 pr-3">
                  <Chip color={modeChipColor(h.tradeMode)}>{h.tradeMode}</Chip>
                </td>
                <td className="py-2 pr-3 font-semibold">
                  <div className="flex items-center gap-1.5">
                    <span>{h.symbol}</span>
                    <Chip color="default">{h.providerId}</Chip>
                  </div>
                </td>
                <td className="py-2 pr-3 text-right font-mono">
                  {fmtNum(h.freeQty, 4)} / {fmtNum(h.lockedQty, 4)}
                </td>
                <td className="py-2 pr-3 text-right font-mono">
                  {fmtMoney(h.marketPrice, h.currency)}
                </td>
                <td className="py-2 pr-3 text-right font-semibold">
                  {fmtMoney(h.marketValue, h.currency)}
                </td>
                <td className="py-2 pr-3 text-right">{fmtNum(h.allocationPct)}%</td>
                <td className="py-2 pr-3 text-right">
                  {h.extra.change24hPct !== undefined
                    ? `${fmtNum(h.extra.change24hPct)}%`
                    : '—'}
                </td>
                <td
                  className={`py-2 pr-3 text-right font-semibold ${
                    h.unrealizedPnl < 0 ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {fmtMoney(h.unrealizedPnl, h.currency)}
                </td>
                <td className="py-2 text-right">
                  {h.assetClass !== 'cash' && (
                    <div className="inline-flex flex-wrap items-center justify-end gap-1">
                      {renderQuickCloseButtons(h)}
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() =>
                          navigate(
                            `/chart?symbol=${encodeURIComponent(chartSymbolForHolding(h))}`,
                          )
                        }
                      >
                        <CandlestickChart size={13} aria-hidden="true" />
                        <span>Mở Chart</span>
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );

  const futuresTab = (
    <div className="overflow-x-auto pt-3">
      <table
        className="w-full min-w-[740px] border-collapse text-left text-xs"
        aria-label="Crypto Futures holdings"
      >
        <thead>
          <tr className="border-b border-[var(--border)] text-[11px] text-[var(--muted)]">
            <th className="py-2 pr-3">Mode</th>
            <th className="py-2 pr-3">Symbol</th>
            <th className="py-2 pr-3">Side / Lev</th>
            <th className="py-2 pr-3 text-right">Entry / Mark</th>
            <th className="py-2 pr-3 text-right">Liq Price</th>
            <th className="py-2 pr-3 text-right">Exposure (Notional)</th>
            <th className="py-2 pr-3 text-right">ROE %</th>
            <th className="py-2 pr-3 text-right">Funding</th>
            <th className="py-2 pr-3 text-right">Unrealized PnL</th>
            <th className="py-2 text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {futuresHoldings.length === 0 ? (
            <tr>
              <td
                colSpan={10}
                className="py-6 text-center text-[var(--muted)]"
              >
                Chưa có vị thế Crypto Futures nào đang mở.
              </td>
            </tr>
          ) : (
            futuresHoldings.map((h, idx) => {
              const liqRisk = getLiquidationRisk(h);

              return (
                <tr
                  key={`${h.providerId}-${h.accountId}-${h.symbol}-${idx}`}
                  className="border-b border-[var(--border)]/50"
                >
                  <td className="py-2 pr-3">
                    <Chip color={modeChipColor(h.tradeMode)}>{h.tradeMode}</Chip>
                  </td>
                  <td className="py-2 pr-3 font-semibold">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>{h.symbol}</span>
                      <Chip color="default">{h.providerId}</Chip>
                      {liqRisk.atRisk && liqRisk.distancePct !== null && (
                        <span data-testid={`liq-warning-${h.symbol}`}>
                          <Chip color="danger">
                            <AlertTriangle size={11} aria-hidden="true" />
                            <span>Liq Risk ({liqRisk.distancePct.toFixed(1)}%)</span>
                          </Chip>
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="py-2 pr-3">
                    {String(h.extra.side ?? 'LONG')} • {fmtNum(h.extra.leverage, 0)}x (
                    {String(h.extra.marginMode ?? 'cross')})
                  </td>
                  <td className="py-2 pr-3 text-right font-mono">
                    {fmtMoney(h.avgEntryPrice, h.currency)} /{' '}
                    {fmtMoney(h.marketPrice, h.currency)}
                  </td>
                  <td className="py-2 pr-3 text-right font-mono text-amber-400">
                    {h.extra.liquidationPrice
                      ? fmtNum(h.extra.liquidationPrice)
                      : '—'}
                  </td>
                  <td className="py-2 pr-3 text-right font-mono">
                    {fmtMoney(Number(h.extra.notionalExposure ?? 0), h.currency)}
                  </td>
                  <td className="py-2 pr-3 text-right">
                    {h.extra.roePct !== undefined ? `${fmtNum(h.extra.roePct)}%` : '—'}
                  </td>
                  <td className="py-2 pr-3 text-right">
                    {h.extra.fundingAccumulated !== undefined
                      ? fmtMoney(Number(h.extra.fundingAccumulated), h.currency)
                      : '—'}
                  </td>
                  <td
                    className={`py-2 pr-3 text-right font-semibold ${
                      h.unrealizedPnl < 0 ? 'text-rose-400' : 'text-emerald-400'
                    }`}
                  >
                    {fmtMoney(h.unrealizedPnl, h.currency)}
                  </td>
                  <td className="py-2 text-right">
                    <div className="inline-flex flex-wrap items-center justify-end gap-1">
                      {renderQuickCloseButtons(h)}
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() =>
                          navigate(
                            `/chart?symbol=${encodeURIComponent(chartSymbolForHolding(h))}`,
                          )
                        }
                      >
                        <CandlestickChart size={13} aria-hidden="true" />
                        <span>Mở Chart</span>
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );

  const vnStockTab = (
    <div className="overflow-x-auto pt-3">
      <table
        className="w-full min-w-[740px] border-collapse text-left text-xs"
        aria-label="VN-Stock holdings"
      >
        <thead>
          <tr className="border-b border-[var(--border)] text-[11px] text-[var(--muted)]">
            <th className="py-2 pr-3">Mode</th>
            <th className="py-2 pr-3">Mã CP</th>
            <th className="py-2 pr-3 text-right">Tổng / Khả dụng / T+2.5</th>
            <th className="py-2 pr-3 text-right">Giá vốn</th>
            <th className="py-2 pr-3 text-right">Giá TT (TC)</th>
            <th className="py-2 pr-3 text-right">Lãi/Lỗ</th>
            <th className="py-2 pr-3">Ngành</th>
            <th className="py-2 text-right">Chart</th>
          </tr>
        </thead>
        <tbody>
          {vnStockHoldings.length === 0 ? (
            <tr>
              <td
                colSpan={8}
                className="py-6 text-center text-[var(--muted)]"
              >
                Chưa có cổ phiếu VN nào đang nắm giữ.
              </td>
            </tr>
          ) : (
            vnStockHoldings.map((h, idx) => (
              <tr
                key={`${h.providerId}-${h.accountId}-${h.symbol}-${idx}`}
                className="border-b border-[var(--border)]/50"
              >
                <td className="py-2 pr-3">
                  <Chip color={modeChipColor(h.tradeMode)}>{h.tradeMode}</Chip>
                </td>
                <td className="py-2 pr-3 font-semibold">
                  <div className="flex items-center gap-1.5">
                    <span>{h.symbol}</span>
                    <Chip color="default">{h.providerId}</Chip>
                  </div>
                </td>
                <td className="py-2 pr-3 text-right font-mono">
                  {fmtNum(h.quantity, 0)} / {fmtNum(h.freeQty, 0)} /{' '}
                  {fmtNum(h.lockedQty, 0)}
                </td>
                <td className="py-2 pr-3 text-right font-mono">
                  {fmtMoney(h.avgEntryPrice, h.currency)}
                </td>
                <td className="py-2 pr-3 text-right font-mono">
                  {fmtMoney(h.marketPrice, h.currency)}
                </td>
                <td
                  className={`py-2 pr-3 text-right font-semibold ${
                    h.unrealizedPnl < 0 ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {fmtMoney(h.unrealizedPnl, h.currency)} ({fmtNum(h.unrealizedPnlPct)}%)
                </td>
                <td className="py-2 pr-3 text-[var(--muted)]">
                  {String(h.extra.sector ?? '—')}
                </td>
                <td className="py-2 text-right">
                  <div className="inline-flex flex-wrap items-center justify-end gap-1">
                    {renderQuickCloseButtons(h)}
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() =>
                        navigate(`/chart?symbol=${encodeURIComponent(h.symbol)}`)
                      }
                    >
                      <CandlestickChart size={13} aria-hidden="true" />
                      <span>Mở Chart</span>
                    </Button>
                  </div>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );

  const usStockTab = (
    <div className="overflow-x-auto pt-3">
      <table
        className="w-full min-w-[740px] border-collapse text-left text-xs"
        aria-label="US Equities holdings"
      >
        <thead>
          <tr className="border-b border-[var(--border)] text-[11px] text-[var(--muted)]">
            <th className="py-2 pr-3">Mode</th>
            <th className="py-2 pr-3">Ticker / Source</th>
            <th className="py-2 pr-3 text-right">Shares (Fractional)</th>
            <th className="py-2 pr-3 text-right">Avg Entry</th>
            <th className="py-2 pr-3 text-right">Market Price</th>
            <th className="py-2 pr-3 text-right">Market Value</th>
            <th className="py-2 pr-3 text-right">Unrealized PnL</th>
            <th className="py-2 text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {usStockHoldings.length === 0 ? (
            <tr>
              <td
                colSpan={8}
                className="py-6 text-center text-[var(--muted)]"
              >
                No US Equities / ETFs (Alpaca) holdings yet.
              </td>
            </tr>
          ) : (
            usStockHoldings.map((h, idx) => {
              const exchange = String(h.extra.exchange ?? 'NYSE');
              const canonicalId = String(
                h.extra.canonicalId ?? chartSymbolForHolding(h),
              );

              return (
                <tr
                  key={`${h.providerId}-${h.accountId}-${h.symbol}-${idx}`}
                  className="border-b border-[var(--border)]/50"
                >
                  <td className="py-2 pr-3">
                    <Chip color={modeChipColor(h.tradeMode)}>{h.tradeMode}</Chip>
                  </td>
                  <td className="py-2 pr-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold">{h.symbol}</span>
                      <Chip color="accent">Alpaca · {exchange}</Chip>
                      <span className="font-mono text-[10px] text-[var(--muted)]">
                        {canonicalId}
                      </span>
                    </div>
                  </td>
                  <td className="py-2 pr-3 text-right font-mono">
                    {fmtNum(h.quantity, 4)}
                  </td>
                  <td className="py-2 pr-3 text-right font-mono">
                    {fmtMoney(h.avgEntryPrice, h.currency)}
                  </td>
                  <td className="py-2 pr-3 text-right font-mono">
                    {fmtMoney(h.marketPrice, h.currency)}
                  </td>
                  <td className="py-2 pr-3 text-right font-semibold">
                    {fmtMoney(h.marketValue, h.currency)}
                  </td>
                  <td
                    className={`py-2 pr-3 text-right font-semibold ${
                      h.unrealizedPnl < 0 ? 'text-rose-400' : 'text-emerald-400'
                    }`}
                  >
                    {fmtMoney(h.unrealizedPnl, h.currency)} ({fmtNum(h.unrealizedPnlPct)}%)
                  </td>
                  <td className="py-2 text-right">
                    <div className="inline-flex flex-wrap items-center justify-end gap-1">
                      {renderQuickCloseButtons(h)}
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() =>
                          navigate(
                            `/chart?symbol=${encodeURIComponent(chartSymbolForHolding(h))}`,
                          )
                        }
                      >
                        <CandlestickChart size={13} aria-hidden="true" />
                        <span>Mở Chart</span>
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );

  const forexTab = (
    <div className="overflow-x-auto pt-3">
      <table
        className="w-full min-w-[740px] border-collapse text-left text-xs"
        aria-label="Forex and CFD holdings"
      >
        <thead>
          <tr className="border-b border-[var(--border)] text-[11px] text-[var(--muted)]">
            <th className="py-2 pr-3">Mode</th>
            <th className="py-2 pr-3">Ticket</th>
            <th className="py-2 pr-3">Symbol</th>
            <th className="py-2 pr-3 text-right">Lot</th>
            <th className="py-2 pr-3 text-right">Entry</th>
            <th className="py-2 pr-3 text-right">SL / TP</th>
            <th className="py-2 pr-3 text-right">Swap / Comm</th>
            <th className="py-2 pr-3 text-right">Floating PnL</th>
            <th className="py-2 text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {forexHoldings.length === 0 ? (
            <tr>
              <td
                colSpan={9}
                className="py-6 text-center text-[var(--muted)]"
              >
                Chưa có lệnh Forex / CFD (MT5) nào đang mở.
              </td>
            </tr>
          ) : (
            forexHoldings.map((h, idx) => (
              <tr
                key={`${h.providerId}-${h.accountId}-${h.symbol}-${idx}`}
                className="border-b border-[var(--border)]/50"
              >
                <td className="py-2 pr-3">
                  <Chip color={modeChipColor(h.tradeMode)}>{h.tradeMode}</Chip>
                </td>
                <td className="py-2 pr-3 font-mono text-[11px]">
                  {String(h.extra.ticket ?? '—')}
                </td>
                <td className="py-2 pr-3 font-semibold">
                  <div className="flex items-center gap-1.5">
                    <span>{h.symbol}</span>
                    <Chip color="default">{h.providerId}</Chip>
                  </div>
                </td>
                <td className="py-2 pr-3 text-right font-mono">{fmtNum(h.quantity, 2)}</td>
                <td className="py-2 pr-3 text-right font-mono">
                  {fmtMoney(h.avgEntryPrice, h.currency)}
                </td>
                <td className="py-2 pr-3 text-right font-mono">
                  {h.extra.stopLoss !== undefined ? fmtNum(h.extra.stopLoss) : '—'} /{' '}
                  {h.extra.takeProfit !== undefined ? fmtNum(h.extra.takeProfit) : '—'}
                </td>
                <td className="py-2 pr-3 text-right font-mono text-[var(--muted)]">
                  {fmtNum(h.extra.swap ?? 0)} / {fmtNum(h.extra.commission ?? 0)}
                </td>
                <td
                  className={`py-2 pr-3 text-right font-semibold ${
                    h.unrealizedPnl < 0 ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {fmtMoney(h.unrealizedPnl, h.currency)}
                </td>
                <td className="py-2 text-right">
                  <div className="inline-flex flex-wrap items-center justify-end gap-1">
                    {renderQuickCloseButtons(h)}
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() =>
                        navigate(
                          `/chart?symbol=${encodeURIComponent(chartSymbolForHolding(h))}`,
                        )
                      }
                    >
                      <CandlestickChart size={13} aria-hidden="true" />
                      <span>Mở Chart</span>
                    </Button>
                  </div>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );

  return (
    <Card
      title={`Danh mục Tài sản Chi tiết theo Lớp & Sàn (${currency})`}
      description="Tách biệt tuyệt đối REAL vs DEMO/PAPER; đòn bẩy Futures/CFD tính vào Exposure, không cộng khống vào Net Worth"
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {selectedBroker && (
              <div className="inline-flex items-center gap-1.5 rounded-md border border-[var(--accent)]/50 bg-[var(--accent)]/10 px-2.5 py-1 text-xs">
                <span>
                  Đang lọc sàn: <strong>{selectedBroker.label}</strong> (
                  {selectedBroker.providerId})
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Xóa bộ lọc sàn"
                  onPress={onClearBroker}
                >
                  <X size={12} aria-hidden="true" />
                </Button>
              </div>
            )}

            {allocationResponse && allocationResponse.byAssetClass.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <PieChart size={13} aria-hidden="true" />
                {allocationResponse.byAssetClass.map((slice) => (
                  <Chip
                    key={slice.key}
                    color="default"
                  >
                    {slice.key}: {slice.pct.toFixed(1)}%
                  </Chip>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              data-testid="export-holdings-csv-btn"
              isDisabled={filteredHoldings.length === 0}
              onPress={handleExportCsv}
            >
              <Download size={13} aria-hidden="true" />
              <span>Export CSV</span>
            </Button>
            <Button
              size="sm"
              variant="secondary"
              isDisabled={quantBusy}
              onPress={() => void handleBenchmarkRisk()}
            >
              <ShieldAlert size={13} aria-hidden="true" />
              <span>Phân tích Rủi ro Danh mục</span>
            </Button>
            <Button
              size="sm"
              variant="primary"
              isDisabled={quantBusy}
              onPress={() => void handleRebalancePlan()}
            >
              <Scale size={13} aria-hidden="true" />
              <span>Lập kế hoạch Tái cân bằng</span>
            </Button>
          </div>
        </div>

        {quantFeedback && (
          <Alert
            status={quantFeedback.status}
            title={quantFeedback.title}
            onDismiss={() => setQuantFeedback(null)}
          >
            {quantFeedback.message}
          </Alert>
        )}

        <Tabs
          label="Asset class holdings views"
          value={activeTab}
          onChange={setActiveTab}
          items={[
            {
              id: 'crypto_spot',
              label: `Crypto Spot (${spotHoldings.length})`,
              content: spotTab,
            },
            {
              id: 'crypto_futures',
              label: `Crypto Futures (${futuresHoldings.length})`,
              content: futuresTab,
            },
            {
              id: 'vn_stock',
              label: `Chứng khoán VN (${vnStockHoldings.length})`,
              content: vnStockTab,
            },
            {
              id: 'us_stock',
              label: `US Equities (${usStockHoldings.length})`,
              content: usStockTab,
            },
            {
              id: 'forex_cfd',
              label: `Forex / CFD (${forexHoldings.length})`,
              content: forexTab,
            },
          ]}
        />
      </div>

      <ConfirmationDialog
        isOpen={pendingClose !== null}
        title={
          pendingClose
            ? `Confirm Close ${pendingClose.closePct}% — ${pendingClose.holding.symbol}`
            : 'Confirm Position Close'
        }
        description="Submits a market reduce-only order to close the selected portion of this position."
        confirmLabel={
          closingBusy
            ? 'Closing...'
            : pendingClose
              ? `Confirm Close ${pendingClose.closePct}%`
              : 'Confirm'
        }
        cancelLabel="Cancel"
        closeLabel="Close"
        busy={closingBusy}
        onConfirm={() => void handleConfirmQuickClose()}
        onCancel={() => {
          if (!closingBusy) {
            setPendingClose(null);
          }
        }}
      >
        {pendingClose && (
          <div
            className="space-y-2 text-xs"
            data-testid="quick-close-dialog-details"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip color={modeChipColor(pendingClose.holding.tradeMode)}>
                {pendingClose.holding.tradeMode}
              </Chip>
              <Chip color="accent">{pendingClose.holding.providerId}</Chip>
              <Chip color="warning">reduceOnly: true</Chip>
            </div>
            <p>
              Action: <strong>{pendingClose.side}</strong>{' '}
              <strong>{pendingClose.closeQty}</strong>{' '}
              <strong>{pendingClose.holding.symbol}</strong> ({pendingClose.closePct}% of{' '}
              {Math.abs(pendingClose.holding.quantity)})
            </p>
            <p className="text-[var(--muted)]">
              Account: {pendingClose.holding.providerId}:{pendingClose.holding.accountId}
            </p>
          </div>
        )}
      </ConfirmationDialog>
    </Card>
  );
}
