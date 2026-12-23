import { useDeferredValue, useMemo, useState } from 'react';

import { ApiError } from '../../../../shared/api/http.ts';
import { Alert, Chip, Input, Select } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { MarketSymbol } from '../../../market-data/api.ts';
import { resolveMapping, suggestMapping } from '../../api.ts';
import { sortedSources, symbolCode, symbolProvider } from '../../model/dataSource.ts';
import { EMPTY_RULES, normalizeRules, priceNotice } from '../../model/mapping.ts';
import { routeRules } from '../../model/tradeRoutes.ts';
import type {
  MappingRules,
  MappingSuggestion,
  ResolveResponse,
  SummaryDataSource,
} from '../../types.ts';
import { useTradeRoutes } from '../../hooks/useTradeRoutes.ts';
import { TradeRouteMap } from '../trade-route-map/TradeRouteMap.tsx';
import './trade-route-editor.css';

function message(error: unknown) {
  return error instanceof ApiError && error.code
    ? `${error.code}: ${error.message}`
    : error instanceof Error
      ? error.message
      : String(error);
}

const fold = (value: string) => value.toLocaleUpperCase();

function sourceProvider(symbol: MarketSymbol) {
  return symbol.id.includes(':') ? symbolProvider(symbol.id) : symbol.source || 'mt5';
}

export function TradeRouteEditor({
  instanceId,
  accountName,
  accountLogo,
  activeSymbol,
  sources,
  symbols,
}: {
  instanceId: string;
  accountName: string;
  accountLogo?: string;
  activeSymbol: string;
  sources: readonly SummaryDataSource[];
  symbols: readonly MarketSymbol[];
}) {
  const { t } = useI18n();
  const { document, loading, error: loadError, save, reload } = useTradeRoutes();
  const activeProvider = symbolProvider(activeSymbol);
  const chartSources = useMemo(() => sortedSources(sources), [sources]);
  const initialSource =
    chartSources.find((source) =>
      (source.providerIds ?? [source.providerId]).includes(activeProvider),
    )?.providerId ??
    chartSources[0]?.providerId ??
    '';
  const [sourceId, setSourceId] = useState(initialSource);
  const [search, setSearch] = useState('');
  const [savingSymbol, setSavingSymbol] = useState('');
  const [suggestingSymbol, setSuggestingSymbol] = useState('');
  const [saved, setSaved] = useState(false);
  const [resolvedMapping, setResolvedMapping] = useState<{
    key: string;
    value: ResolveResponse;
  } | null>(null);
  const [editingKey, setEditingKey] = useState('');
  const [suggestionState, setSuggestionState] = useState<{
    key: string;
    value: MappingSuggestion | null;
  } | null>(null);
  const [selectedBySymbol, setSelectedBySymbol] = useState<Record<string, string>>({});
  const selectedSource = chartSources.find((source) => source.providerId === sourceId);
  const sourceIds = useMemo(
    () => selectedSource?.providerIds ?? (sourceId ? [sourceId] : []),
    [selectedSource?.providerIds, sourceId],
  );
  const sourceSymbols = useMemo(() => {
    const rows = new Map<string, MarketSymbol>();
    for (const symbol of symbols) {
      if (!sourceIds.includes(sourceProvider(symbol))) {
        continue;
      }
      const code = symbol.code?.trim() || symbolCode(symbol.id);
      if (code && !rows.has(fold(code))) {
        rows.set(fold(code), symbol);
      }
    }

    return [...rows.values()].sort((left, right) =>
      symbolCode(left.id).localeCompare(symbolCode(right.id)),
    );
  }, [sourceIds, symbols]);
  const existing = useMemo(() => {
    for (const id of sourceIds) {
      const rules = routeRules(document?.routes ?? [], id, instanceId);
      if (rules) {
        return normalizeRules(rules);
      }
    }

    return null;
  }, [document, instanceId, sourceIds]);
  const routeKey = JSON.stringify([sourceId, instanceId, existing ?? null]);
  const [errorState, setErrorState] = useState({ routeKey, value: '' });
  const error = errorState.routeKey === routeKey ? errorState.value : '';
  const setError = (value: string) => setErrorState({ routeKey, value });
  const ready = !!document && !loading && !savingSymbol;
  const deferredSearch = useDeferredValue(search.trim().toLocaleLowerCase());
  const searchIndex = useMemo(
    () =>
      sourceSymbols.map((symbol) => ({
        symbol,
        text: `${symbol.code?.trim() || symbolCode(symbol.id)} ${symbol.displayName ?? symbol.name}`.toLocaleLowerCase(),
      })),
    [sourceSymbols],
  );
  const visibleSymbols = useMemo(
    () =>
      searchIndex
        .filter((item) => item.text.includes(deferredSearch))
        .map((item) => item.symbol),
    [searchIndex, deferredSearch],
  );
  const symbolById = useMemo(
    () => new Map(sourceSymbols.map((symbol) => [symbol.id, symbol])),
    [sourceSymbols],
  );
  const explicitPairs = useMemo(
    () =>
      new Map(
        Object.entries(existing?.pairs ?? {}).map(([code, target]) => [
          fold(code),
          target,
        ]),
      ),
    [existing],
  );
  const sourceOptions = chartSources.map((source) => ({
    value: source.providerId,
    label: source.name,
    group: t('copyChartSources'),
  }));
  const resolvedForSource = resolvedMapping?.key.startsWith(`${sourceId}:`)
    ? resolvedMapping.value
    : null;
  const resolvedNotice = priceNotice(resolvedForSource?.price);

  const saveRules = async (rules: MappingRules) => {
    if (!document || !sourceIds.length) {
      return;
    }
    const replacing = new Set(sourceIds);
    const routes = document.routes.filter(
      (route) =>
        !(replacing.has(route.sourceId) && route.targetInstanceId === instanceId),
    );
    if (Object.keys(rules.pairs).length > 0 || rules.prefix || rules.suffix) {
      routes.push(
        ...sourceIds.map((id) => ({
          sourceId: id,
          targetInstanceId: instanceId,
          rules,
        })),
      );
    }
    await save(routes);
  };

  const openMapping = async (symbol: MarketSymbol, preferredTarget?: string) => {
    const code = symbol.code?.trim() || symbolCode(symbol.id);
    const key = `${sourceId}:${fold(code)}`;
    setError('');
    setEditingKey(key);
    setSuggestionState(null);
    setSuggestingSymbol(key);
    try {
      const response = await suggestMapping(instanceId, [code]);
      const suggestion =
        response.suggestions.find((item) => fold(item.dataSymbol) === fold(code)) ??
        response.suggestions[0] ??
        null;

      setSuggestionState({ key, value: suggestion });
      const currentMapping =
        explicitPairs.get(fold(code)) ||
        (existing?.prefix || existing?.suffix
          ? `${existing.prefix}${code}${existing.suffix}`
          : null);
      if (!suggestion?.candidates.length) {
        // Unusual broker names: the user types the exact symbol; Core verifies it
        // exists on the trading account before the pair is saved.
        setError(t('copyNoTradeSymbolCandidates'));
        setSelectedBySymbol((current) => ({
          ...current,
          [key]: preferredTarget ?? currentMapping ?? '',
        }));

        return;
      }
      const initial =
        preferredTarget ??
        currentMapping ??
        suggestion.current.tradeSymbol ??
        suggestion.candidates[0]?.symbol ??
        '';
      setSelectedBySymbol((current) => ({ ...current, [key]: initial }));
    } catch (reason) {
      // The trading account may be offline or slow to list symbols: keep the
      // row usable by letting the user type the exact trade symbol.
      setSuggestionState({ key, value: null });
      setSelectedBySymbol((current) => ({
        ...current,
        [key]: current[key] ?? preferredTarget ?? '',
      }));
      setError(
        reason instanceof ApiError && reason.code === 'instance_unavailable'
          ? t('copyTradingAccountOffline')
          : message(reason),
      );
    } finally {
      setSuggestingSymbol('');
    }
  };

  const connectSymbol = async (symbol: MarketSymbol) => {
    const code = symbol.code?.trim() || symbolCode(symbol.id);
    const key = `${sourceId}:${fold(code)}`;
    const tradeSymbol = selectedBySymbol[key]?.trim();
    if (!tradeSymbol) {
      setError(t('copySelectTradeSymbol'));

      return;
    }

    setSavingSymbol(key);
    setError('');
    setSaved(false);
    try {
      const resolved = await resolveMapping(
        instanceId,
        symbol.id,
        undefined,
        tradeSymbol,
      );
      const rules = normalizeRules(existing ?? EMPTY_RULES);
      const pairs = Object.fromEntries(
        Object.entries(rules.pairs).filter(([source]) => fold(source) !== fold(code)),
      );
      await saveRules({ ...rules, pairs: { ...pairs, [code]: tradeSymbol } });
      setResolvedMapping({ key, value: resolved });
      setEditingKey('');
      setSaved(true);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setSavingSymbol('');
    }
  };

  const disconnectSymbol = async (symbol: MarketSymbol) => {
    const code = symbol.code?.trim() || symbolCode(symbol.id);
    setSavingSymbol(`${sourceId}:${fold(code)}`);
    setError('');
    setSaved(false);
    try {
      const rules = normalizeRules(existing ?? EMPTY_RULES);
      const pairs = Object.fromEntries(
        Object.entries(rules.pairs).filter(([source]) => fold(source) !== fold(code)),
      );
      await saveRules({ ...rules, pairs });
      setEditingKey('');
      setSaved(true);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setSavingSymbol('');
    }
  };

  const mapRows = useMemo(
    () =>
      visibleSymbols.map((symbol) => {
        const code = symbol.code?.trim() || symbolCode(symbol.id);
        const key = `${sourceId}:${fold(code)}`;
        const target =
          explicitPairs.get(fold(code)) ||
          (existing?.prefix || existing?.suffix
            ? `${existing.prefix}${code}${existing.suffix}`
            : null);
        const suggestion = suggestionState?.key === key ? suggestionState.value : null;
        const selected = selectedBySymbol[key] ?? '';

        return {
          id: symbol.id,
          code,
          description: symbol.displayName,
          target,
          selected,
          options: [
            ...new Set([
              ...(suggestion?.candidates ?? []).map((candidate) => candidate.symbol),
              ...(target ? [target] : []),
              ...(selected ? [selected] : []),
            ]),
          ].map((value) => ({ value, label: value })),
          manual:
            editingKey === key &&
            suggestingSymbol !== key &&
            suggestionState?.key === key &&
            !suggestion?.candidates.length,
          editing: editingKey === key,
          busy: suggestingSymbol === key || savingSymbol === key,
          removable: explicitPairs.has(fold(code)),
          error: editingKey === key && !!error,
        };
      }),
    [
      visibleSymbols,
      sourceId,
      existing,
      explicitPairs,
      suggestionState,
      selectedBySymbol,
      editingKey,
      suggestingSymbol,
      savingSymbol,
      error,
    ],
  );

  return (
    <div
      className="trade-route-editor"
      data-testid={`trade-route-${sourceId}-${instanceId}`}
    >
      {(loadError || error) && (
        <Alert
          status="danger"
          title={t('copyMappingError')}
          action={
            loadError
              ? { label: t('retry'), onPress: () => void reload().catch(() => {}) }
              : undefined
          }
        >
          {error || loadError}
        </Alert>
      )}
      <div className="trade-route-editor__connection">
        <Select
          label={t('copyChartSource')}
          value={sourceId}
          options={sourceOptions}
          onChange={(value) => {
            setSourceId(value);
            setEditingKey('');
            setSaved(false);
          }}
          isDisabled={!!savingSymbol || !sourceOptions.length}
        />
        <Input
          label={t('copyFilterChartSymbols')}
          labelHidden
          placeholder={t('copyFilterChartSymbols')}
          value={search}
          onChange={setSearch}
          isDisabled={!sourceSymbols.length}
        />
        {saved && <Chip color="success">{t('saved')}</Chip>}
      </div>
      <p className="trade-route-editor__hint">{t('copyRouteMappingHint')}</p>
      {visibleSymbols.length ? (
        <TradeRouteMap
          sourceId={sourceId}
          sourceName={selectedSource?.name ?? t('copyChartSource')}
          sourceLogo={selectedSource?.logoUrl}
          accountName={accountName}
          accountLogo={accountLogo}
          ready={ready}
          resetKey={`${sourceId}:${deferredSearch}`}
          rows={mapRows}
          onOpen={(id, target) => {
            const symbol = symbolById.get(id);
            if (symbol) {
              void openMapping(symbol, target);
            }
          }}
          onSelect={(id, target) => {
            const symbol = symbolById.get(id);
            if (symbol) {
              const key = `${sourceId}:${fold(symbol.code?.trim() || symbolCode(symbol.id))}`;
              setSelectedBySymbol((current) => ({ ...current, [key]: target }));
            }
          }}
          onConnect={(id) => {
            const symbol = symbolById.get(id);
            if (symbol) {
              void connectSymbol(symbol);
            }
          }}
          onDisconnect={(id) => {
            const symbol = symbolById.get(id);
            if (symbol) {
              void disconnectSymbol(symbol);
            }
          }}
          onCancel={() => setEditingKey('')}
        />
      ) : (
        <p className="trade-route-editor__empty">{t('copyNoChartSymbols')}</p>
      )}
      {resolvedForSource && resolvedNotice.kind !== 'unavailable' && (
        <p className="trade-route-editor__hint">
          {resolvedForSource.dataSymbol} →{' '}
          <strong>{resolvedForSource.tradeSymbol}</strong>
          {` · ${t('copyOffset')} ${resolvedNotice.offset} (${resolvedNotice.offsetPercent.toFixed(3)}%)`}
        </p>
      )}
      {resolvedNotice.kind === 'warning' && (
        <Alert
          status="warning"
          title={t('copyPriceOffsetTitle')}
        >
          {t('copyPriceOffsetHint')}
        </Alert>
      )}
      {suggestionState?.key === editingKey && suggestionState.value && (
        <p className="trade-route-editor__hint">
          {suggestionState.value.status === 'exact'
            ? t('copySuggestExact')
            : suggestionState.value.status === 'unique'
              ? t('copySuggestUnique')
              : suggestionState.value.status === 'ambiguous'
                ? t('copySuggestAmbiguous')
                : t('copySuggestNone')}
        </p>
      )}
    </div>
  );
}
