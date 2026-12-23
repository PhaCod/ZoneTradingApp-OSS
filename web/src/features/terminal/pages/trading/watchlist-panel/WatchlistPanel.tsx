import { Search, X } from 'lucide-react';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import {
  isStringListPreference,
  useTerminalPreference,
} from '../../../integration/accountPreferences.ts';
import { Select } from '../../../../../shared/ui/index.ts';
import { PanelState } from '../../../components/panel-state/PanelState.tsx';
import { useOverlayScrollbar } from '../../../../../shared/ui/scroll-area/useOverlayScrollbar.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { WatchlistRow } from './watchlist-row/WatchlistRow.tsx';
import { marketSymbolKey, matchesMarketSymbol } from '../../../../market-data/source.ts';
import {
  WATCHLIST_ROW_HEIGHT,
  WATCHLIST_OVERSCAN,
  WATCHLIST_LIVE_LIMIT,
  WATCHLIST_SUBSCRIBE_DELAY_MS,
  type WatchlistSymbol,
} from './types.ts';
import './watchlist-panel.css';
import { usePlaceOrder } from '../../../services/queries.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import { toast } from '../../../services/toast.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

const POPULAR_SYMBOLS = [
  'XAUUSD',
  'EURUSD',
  'GBPUSD',
  'USDJPY',
  'AUDUSD',
  'USDCAD',
  'USDCHF',
  'NZDUSD',
  'EURJPY',
  'GBPJPY',
  'EURGBP',
  'XAGUSD',
  'US30',
  'NAS100',
  'SPX500',
  'GER40',
  'UK100',
  'BTCUSD',
  'ETHUSD',
  'USOIL',
];
const EMPTY_FAVORITES: string[] = [];

export const WatchlistPanel = memo(function WatchlistPanel({
  symbols,
  selectedSymbol,
  onSelect,
  oneClick,
  accountId,
  isFeedConnected = true,
}: {
  symbols: WatchlistSymbol[];
  selectedSymbol: string;
  onSelect: (s: string) => void;
  oneClick?: boolean;
  accountId?: string | null;
  isFeedConnected?: boolean;
}) {
  const text = useTerminalText();
  const scrollbar = useOverlayScrollbar();
  const [filter, setFilter] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const attachList = useCallback(
    (element: HTMLDivElement | null) => {
      listRef.current = element;
      scrollbar(element);
    },
    [scrollbar],
  );
  const [firstVisibleRow, setFirstVisibleRow] = useState(0);
  const [listHeight, setListHeight] = useState(600);
  const placeOrder = usePlaceOrder();
  const setWatchlistSymbolInterest = useTradingStore(
    (state) => state.setWatchlistSymbolInterest,
  );

  // Favourites are an account preference shared by every workspace and device.
  const [favoriteList, setFavoriteList] = useTerminalPreference<string[]>(
    'watchlist',
    'favorites',
    EMPTY_FAVORITES,
    isStringListPreference,
  );
  const favorites = useMemo(() => new Set(favoriteList), [favoriteList]);

  const toggleFavorite = useCallback(
    (name: string) => {
      setFavoriteList((previous) =>
        previous.includes(name)
          ? previous.filter((item) => item !== name)
          : [...previous, name],
      );
    },
    [setFavoriteList],
  );

  const handleQuickTrade = useCallback(
    (symbol: string, side: 'BUY' | 'SELL') => {
      if (!isFeedConnected) {
        toast.warning('No Data Feed', 'Cannot trade while disconnected');

        return;
      }
      if (!accountId) {
        toast.warning('No Account', 'Select an account first');

        return;
      }
      placeOrder.mutate(
        {
          accountId,
          symbol,
          side,
          type: 'MARKET',
          quantity: 0.1,
        },
        {
          onSuccess: () => toast.success('Quick Trade', `${side} 0.1 ${symbol}`),
          onError: (err: unknown) =>
            toast.error(
              'Trade Failed',
              (err as { message?: string })?.message || 'Failed',
            ),
        },
      );
    },
    [accountId, isFeedConnected, placeOrder],
  );

  const categories = useMemo(() => {
    const cats = new Set(symbols.map((s) => s.category || 'Other'));

    return Array.from(cats).sort();
  }, [symbols]);

  const [selectedCat, setSelectedCat] = useState<string | null>(null);

  const popularSymbols = useMemo(() => {
    const normalized = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const ranked: Array<(typeof symbols)[number]> = [];
    const used = new Set<string>();
    for (const popularName of POPULAR_SYMBOLS) {
      const match = symbols.find((symbol) => {
        const name = normalized(symbol.name);

        return !used.has(symbol.name) && name.startsWith(popularName);
      });
      if (match) {
        ranked.push(match);
        used.add(match.name);
      }
    }
    for (const symbol of symbols) {
      if (!used.has(symbol.name)) {
        ranked.push(symbol);
        used.add(symbol.name);
      }
    }

    return ranked;
  }, [symbols]);

  const searchMatches = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) {
      return [];
    }

    return symbols
      .filter((symbol) =>
        [symbol.name, symbol.displayName ?? '', symbol.category ?? ''].some((field) =>
          field.toLowerCase().includes(query),
        ),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [symbols, filter]);

  const filtered = useMemo(() => {
    const source = filter.trim()
      ? searchMatches
      : selectedCat === 'favorites'
        ? symbols.filter((symbol) => favorites.has(marketSymbolKey(symbol)))
        : popularSymbols;

    return source
      .filter((s) => {
        if (selectedCat === 'favorites' && !favorites.has(marketSymbolKey(s))) {
          return false;
        }
        if (selectedCat && selectedCat !== 'favorites' && s.category !== selectedCat) {
          return false;
        }

        return true;
      })
      .sort((a, b) => {
        const aFav = favorites.has(marketSymbolKey(a)) ? 0 : 1;
        const bFav = favorites.has(marketSymbolKey(b)) ? 0 : 1;
        if (aFav !== bFav) {
          return aFav - bFav;
        }

        return a.name.localeCompare(b.name);
      });
  }, [symbols, filter, searchMatches, popularSymbols, selectedCat, favorites]);

  useEffect(() => () => setWatchlistSymbolInterest([]), [setWatchlistSymbolInterest]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) {
      return;
    }
    const observer = new ResizeObserver(() => setListHeight(list.clientHeight));
    observer.observe(list);
    setListHeight(list.clientHeight);

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!listRef.current) {
      return;
    }
    listRef.current.scrollTop = 0;
    setFirstVisibleRow(0);
  }, [filter, selectedCat]);

  const visibleStart = Math.max(0, firstVisibleRow - WATCHLIST_OVERSCAN);
  const visibleEnd = Math.min(
    filtered.length,
    firstVisibleRow + Math.ceil(listHeight / WATCHLIST_ROW_HEIGHT) + WATCHLIST_OVERSCAN,
  );
  // Live prices follow the rows on screen, not the whole market list: thousands
  // of subscriptions make the server resolve and poll every symbol and starve
  // the chart. Scrolling settles before the subscription changes.
  const liveKeys = filtered
    .slice(visibleStart, visibleEnd)
    .slice(0, WATCHLIST_LIVE_LIMIT)
    .map((item) => marketSymbolKey(item))
    .join('\n');

  useEffect(() => {
    const timer = window.setTimeout(
      () => setWatchlistSymbolInterest(liveKeys ? liveKeys.split('\n') : []),
      WATCHLIST_SUBSCRIBE_DELAY_MS,
    );

    return () => window.clearTimeout(timer);
  }, [liveKeys, setWatchlistSymbolInterest]);

  return (
    <section
      className="terminal-watchlist"
      style={
        {
          '--watchlist-row-height': `${WATCHLIST_ROW_HEIGHT}px`,
        } as CSSProperties
      }
      aria-label={text('Watchlist')}
    >
      <header className="watchlist-header">
        <div className="watchlist-header__title">
          <h3>{text('Watchlist')}</h3>
          <span>{filtered.length}</span>
        </div>
        <div className="watchlist-search">
          <Search
            size={13}
            strokeWidth={1.7}
            aria-hidden="true"
          />
          <ControlInput
            className="watchlist-search__input"
            aria-label={text('Search watchlist')}
            placeholder={text('Search symbols')}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          {filter && (
            <ControlButton
              type="button"
              className="watchlist-search__clear"
              aria-label={text('Clear search')}
              onClick={() => setFilter('')}
            >
              <X
                size={12}
                strokeWidth={1.7}
                aria-hidden="true"
              />
            </ControlButton>
          )}
        </div>
        <Select
          label={text('Market group')}
          labelHidden
          value={selectedCat ?? 'all'}
          onChange={(value) => setSelectedCat(value === 'all' ? null : value)}
          options={[
            { value: 'all', label: text('All markets') },
            {
              value: 'favorites',
              label: `${text('Favorites')} (${favorites.size})`,
            },
            ...categories.map((category) => ({
              value: category,
              label: category,
            })),
          ]}
          className="watchlist-category"
        />
      </header>
      <div
        className="watchlist-columns"
        aria-hidden="true"
      >
        <span>{text('Symbol')}</span>
        <span>
          <TerminalText label={'Bid / Ask'} />
        </span>
      </div>
      <div
        ref={attachList}
        className="watchlist-scroll"
        aria-label={text('Market symbols')}
        onScroll={(event) => {
          const row = Math.floor(event.currentTarget.scrollTop / WATCHLIST_ROW_HEIGHT);
          setFirstVisibleRow((current) => (current === row ? current : row));
        }}
      >
        <div className="watchlist-scroll__content">
          {!filtered.length && (
            <PanelState
              icon={Search}
              title={text('No matching symbols')}
              description={text('Try another symbol or choose a different market group.')}
              action={{
                label: text('Clear filters'),
                onPress: () => {
                  setFilter('');
                  setSelectedCat(null);
                },
              }}
            />
          )}
          <div style={{ height: visibleStart * WATCHLIST_ROW_HEIGHT }} />
          {filtered.slice(visibleStart, visibleEnd).map((s) => {
            const key = marketSymbolKey(s);
            const isSelected = matchesMarketSymbol(s, selectedSymbol);

            return (
              <WatchlistRow
                key={key}
                symbol={s}
                isSelected={isSelected}
                isFavorite={favorites.has(key)}
                isFeedConnected={isFeedConnected}
                oneClick={oneClick}
                onSelect={onSelect}
                onToggleFavorite={toggleFavorite}
                onQuickTrade={handleQuickTrade}
              />
            );
          })}
          <div
            style={{
              height: Math.max(0, (filtered.length - visibleEnd) * WATCHLIST_ROW_HEIGHT),
            }}
          />
        </div>
      </div>
    </section>
  );
});
