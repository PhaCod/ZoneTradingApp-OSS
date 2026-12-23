import { useDeferredValue, useMemo, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { Button } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { useSession } from '../../../auth/session.ts';
import { useShortcut, useShortcutBindings } from '../../../keyboard-shortcuts/index.ts';
import { SymbolSearchPopup } from '../symbol-search-popup/SymbolSearchPopup.tsx';
import {
  buildSearchEntries,
  type SearchEntry,
  type WorkspaceSearchSource,
} from '../symbol-search-popup/searchModel.ts';
import { readRecent } from './recentSymbols.ts';
import type { MarketSymbol } from '../../../market-data/api.ts';
import { marketSourceOptions, marketSymbolCode } from '../../../market-data/source.ts';
import { marketTagOptions } from '../../../market-data/symbolTags.ts';

export interface SymbolSwitcherWorkspaces extends WorkspaceSearchSource {
  onSelect: (id: string) => void;
}

export function SymbolSwitcher({
  symbol,
  symbols,
  onChange,
  search = false,
  error = '',
  loading = false,
  className,
  workspaces,
  renderTrigger,
}: {
  symbol: string;
  symbols: readonly MarketSymbol[];
  onChange: (symbol: string) => void;
  search?: boolean;
  error?: string;
  loading?: boolean;
  className?: string;
  /** Adds a Workspaces group that switches (or reopens) a workspace. */
  workspaces?: SymbolSwitcherWorkspaces;
  /** Replaces the default button, e.g. with a compact chart-pane control. */
  renderTrigger?: (open: () => void, isOpen: boolean) => ReactNode;
}) {
  const { t } = useI18n();
  const session = useSession();
  const bindings = useShortcutBindings();
  const recentKey = `zonetrading.recent-symbols.${session?.user.id ?? 'guest'}`;
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [recent, setRecent] = useState<string[]>([]);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const sourceOptions = useMemo(() => marketSourceOptions(symbols), [symbols]);
  const sourceIds = useMemo(
    () => sourceOptions.find((source) => source.id === sourceFilter)?.sourceIds,
    [sourceOptions, sourceFilter],
  );
  // Counts follow the selected source, so every chip says what it would show.
  const tagOptions = useMemo(
    () =>
      open
        ? marketTagOptions(
            sourceIds
              ? symbols.filter((item) => sourceIds.includes(item.source))
              : symbols,
          )
        : [],
    [open, symbols, sourceIds],
  );
  const displaySymbol = marketSymbolCode(symbol);
  const show = () => {
    setQuery('');
    setActive(0);
    setSourceFilter('');
    setTagFilter('');
    setRecent(readRecent(recentKey));
    setOpen(true);
  };
  useShortcut('app.symbolSearch', show, {
    enabled: search,
    allowInEditable: true,
    allowInOverlay: true,
    skipWhenAnyDialog: true,
  });
  const deferredQuery = useDeferredValue(query);
  const model = useMemo(
    () =>
      open
        ? buildSearchEntries({
            query: deferredQuery,
            symbols,
            recent,
            current: symbol,
            workspaces,
            sourceFilter: sourceIds ?? sourceFilter,
            categoryFilter: tagFilter,
          })
        : { groups: [], flat: [] },
    [
      open,
      symbols,
      deferredQuery,
      symbol,
      recent,
      workspaces,
      sourceFilter,
      tagFilter,
      sourceIds,
    ],
  );
  const choose = (entry: SearchEntry) => {
    if (entry.kind === 'workspace') {
      setOpen(false);
      if (!entry.active) {
        workspaces?.onSelect(entry.id);
      }

      return;
    }
    const name = entry.symbol.id;
    const next = [name, ...recent.filter((item) => item !== name)].slice(0, 10);
    try {
      localStorage.setItem(recentKey, JSON.stringify(next));
    } catch {
      /* Search remains usable without storage. */
    }
    onChange(name);
    setOpen(false);
  };
  const searchLabel = t('searchSymbol');
  const shortcut = bindings.label('app.symbolSearch');

  return (
    <>
      {renderTrigger ? (
        renderTrigger(show, open)
      ) : (
        <Button
          variant="secondary"
          aria-label={search ? searchLabel : `${t('symbol')}: ${displaySymbol}`}
          className={className}
          onPress={show}
        >
          <Search size={14} />
          <span>{search ? t('searchSymbol') : displaySymbol}</span>
          {search && shortcut && (
            <kbd className="ml-auto hidden text-[10px] opacity-50 lg:inline">
              {shortcut.replace(/\+/g, ' ')}
            </kbd>
          )}
        </Button>
      )}
      {open && (
        <SymbolSearchPopup
          symbol={symbol}
          query={query}
          groups={model.groups}
          flat={model.flat}
          sourceOptions={sourceOptions}
          sourceFilter={sourceFilter}
          tagOptions={tagOptions}
          tagFilter={tagFilter}
          active={active}
          loading={loading || deferredQuery !== query}
          error={error}
          onQueryChange={(value) => {
            setQuery(value);
            setActive(0);
          }}
          onSourceFilterChange={(value) => {
            setSourceFilter(value);
            setActive(0);
          }}
          onTagFilterChange={(value) => {
            setTagFilter(value);
            setActive(0);
          }}
          onActiveChange={setActive}
          onChoose={choose}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
