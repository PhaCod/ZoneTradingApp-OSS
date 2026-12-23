import { Star } from 'lucide-react';
import { memo } from 'react';
import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { SkeletonBlock } from '../../../../../../shared/ui/index.ts';
import { useTradingStore } from '../../../../services/store/store.tsx';
import { useLiveTradingStore } from '../../../../services/liveTrading.ts';
import { formatNumber } from '../../../../lib/utils.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { getPipDigits } from '../../utils.ts';
import type { WatchlistSymbol } from '../types.ts';
import { isTradableSymbol, marketSymbolKey } from '../../../../../market-data/source.ts';

export const WatchlistRow = memo(function WatchlistRow({
  symbol,
  isSelected,
  isFavorite,
  oneClick,
  isFeedConnected,
  onSelect,
  onToggleFavorite,
  onQuickTrade,
}: {
  symbol: WatchlistSymbol;
  isSelected: boolean;
  isFavorite: boolean;
  oneClick?: boolean;
  isFeedConnected: boolean;
  onSelect: (symbol: string) => void;
  onToggleFavorite: (symbol: string) => void;
  onQuickTrade: (symbol: string, side: 'BUY' | 'SELL') => void;
}) {
  const text = useTerminalText();
  const instanceId = useLiveTradingStore((state) => state.account?.instanceId);
  // MT5 keys equal broker names; other sources use their prefixed id.
  const key = marketSymbolKey(symbol);
  // Rows on screen stream live; a row keeps its last price while scrolling settles.
  const tick = useTradingStore((state) => state.watchlistTicks[key]);
  const digits = getPipDigits(symbol, symbol.name);

  return (
    <div
      className="watchlist-row"
      data-selected={isSelected}
    >
      <ControlButton
        className="watchlist-row__favorite"
        aria-pressed={isFavorite}
        aria-label={`${isFavorite ? 'Remove' : 'Add'} ${symbol.name} ${isFavorite ? 'from' : 'to'} favorites`}
        title={text(isFavorite ? 'Remove from favorites' : 'Add to favorites')}
        onClick={() => onToggleFavorite(key)}
      >
        <Star
          size={14}
          strokeWidth={1.5}
          fill={isFavorite ? 'currentColor' : 'none'}
          aria-hidden="true"
        />
      </ControlButton>
      <ControlButton
        className="watchlist-row__select"
        aria-label={`Select ${symbol.name}`}
        aria-pressed={isSelected}
        onClick={() => onSelect(key)}
      >
        <span className="watchlist-row__identity">
          <span className="watchlist-row__symbol">{symbol.name}</span>
          <span className="watchlist-row__description">
            {symbol.displayName || symbol.category || text('Other')}
          </span>
        </span>
        <span className="watchlist-row__quote">
          {tick ? (
            <>
              <span className="text-buy">{formatNumber(tick.bid, digits)}</span>
              <span className="text-sell">{formatNumber(tick.ask, digits)}</span>
            </>
          ) : isFeedConnected ? (
            <span
              aria-label={text('Waiting for price')}
              className="grid gap-1.5"
            >
              <SkeletonBlock
                width={64}
                height={8}
              />
              <SkeletonBlock
                width={56}
                height={8}
              />
            </span>
          ) : (
            <span className="watchlist-row__unavailable">{text('Offline')}</span>
          )}
        </span>
      </ControlButton>
      {oneClick && tick && isTradableSymbol(symbol, instanceId) && (
        <span className="watchlist-row__actions">
          <ControlButton
            aria-label={`Quick buy ${symbol.name}`}
            onClick={() => onQuickTrade(key, 'BUY')}
            className="text-buy"
          >
            B
          </ControlButton>
          <ControlButton
            aria-label={`Quick sell ${symbol.name}`}
            onClick={() => onQuickTrade(key, 'SELL')}
            className="text-sell"
          >
            S
          </ControlButton>
        </span>
      )}
    </div>
  );
});
