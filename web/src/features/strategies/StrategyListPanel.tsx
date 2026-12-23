import { CandlestickChart, Search } from 'lucide-react';
import { useMemo } from 'react';

import { navigate } from '../../shared/navigation/navigation.ts';
import { Button, Card, Chip, Input, Select } from '../../shared/ui/index.ts';
import type { SelectOption } from '../../shared/ui/index.ts';
import {
  buildChartDeepLink,
  formatLifecycleLabel,
  formatMoney,
  formatPct,
  lifecycleChipColor,
  resolveMarketCategory,
  resolveSourceBadge,
} from './helpers.ts';
import type { StrategyRecord } from './types.ts';

export interface StrategyListFilters {
  source: string;
  status: string;
  market: string;
  query: string;
}

interface StrategyListPanelProps {
  strategies: StrategyRecord[];
  selectedId: string | null;
  filters: StrategyListFilters;
  onFiltersChange: (next: StrategyListFilters) => void;
  onSelect: (strategyId: string) => void;
  loading: boolean;
}

const SOURCE_OPTIONS: SelectOption[] = [
  { value: 'all', label: 'Tất cả nguồn' },
  { value: 'codex', label: 'Codex' },
  { value: 'claude', label: 'Claude' },
  { value: 'internal_ai', label: 'Internal AI' },
  { value: 'manual', label: 'Manual' },
];

const STATUS_OPTIONS: SelectOption[] = [
  { value: 'all', label: 'Tất cả trạng thái' },
  { value: 'draft', label: 'Draft' },
  { value: 'backtested', label: 'Backtested' },
  { value: 'paper_running', label: 'Paper Running' },
  { value: 'live_running', label: 'Live Running' },
  { value: 'paused', label: 'Paused' },
  { value: 'stopped', label: 'Stopped' },
];

const MARKET_OPTIONS: SelectOption[] = [
  { value: 'all', label: 'Tất cả thị trường' },
  { value: 'crypto', label: 'Crypto' },
  { value: 'vn_stock', label: 'VN-Stock' },
  { value: 'forex_mt5', label: 'Forex / MT5' },
];

export function StrategyListPanel({
  strategies,
  selectedId,
  filters,
  onFiltersChange,
  onSelect,
  loading,
}: StrategyListPanelProps) {
  const filtered = useMemo(() => {
    const q = filters.query.trim().toLowerCase();

    return strategies.filter((s) => {
      if (filters.source !== 'all' && resolveSourceBadge(s).key !== filters.source) {
        return false;
      }
      if (filters.status !== 'all' && s.lifecycleStatus !== filters.status) {
        return false;
      }
      if (filters.market !== 'all' && resolveMarketCategory(s.symbol) !== filters.market) {
        return false;
      }
      if (
        q &&
        !s.name.toLowerCase().includes(q) &&
        !s.symbol.toLowerCase().includes(q) &&
        !s.id.toLowerCase().includes(q)
      ) {
        return false;
      }

      return true;
    });
  }, [strategies, filters]);

  return (
    <Card
      title={`Thuật toán (${filtered.length})`}
      description="Đồng bộ realtime từ Codex, Claude, Internal AI & Manual"
      className="h-full"
    >
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Input
            label="Tìm tên hoặc mã"
            labelHidden
            placeholder="Tìm tên, symbol (VD: BTCUSDT, XAUUSD)..."
            value={filters.query}
            onChange={(value) => onFiltersChange({ ...filters, query: value })}
          />
          <Select
            label="Nguồn tạo"
            labelHidden
            value={filters.source}
            options={SOURCE_OPTIONS}
            onChange={(value) => onFiltersChange({ ...filters, source: value })}
          />
          <Select
            label="Trạng thái"
            labelHidden
            value={filters.status}
            options={STATUS_OPTIONS}
            onChange={(value) => onFiltersChange({ ...filters, status: value })}
          />
          <Select
            label="Thị trường"
            labelHidden
            value={filters.market}
            options={MARKET_OPTIONS}
            onChange={(value) => onFiltersChange({ ...filters, market: value })}
          />
        </div>

        {loading && strategies.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--muted)]">
            Đang tải danh sách thuật toán...
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-[var(--border)] p-6 text-center text-xs text-[var(--muted)]">
            <Search size={18} aria-hidden="true" />
            <span>Không có thuật toán nào khớp bộ lọc hiện tại.</span>
          </div>
        ) : (
          <div
            className="flex flex-col gap-2"
            role="list"
            aria-label="Strategy list"
          >
            {filtered.map((strategy) => {
              const sourceMeta = resolveSourceBadge(strategy);
              const isSelected = strategy.id === selectedId;
              const btMetrics = strategy.latestBacktest?.metrics;
              const netPnl = strategy.orderStats?.netPnl ?? btMetrics?.netProfit ?? null;
              const winRate = strategy.orderStats?.winRate ?? btMetrics?.winRate ?? null;
              const maxDd = btMetrics?.maxDrawdownPct ?? null;
              const filledOrders = strategy.orderStats?.totalOrders ?? 0;

              return (
                <div
                  key={strategy.id}
                  role="listitem"
                  data-selected={isSelected ? 'true' : 'false'}
                  className={`rounded-lg border p-3 transition ${
                    isSelected
                      ? 'border-[var(--accent)] bg-[var(--accent)]/10'
                      : 'border-[var(--border)] bg-[var(--surface)]/60 hover:border-[var(--accent)]/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-[var(--foreground)]">
                          {strategy.name}
                        </span>
                        <Chip color={sourceMeta.color}>{sourceMeta.label}</Chip>
                        <Chip color={lifecycleChipColor(strategy.lifecycleStatus)}>
                          {formatLifecycleLabel(strategy.lifecycleStatus)}
                        </Chip>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">
                        <span>{strategy.symbol}</span>
                        <span>•</span>
                        <span>{strategy.timeframe}</span>
                        <span>•</span>
                        <span>v{strategy.latestVersionNumber ?? 1}</span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        size="sm"
                        variant={isSelected ? 'primary' : 'secondary'}
                        onPress={() => onSelect(strategy.id)}
                      >
                        {isSelected ? 'Đang xem' : 'Chi tiết'}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Mở ${strategy.name} trên Chart`}
                        onPress={() =>
                          navigate(
                            buildChartDeepLink({
                              symbol: strategy.symbol,
                              timeframe: strategy.timeframe,
                              strategyId: strategy.id,
                            }),
                          )
                        }
                      >
                        <CandlestickChart size={14} aria-hidden="true" />
                      </Button>
                    </div>
                  </div>

                  <div className="mt-2.5 grid grid-cols-4 gap-2 border-t border-[var(--border)]/60 pt-2 text-[11px]">
                    <div>
                      <div className="text-[var(--muted)]">Net PnL</div>
                      <div
                        className={`font-semibold ${
                          typeof netPnl === 'number' && netPnl < 0
                            ? 'text-red-400'
                            : 'text-emerald-400'
                        }`}
                      >
                        {formatMoney(netPnl)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">Win Rate</div>
                      <div className="font-semibold text-[var(--foreground)]">
                        {formatPct(winRate)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">Max DD</div>
                      <div className="font-semibold text-amber-400">
                        {formatPct(maxDd)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">Lệnh khớp</div>
                      <div className="font-semibold text-[var(--foreground)]">
                        {filledOrders}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Card>
  );
}
