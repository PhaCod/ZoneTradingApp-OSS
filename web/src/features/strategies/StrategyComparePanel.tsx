import { AlertTriangle, GitCompareArrows, X } from 'lucide-react';
import { useMemo } from 'react';

import { Alert, Button, Card, Checkbox, Chip } from '../../shared/ui/index.ts';
import {
  extractFiniteNumber,
  formatLifecycleLabel,
  formatMoney,
  formatNum,
  formatPct,
  lifecycleChipColor,
  resolveSourceBadge,
} from './helpers.ts';
import type { StrategyRecord } from './types.ts';

interface StrategyComparePanelProps {
  strategies: StrategyRecord[];
  selectedIds: string[];
  onToggleId: (strategyId: string) => void;
  onClose: () => void;
}

interface OverlapItem {
  symbol: string;
  strategies: string[];
  sharedDirections: string[];
}

function resolveStrategySymbols(strategy: StrategyRecord): string[] {
  const set = new Set<string>();
  if (strategy.symbol?.trim()) {
    set.add(strategy.symbol.trim().toUpperCase());
  }
  for (const sym of strategy.symbols ?? []) {
    if (sym?.trim()) {
      set.add(sym.trim().toUpperCase());
    }
  }
  for (const sym of strategy.riskConfig?.allowedSymbols ?? []) {
    if (sym?.trim()) {
      set.add(sym.trim().toUpperCase());
    }
  }

  return Array.from(set);
}

function resolveStrategyDirections(strategy: StrategyRecord): string[] {
  const dirs = new Set<string>();
  for (const tr of strategy.latestBacktest?.trades ?? []) {
    const side = String(tr.side || '').toUpperCase();
    if (side === 'BUY' || side === 'LONG') {
      dirs.add('LONG');
    } else if (side === 'SELL' || side === 'SHORT') {
      dirs.add('SHORT');
    }
  }
  if (dirs.size === 0) {
    dirs.add('BI-DIR');
  }

  return Array.from(dirs);
}

export function StrategyComparePanel({
  strategies,
  selectedIds,
  onToggleId,
  onClose,
}: StrategyComparePanelProps) {
  const selectedStrategies = useMemo(
    () =>
      selectedIds
        .map((id) => strategies.find((s) => s.id === id))
        .filter((s): s is StrategyRecord => Boolean(s))
        .slice(0, 3),
    [strategies, selectedIds],
  );

  const overlaps = useMemo<OverlapItem[]>(() => {
    if (selectedStrategies.length < 2) {
      return [];
    }
    const symbolMap = new Map<
      string,
      Array<{ name: string; dirs: string[] }>
    >();
    for (const s of selectedStrategies) {
      const dirs = resolveStrategyDirections(s);
      for (const sym of resolveStrategySymbols(s)) {
        const list = symbolMap.get(sym) ?? [];
        list.push({ name: s.name, dirs });
        symbolMap.set(sym, list);
      }
    }

    const result: OverlapItem[] = [];
    for (const [symbol, entries] of symbolMap.entries()) {
      if (entries.length >= 2) {
        const dirCounts = new Map<string, number>();
        for (const e of entries) {
          for (const d of e.dirs) {
            dirCounts.set(d, (dirCounts.get(d) ?? 0) + 1);
          }
        }
        const sharedDirections = Array.from(dirCounts.entries())
          .filter(([, count]) => count >= 2)
          .map(([dir]) => dir);
        result.push({
          symbol,
          strategies: entries.map((e) => e.name),
          sharedDirections,
        });
      }
    }

    return result;
  }, [selectedStrategies]);

  return (
    <Card
      title="So sánh Thuật toán (Side-by-Side Compare)"
      description="Chọn 2–3 thuật toán để đối chiếu hiệu năng, rủi ro và trùng lặp phơi nhiễm symbol/hướng."
    >
      <div
        className="flex flex-col gap-4"
        data-testid="strategy-compare-panel"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs text-[var(--muted)]">
            <GitCompareArrows size={14} aria-hidden="true" />
            <span>Đã chọn {selectedStrategies.length} / 3 thuật toán</span>
          </div>
          <Button size="sm" variant="ghost" onPress={onClose}>
            <X size={13} aria-hidden="true" />
            <span>Đóng so sánh</span>
          </Button>
        </div>

        {/* Selector list */}
        <div className="flex flex-wrap gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)]/50 p-3">
          {strategies.map((s) => {
            const checked = selectedIds.includes(s.id);
            const disabled = !checked && selectedIds.length >= 3;

            return (
              <Checkbox
                key={s.id}
                label={`${s.name} (${s.symbol})`}
                checked={checked}
                isDisabled={disabled}
                onChange={() => onToggleId(s.id)}
              />
            );
          })}
        </div>

        {selectedStrategies.length < 2 ? (
          <Alert status="default" title="Chọn ít nhất 2 thuật toán">
            Chọn từ 2 đến 3 thuật toán phía trên để hiển thị bảng đối chiếu chi tiết.
          </Alert>
        ) : (
          <>
            {overlaps.length > 0 && (
              <Alert
                status="warning"
                title="Cảnh báo trùng lặp phơi nhiễm Symbol / Hướng"
              >
                <div
                  className="flex flex-col gap-1 text-xs"
                  data-testid="compare-overlap-warning"
                >
                  {overlaps.map((ov) => (
                    <div key={ov.symbol} className="flex flex-wrap items-center gap-1.5">
                      <AlertTriangle size={13} aria-hidden="true" />
                      <strong>{ov.symbol}</strong>
                      <span>trùng giữa {ov.strategies.join(' & ')}</span>
                      {ov.sharedDirections.length > 0 && (
                        <Chip color="warning">
                          Hướng trùng: {ov.sharedDirections.join(', ')}
                        </Chip>
                      )}
                    </div>
                  ))}
                </div>
              </Alert>
            )}

            <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
              <table
                className="w-full text-left text-xs"
                aria-label="Strategy side-by-side comparison table"
              >
                <thead className="border-b border-[var(--border)] bg-[var(--surface)]/70 text-[11px] text-[var(--muted)]">
                  <tr>
                    <th className="px-3 py-2">Chỉ số</th>
                    {selectedStrategies.map((s) => {
                      const src = resolveSourceBadge(s);

                      return (
                        <th key={s.id} className="px-3 py-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[var(--foreground)]">
                              {s.name}
                            </span>
                            <Chip color={src.color}>{src.label}</Chip>
                            <Chip color={lifecycleChipColor(s.lifecycleStatus)}>
                              {formatLifecycleLabel(s.lifecycleStatus)}
                            </Chip>
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-[var(--border)]/40">
                    <td className="px-3 py-2 font-medium text-[var(--muted)]">
                      Symbol / TF
                    </td>
                    {selectedStrategies.map((s) => (
                      <td key={s.id} className="px-3 py-2">
                        {s.symbol} • {s.timeframe}
                      </td>
                    ))}
                  </tr>
                  <tr className="border-b border-[var(--border)]/40">
                    <td className="px-3 py-2 font-medium text-[var(--muted)]">
                      Net PnL
                    </td>
                    {selectedStrategies.map((s) => {
                      const pnl = extractFiniteNumber(
                        s.orderStats?.netPnl ?? s.latestBacktest?.metrics?.netProfit,
                      );

                      return (
                        <td
                          key={s.id}
                          className={`px-3 py-2 font-semibold ${
                            pnl !== null && pnl < 0
                              ? 'text-red-400'
                              : 'text-emerald-400'
                          }`}
                        >
                          {formatMoney(pnl)}
                        </td>
                      );
                    })}
                  </tr>
                  <tr className="border-b border-[var(--border)]/40">
                    <td className="px-3 py-2 font-medium text-[var(--muted)]">
                      Win Rate
                    </td>
                    {selectedStrategies.map((s) => (
                      <td key={s.id} className="px-3 py-2 font-semibold">
                        {formatPct(
                          extractFiniteNumber(
                            s.orderStats?.winRate ?? s.latestBacktest?.metrics?.winRate,
                          ),
                        )}
                      </td>
                    ))}
                  </tr>
                  <tr className="border-b border-[var(--border)]/40">
                    <td className="px-3 py-2 font-medium text-[var(--muted)]">
                      Profit Factor
                    </td>
                    {selectedStrategies.map((s) => (
                      <td key={s.id} className="px-3 py-2 font-semibold">
                        {formatNum(
                          extractFiniteNumber(s.latestBacktest?.metrics?.profitFactor),
                        )}
                      </td>
                    ))}
                  </tr>
                  <tr className="border-b border-[var(--border)]/40">
                    <td className="px-3 py-2 font-medium text-[var(--muted)]">
                      Sharpe
                    </td>
                    {selectedStrategies.map((s) => (
                      <td key={s.id} className="px-3 py-2 font-semibold">
                        {formatNum(
                          extractFiniteNumber(
                            s.latestBacktest?.metrics?.sharpe ??
                              s.latestBacktest?.metrics?.sharpeRatio,
                          ),
                        )}
                      </td>
                    ))}
                  </tr>
                  <tr className="border-b border-[var(--border)]/40">
                    <td className="px-3 py-2 font-medium text-[var(--muted)]">
                      Max DD
                    </td>
                    {selectedStrategies.map((s) => (
                      <td key={s.id} className="px-3 py-2 font-semibold text-amber-400">
                        {formatPct(
                          extractFiniteNumber(
                            s.latestBacktest?.metrics?.maxDrawdownPct,
                          ),
                        )}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="px-3 py-2 font-medium text-[var(--muted)]">
                      Exposure / Direction
                    </td>
                    {selectedStrategies.map((s) => (
                      <td key={s.id} className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          {resolveStrategyDirections(s).map((dir) => (
                            <Chip key={dir} color="default">
                              {dir}
                            </Chip>
                          ))}
                        </div>
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}
