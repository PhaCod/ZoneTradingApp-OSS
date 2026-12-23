import { Check, Search, X } from 'lucide-react';
import {
  useDeferredValue,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from 'react';
import { VirtualList } from '../../../../../shared/ui/virtual-list/VirtualList.tsx';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { Select } from '../../../../../shared/ui/index.ts';
import { useI18n } from '../../../../../shared/i18n/useI18n.ts';
import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import { cn } from '../../../lib/utils.ts';
import { searchSymbols, type SearchableSymbol } from './helpers.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import {
  SourceFilterStrip,
  SourceIcon,
} from '../../../../chart/components/source-filter-strip/SourceFilterStrip.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { marketTagOptions } from '../../../../market-data/symbolTags.ts';
import {
  marketSourceLabel,
  marketSourceOptions,
  marketSymbolKey,
  matchesMarketSymbol,
} from '../../../../market-data/source.ts';

export type { SearchableSymbol } from './helpers.ts';

const ALL_CATEGORIES = '__all_categories__';

/** The quick-symbol search serves chart shortcuts and nested settings. */
export function SymbolSearchDialog({
  query,
  symbols,
  onQueryChange,
  onSelect,
  onClose,
  onSubmit,
  submitted = false,
  title = 'Change symbol',
  selectedSymbol,
  inputRef,
  contentRef,
  returnFocusRef,
  layer = 'chart',
}: {
  query: string | null;
  symbols: readonly SearchableSymbol[];
  onQueryChange: (value: string) => void;
  onSelect: (symbol: string) => void;
  onClose: () => void;
  onSubmit: (query: string) => void;
  submitted?: boolean;
  title?: string;
  selectedSymbol?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  contentRef?: Ref<HTMLDivElement>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  layer?: 'chart' | 'settings';
}) {
  const { t } = useI18n();
  const text = useTerminalText();
  const localInputRef = useRef<HTMLInputElement>(null);
  const fieldRef = inputRef ?? localInputRef;
  const [sourceFilter, setSourceFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const sourceOptions = useMemo(() => marketSourceOptions(symbols), [symbols]);
  const sourceIds = sourceOptions.find((source) => source.id === sourceFilter)?.sourceIds;
  const tagOptions = useMemo(
    () =>
      marketTagOptions(
        sourceIds
          ? symbols.filter((item) =>
              sourceIds.includes(
                item.source ??
                  (item.id?.includes(':')
                    ? item.id.slice(0, item.id.indexOf(':'))
                    : 'mt5'),
              ),
            )
          : symbols,
      ),
    [symbols, sourceIds],
  );
  const isOpen = query !== null;
  const deferredQuery = useDeferredValue(query ?? '');
  const matches = useMemo(
    () =>
      !isOpen
        ? []
        : searchSymbols(symbols, deferredQuery, sourceIds ?? sourceFilter, tagFilter),
    [symbols, isOpen, deferredQuery, sourceFilter, sourceIds, tagFilter],
  );

  return (
    <Dialog.Root
      open={query != null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          className={cn(
            'fixed inset-0 bg-black/25',
            layer === 'settings' ? 'z-[160]' : 'z-[140]',
          )}
        />
        <Dialog.Content
          ref={contentRef}
          className={cn(
            'fixed left-1/2 top-[12%] max-h-[76dvh] w-[min(760px,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-md border border-border bg-card text-card-foreground shadow-xl outline-none',
            layer === 'settings' ? 'z-[161]' : 'z-[141]',
          )}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocusRef?.current?.focus();
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            fieldRef.current?.focus();
          }}
        >
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <Dialog.Title className="flex items-center gap-2 text-sm font-medium">
              <Search className="h-4 w-4 text-muted-foreground" />
              {text(title)}
            </Dialog.Title>
            <Dialog.Close
              aria-label={text('Close symbol search')}
              className="rounded p-1 text-muted-foreground hover:bg-secondary"
            >
              <X className="h-3.5 w-3.5" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">
            <TerminalText
              label={'Type a symbol name and press Enter to select the first match.'}
            />
          </Dialog.Description>
          <div className="flex p-2">
            <ControlInput
              ref={fieldRef}
              aria-label={text('Search symbol')}
              value={query ?? ''}
              onChange={(event) => onQueryChange(event.target.value.toUpperCase())}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  onSubmit(event.currentTarget.value);
                }
              }}
              placeholder={text('Search symbols…')}
              className="h-11 w-full border-b border-border bg-background px-4 text-base outline-none focus:border-primary focus:ring-0"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          {!!sourceOptions.length && (
            <div className="px-2 pb-1.5">
              <SourceFilterStrip
                options={sourceOptions}
                value={sourceFilter}
                onChange={setSourceFilter}
              />
            </div>
          )}
          {!!tagOptions.length && (
            <div className="px-2 pb-2">
              <Select
                label={t('filterMarketCategory')}
                labelHidden
                value={
                  tagOptions.some((tag) => tag.id === tagFilter)
                    ? tagFilter
                    : ALL_CATEGORIES
                }
                options={[
                  { value: ALL_CATEGORIES, label: t('allMarketCategories') },
                  ...tagOptions.map((tag) => ({
                    value: tag.id,
                    label: `${tag.labelKey ? t(tag.labelKey) : tag.label} (${tag.count})`,
                  })),
                ]}
                onChange={(value) => setTagFilter(value === ALL_CATEGORIES ? '' : value)}
              />
            </div>
          )}
          <div className="p-1">
            {matches.length ? (
              <VirtualList
                items={matches}
                rowHeight={60}
                label={t('instruments')}
                resetKey={`${deferredQuery}:${sourceFilter}:${tagFilter}`}
                className="max-h-[55dvh]"
                getKey={marketSymbolKey}
              >
                {(symbol, index) => (
                  <ControlButton
                    key={marketSymbolKey(symbol)}
                    type="button"
                    aria-label={
                      `${t('symbol')} ` +
                      symbol.name +
                      (symbol.server || symbol.sourceLabel || symbol.source
                        ? ' · ' +
                          marketSourceLabel(
                            symbol.source,
                            symbol.server,
                            symbol.sourceLabel,
                          )
                        : '')
                    }
                    aria-pressed={
                      selectedSymbol
                        ? matchesMarketSymbol(symbol, selectedSymbol)
                        : undefined
                    }
                    onClick={() => onSelect(marketSymbolKey(symbol))}
                    data-first-result={index === 0 ? 'true' : undefined}
                    className={cn(
                      'flex h-full w-full items-center justify-between gap-3 rounded px-3 py-2.5 text-left hover:bg-secondary',
                      matchesMarketSymbol(symbol, selectedSymbol) &&
                        'bg-primary/10 text-primary',
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="grid size-7 shrink-0 place-items-center rounded-full border border-border bg-background">
                        <SourceIcon
                          logoUrl={symbol.logoUrl}
                          size={18}
                        />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold">
                          {symbol.name}
                        </span>
                        {symbol.displayName && symbol.displayName !== symbol.name && (
                          <span className="block truncate text-[11px] text-muted-foreground">
                            {symbol.displayName}
                          </span>
                        )}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      {(symbol.server || symbol.sourceLabel || symbol.source) && (
                        <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {marketSourceLabel(
                            symbol.source,
                            symbol.server,
                            symbol.sourceLabel,
                          )}
                        </span>
                      )}
                      {symbol.category && (
                        <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                          {symbol.category}
                        </span>
                      )}
                      {matchesMarketSymbol(symbol, selectedSymbol) && (
                        <Check className="h-3.5 w-3.5" />
                      )}
                    </span>
                  </ControlButton>
                )}
              </VirtualList>
            ) : (
              <p
                role={submitted ? 'alert' : 'status'}
                className="px-4 py-6 text-center text-xs text-muted-foreground"
              >
                {symbols.length
                  ? 'No symbols match “' + query + '”.'
                  : 'No broker symbols available.'}
              </p>
            )}
          </div>
          <div className="border-t border-border px-4 py-2 text-[10px] text-muted-foreground">
            <TerminalText label={'Enter selects the first match · Esc to cancel'} />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
