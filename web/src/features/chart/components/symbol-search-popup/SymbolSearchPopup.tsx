import { useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import { useVirtualWindow } from '../../../../shared/ui/virtual-list/useVirtualWindow.ts';
import { Check, CornerDownLeft, LayoutGrid, Search, SearchX, X } from 'lucide-react';

import {
  Button,
  Input,
  Modal,
  ScrollArea,
  Select,
  SkeletonBlock,
} from '../../../../shared/ui/index.ts';

import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { cn } from '../../../../shared/lib/cn.ts';
import type { MarketSymbol } from '../../../market-data/api.ts';
import type { MarketSourceOption } from '../../../market-data/source.ts';
import type { MarketTagOption } from '../../../market-data/symbolTags.ts';
import { marketSourceLabel, MT5_SOURCE } from '../../../market-data/source.ts';
import { searchEntryKey, type SearchEntry, type SearchGroup } from './searchModel.ts';

import {
  SourceFilterStrip,
  SourceIcon,
} from '../source-filter-strip/SourceFilterStrip.tsx';
import './symbol-search-popup.css';

const ROW_HEIGHT = 44;
const ALL_CATEGORIES = '__all_categories__';
const GROUP_LABEL_HEIGHT = 34;

export function SymbolSearchPopup({
  symbol,
  query,
  groups,
  flat,
  sourceOptions,
  sourceFilter,
  tagOptions,
  tagFilter,
  active,
  error,
  loading,
  onQueryChange,
  onSourceFilterChange,
  onTagFilterChange,
  onActiveChange,
  onChoose,
  onClose,
}: {
  symbol: string;
  query: string;
  groups: readonly SearchGroup[];
  /** Every entry of `groups` in keyboard order. */
  flat: readonly SearchEntry[];
  sourceOptions: readonly MarketSourceOption[];
  sourceFilter: string;
  tagOptions: readonly MarketTagOption[];
  tagFilter: string;
  active: number;
  error: string;
  loading: boolean;
  onQueryChange: (query: string) => void;
  onSourceFilterChange: (source: string) => void;
  onTagFilterChange: (tag: string) => void;
  onActiveChange: (index: number) => void;
  onChoose: (entry: SearchEntry) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();

  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const resultId = (index: number) => `${listId}-result-${index}`;
  const groupLabel = (group: SearchGroup) =>
    group.id === 'workspaces'
      ? t('workspacesGroup')
      : query
        ? t('instruments')
        : t('recentAndMarkets');
  const [firstGroup, ...laterGroups] = groups;
  const height = Math.min(
    Math.max(flat.length, 3) * ROW_HEIGHT + laterGroups.length * GROUP_LABEL_HEIGHT,
    360,
  );

  const slots = useMemo(() => {
    const result: Array<
      | { kind: 'heading'; group: SearchGroup }
      | { kind: 'entry'; entry: SearchEntry; index: number; group: SearchGroup }
    > = [];
    let index = 0;
    for (const [groupIndex, group] of groups.entries()) {
      if (groupIndex > 0) {
        result.push({ kind: 'heading', group });
      }
      for (const entry of group.entries) {
        result.push({ kind: 'entry', entry, index: index++, group });
      }
    }

    return result;
  }, [groups]);
  const sizes = useMemo(
    () =>
      slots.map((slot) => (slot.kind === 'heading' ? GROUP_LABEL_HEIGHT : ROW_HEIGHT)),
    [slots],
  );
  const entrySlots = useMemo(
    () => slots.flatMap((slot, index) => (slot.kind === 'entry' ? [index] : [])),
    [slots],
  );
  const { viewportRef, indices, offsets, totalSize, scrollToIndex } = useVirtualWindow({
    count: slots.length,
    rowHeight: ROW_HEIGHT,
    sizes,
    resetKey: `${query}:${sourceFilter}:${tagFilter}`,
    retainIndices: entrySlots[active] === undefined ? [] : [entrySlots[active]!],
  });
  const pendingFocus = useRef<number | null>(null);
  useEffect(() => {
    if (entrySlots[active] !== undefined) {
      scrollToIndex(entrySlots[active]!);
    }
  }, [active, entrySlots, scrollToIndex]);
  useLayoutEffect(() => {
    if (pendingFocus.current !== null) {
      const element = document.getElementById(`${listId}-result-${pendingFocus.current}`);
      if (element) {
        element.focus({ preventScroll: true });
        pendingFocus.current = null;
      }
    }
  }, [indices, listId]);
  const move = (index: number, delta: number, focus = false) => {
    if (!flat.length || loading) {
      return;
    }
    const next = Math.max(0, Math.min(flat.length - 1, index + delta));
    if (focus) {
      pendingFocus.current = next;
    }
    onActiveChange(next);
    scrollToIndex(entrySlots[next]!);
    if (focus) {
      const target = document.getElementById(resultId(next));
      if (target) {
        target.focus({ preventScroll: true });
        pendingFocus.current = null;
      }
    }
  };

  return (
    <Modal
      hideTrigger
      hideFooter
      isOpen
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      label={t('searchSymbol')}
      title={t('searchSymbol')}
      closeLabel={t('close')}
      className="symbol-search-dialog"
      bodyClassName="symbol-search-dialog__body"
      backdropClassName="backdrop-blur-sm"
    >
      {/* Search input */}
      <div className="symbol-search-dialog__search">
        <Search
          size={13}
          strokeWidth={1.7}
          aria-hidden="true"
        />

        <Input
          label={t('searchSymbol')}
          labelHidden
          className="symbol-search-dialog__field"
          value={query}
          onChange={onQueryChange}
          placeholder={t('symbolSearchPlaceholder')}
          inputProps={{
            ref: inputRef,
            autoFocus: true,
            autoComplete: 'off',
            spellCheck: false,
            'aria-controls': listId,

            onKeyDown: (event) => {
              if (event.nativeEvent.isComposing) {
                return;
              }

              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();

                move(active, event.key === 'ArrowDown' ? 1 : -1);
              }

              if (event.key === 'Enter' && flat[active] && !loading) {
                event.preventDefault();

                onChoose(flat[active]!);
              }
            },
          }}
        />

        {query && (
          <Button
            isIconOnly
            variant="ghost"
            className="symbol-search-dialog__clear"
            aria-label={t('clearSymbolSearch')}
            onPress={() => {
              onQueryChange('');
              inputRef.current?.focus();
            }}
          >
            <X
              size={12}
              strokeWidth={1.7}
            />
          </Button>
        )}
      </div>

      {(sourceOptions.length > 0 || tagOptions.length > 0) && (
        <div className="symbol-search-dialog__filters">
          {!!sourceOptions.length && (
            <SourceFilterStrip
              options={sourceOptions}
              value={sourceFilter}
              onChange={onSourceFilterChange}
            />
          )}
          {!!tagOptions.length && (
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
              onChange={(value) =>
                onTagFilterChange(value === ALL_CATEGORIES ? '' : value)
              }
              className="symbol-search-dialog__category-select"
              triggerClassName="symbol-search-dialog__category-trigger"
              popoverClassName="symbol-search-dialog__category-popover"
            />
          )}
        </div>
      )}

      {/* Section label */}
      <div className="symbol-search-dialog__section">
        <span>
          {firstGroup
            ? groupLabel(firstGroup)
            : query
              ? t('instruments')
              : t('recentAndMarkets')}
        </span>

        <span>{firstGroup?.entries.length ?? 0}</span>
      </div>

      {/* Shared ScrollArea */}
      <ScrollArea
        label={t('instruments')}
        className="symbol-search-dialog__results"
        autoPadding
        scrollbarGap={2}
        aria-busy={loading}
        viewportRef={viewportRef}
        style={{ height }}
      >
        <div
          id={listId}
          className="symbol-search-dialog__list"
        >
          {loading ? (
            <div
              className="symbol-search-dialog__loading"
              role="status"
              aria-label={t('loadingSymbols')}
            >
              {[0, 1, 2].map((index) => (
                <div
                  className="symbol-search-dialog__skeleton"
                  key={index}
                >
                  <SkeletonBlock
                    width={34}
                    height={34}
                  />

                  <div>
                    <SkeletonBlock
                      width={100}
                      height={12}
                    />

                    <SkeletonBlock
                      width={170}
                      height={9}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ height: totalSize, position: 'relative' }}>
              {groups.map((group) => (
                <div
                  key={group.id}
                  role="group"
                  aria-label={groupLabel(group)}
                >
                  {indices
                    .filter((slotIndex) => slots[slotIndex]!.group === group)
                    .map((slotIndex) => {
                      const slot = slots[slotIndex]!;
                      if (slot.kind === 'heading') {
                        return (
                          <div
                            key={`heading-${slot.group.id}`}
                            className="symbol-search-dialog__section symbol-search-dialog__section--inline"
                            style={{
                              position: 'absolute',
                              top: offsets[slotIndex],
                              width: '100%',
                            }}
                          >
                            <span>{groupLabel(slot.group)}</span>
                            <span>{slot.group.entries.length}</span>
                          </div>
                        );
                      }
                      const { entry, index } = slot;
                      const selected = index === active;
                      const current =
                        entry.kind === 'workspace'
                          ? entry.active
                          : entry.symbol.id === symbol;

                      return (
                        <div
                          key={searchEntryKey(entry)}
                          style={{
                            position: 'absolute',
                            top: offsets[slotIndex],
                            height: ROW_HEIGHT,
                            width: '100%',
                          }}
                        >
                          <Button
                            id={resultId(index)}
                            aria-pressed={selected}
                            aria-current={current ? 'true' : undefined}
                            excludeFromTabOrder={!selected}
                            variant="ghost"
                            className={cn(
                              'symbol-search-result',
                              entry.kind === 'workspace' &&
                                'symbol-search-result--workspace',
                            )}
                            data-active={selected}
                            onFocus={() => onActiveChange(index)}
                            onKeyDown={(event) => {
                              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                                event.preventDefault();

                                move(index, event.key === 'ArrowDown' ? 1 : -1, true);
                              }
                            }}
                            onPress={() => onChoose(entry)}
                          >
                            {entry.kind === 'workspace' ? (
                              <WorkspaceRow
                                entry={entry}
                                selected={selected}
                              />
                            ) : (
                              <SymbolRow
                                item={entry.symbol}
                                current={current}
                                selected={selected}
                              />
                            )}
                          </Button>
                        </div>
                      );
                    })}
                </div>
              ))}
            </div>
          )}

          {/* Empty state */}
          {!loading && !flat.length && (
            <div
              className="symbol-search-dialog__empty"
              role={error ? 'alert' : 'status'}
            >
              <SearchX
                size={22}
                aria-hidden="true"
              />

              <strong>{error || t('noSymbolResults')}</strong>

              {!error && <p>{t('symbolSearchEmptyHint')}</p>}
            </div>
          )}
        </div>
      </ScrollArea>

      {/* Keyboard shortcuts */}
      <footer className="symbol-search-dialog__footer">
        <span>
          <kbd>↑ ↓</kbd>
          {t('navigate')}
        </span>

        <span>
          <kbd>↵</kbd>
          {t('open')}
        </span>

        <span>
          <kbd>Esc</kbd>
          {t('close')}
        </span>
      </footer>
    </Modal>
  );
}

function SymbolRow({
  item,
  current,
  selected,
}: {
  item: MarketSymbol;
  current: boolean;
  selected: boolean;
}) {
  const { t } = useI18n();

  return (
    <>
      <span
        className="symbol-search-result__icon"
        aria-hidden="true"
      >
        <SourceIcon
          logoUrl={item.logoUrl}
          size={16}
        />
      </span>

      <span className="symbol-search-result__identity">
        <strong>{item.name}</strong>

        <span>{item.displayName ?? item.category ?? t('instrument')}</span>
      </span>

      <span className="symbol-search-result__meta">
        {(item.source !== MT5_SOURCE || item.server || item.sourceLabel) && (
          <span className="symbol-search-result__source">
            {marketSourceLabel(item.source, item.server, item.sourceLabel)}
          </span>
        )}

        {item.category && <span>{item.category}</span>}

        {current ? (
          <Check
            size={14}
            aria-label={t('currentSymbol')}
          />
        ) : selected ? (
          <CornerDownLeft
            size={14}
            aria-hidden="true"
          />
        ) : null}
      </span>
    </>
  );
}

function WorkspaceRow({
  entry,
  selected,
}: {
  entry: Extract<SearchEntry, { kind: 'workspace' }>;
  selected: boolean;
}) {
  const { t } = useI18n();
  const badge = entry.active
    ? t('workspaceActiveBadge')
    : entry.open
      ? t('workspaceOpenBadge')
      : null;

  return (
    <>
      <span
        className="symbol-search-result__icon"
        aria-hidden="true"
      >
        <LayoutGrid size={17} />
      </span>

      <span className="symbol-search-result__identity">
        <strong>{entry.name}</strong>

        <span>{entry.paneSummary}</span>
      </span>

      <span className="symbol-search-result__meta">
        {badge && (
          <span
            className="symbol-search-result__badge"
            data-active={entry.active}
          >
            {badge}
          </span>
        )}

        {selected && !entry.active && (
          <span className="symbol-search-result__action">
            <CornerDownLeft
              size={14}
              aria-hidden="true"
            />
            <span className="sr-only">
              {entry.open ? t('switchWorkspace') : t('openWorkspace')}
            </span>
          </span>
        )}
      </span>
    </>
  );
}
