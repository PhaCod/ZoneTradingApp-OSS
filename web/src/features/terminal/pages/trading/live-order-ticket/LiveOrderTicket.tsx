import { useEffect, useMemo, useRef, useState } from 'react';
import { useSymbolPriceOffset } from '../../../hooks/useSymbolPriceOffset.ts';
import { useTradeSymbolMapping } from '../../../hooks/useTradeSymbolMapping.ts';
import { TradeRouteNotice } from '../trade-route-notice/TradeRouteNotice.tsx';
import { OrderReviewDialog } from '../order-review-dialog/OrderReviewDialog.tsx';
import type { OrderReviewState } from '../order-review-dialog/types.ts';
import { getCurrentTradeRoutes } from '../../../../copy-trading/hooks/useTradeRoutes.ts';
import { tradingBlockKey } from '../../../../copy-trading/model/legs.ts';
import { resolveTradeSymbol } from '../../../../copy-trading/model/tradeRoutes.ts';
import type {
  DirectOrderRecord,
  ResolveResponse,
} from '../../../../copy-trading/types.ts';
import { useSession } from '../../../../auth/session.ts';
import { isTradableSymbol } from '../../../../market-data/source.ts';
import {
  sendLiveTrade,
  useLiveTradingStore,
  type Mt5Account,
} from '../../../services/liveTrading.ts';
import type { ReplayOrderInput } from '../../../services/replayTradingStore.ts';
import type { Symbol } from '../../../services/schemas.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import { liveExecutionPort, placeBatch } from '../../../services/orderBatch.ts';
import { GridBatchReview } from '../grid-batch-review/GridBatchReview.tsx';
import { useGridBatchReview } from '../grid-batch-review/useGridBatchReview.ts';
import { liveOverlayBook } from '../live-order-overlay/helpers.ts';
import { OrderTicket } from '../replay-order-ticket/ReplayOrderTicket.tsx';
import { useI18n } from '../../../../../shared/i18n/useI18n.ts';
import { Alert, Chip } from '../../../../../shared/ui/index.ts';
import { getDirectOrder, placeDirectOrder } from '../../../../copy-trading/api.ts';
import { useTradingSummary } from '../../../../copy-trading/hooks/useTradingSummary.ts';
import { createRequestId } from '../../../../copy-trading/model/requestId.ts';
import { DirectOrderLegResults } from '../../../../copy-trading/components/direct-order-leg-results/DirectOrderLegResults.tsx';
import { OrderTargetSelect } from '../../../../copy-trading/components/order-target-select/OrderTargetSelect.tsx';

function readOneClick(key: string, fallback: boolean): boolean {
  try {
    const saved = window.localStorage.getItem(key);

    return saved === null ? fallback : saved === 'true';
  } catch {
    return fallback;
  }
}

function writeOneClick(key: string, value: boolean) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    /* unavailable storage: the choice lasts for this page only */
  }
}

export interface ConnectedBrokerTarget {
  providerId: string;
  label?: string;
  connected?: boolean;
}

const SYMBOL_PREFIX_RE = /^([a-z][a-z0-9-]{1,23}):(.+)$/;
const NAMED_MT5_SOURCE_RE = /^mt5-[a-z0-9]{1,16}$/i;

const BROKER_TARGET_LABELS: Readonly<Record<string, string>> = {
  binance: 'Binance Spot',
  'binance-futures': 'Binance Futures',
  'vn-stock': 'DNSE',
  'vn-dnse': 'DNSE',
  'vn-ssi': 'SSI',
  okx: 'OKX',
  bybit: 'Bybit',
  bitget: 'Bitget',
  gate: 'Gate.io',
  alpaca: 'Alpaca',
  mt5: 'MT5',
};

function extractSymbolSource(symbol: string, symbolInfo?: Symbol): string {
  const fromInfo = symbolInfo?.source?.trim().toLowerCase();
  if (fromInfo) {
    return fromInfo;
  }
  const match = SYMBOL_PREFIX_RE.exec(symbol.trim());

  return match?.[1]?.toLowerCase() ?? 'mt5';
}

function isNonMt5Source(source: string): boolean {
  return source !== 'mt5' && !NAMED_MT5_SOURCE_RE.test(source);
}

function findConnectedBroker(
  source: string,
  connectedBrokers?: readonly ConnectedBrokerTarget[],
): ConnectedBrokerTarget | undefined {
  if (!connectedBrokers?.length) {
    return undefined;
  }
  const candidates =
    source === 'vn-stock' ? ['vn-dnse', 'vn-ssi', 'vn-stock'] : [source];

  return connectedBrokers.find(
    (entry) =>
      entry.connected !== false &&
      candidates.includes(entry.providerId.trim().toLowerCase()),
  );
}

function resolveExecutionTarget({
  mode,
  symbol,
  symbolInfo,
  connectedBrokers,
}: {
  mode: 'paper' | 'live';
  symbol: string;
  symbolInfo?: Symbol;
  connectedBrokers?: readonly ConnectedBrokerTarget[];
}) {
  const source = extractSymbolSource(symbol, symbolInfo);
  if (mode === 'paper') {
    return {
      label: 'Paper (Virtual)',
      color: 'accent' as const,
      source,
      isNonMt5: isNonMt5Source(source),
      brokerConnected: false,
    };
  }
  if (isNonMt5Source(source)) {
    const matched = findConnectedBroker(source, connectedBrokers);
    const providerKey = matched?.providerId.trim().toLowerCase() ?? source;
    const label =
      matched?.label?.trim() ||
      BROKER_TARGET_LABELS[providerKey] ||
      BROKER_TARGET_LABELS[source] ||
      source.toUpperCase();

    return {
      label,
      color: 'success' as const,
      source,
      isNonMt5: true,
      brokerConnected: !!matched,
    };
  }

  return {
    label: 'MT5',
    color: 'success' as const,
    source: 'mt5',
    isNonMt5: false,
    brokerConnected: true,
  };
}

export function LiveOrderTicket({
  symbol,
  symbolInfo,
  oneClick = false,
  connectedBrokers,
}: {
  symbol: string;
  symbolInfo?: Symbol;
  oneClick?: boolean;
  connectedBrokers?: readonly ConnectedBrokerTarget[];
}) {
  const priceOffset = useSymbolPriceOffset(symbol);
  const account = useLiveTradingStore((s) => s.account);
  const mode = useLiveTradingStore((s) => s.mode);
  const error = useLiveTradingStore((s) => s.error);
  const tick = useTradingStore((s) => s.ticks[symbol]);
  const livePositions = useLiveTradingStore((s) => s.positions);
  const session = useSession();
  const owner = session?.user.id ?? 'guest';
  const { t } = useI18n();
  const {
    summary,
    error: summaryError,
    loading: summaryLoading,
  } = useTradingSummary(!!session);
  const [targetAccounts, setTargetAccounts] = useState<string[]>([]);
  const selectedAccounts = useMemo(
    () =>
      (summary?.tradeAccounts ?? []).filter((item) =>
        targetAccounts.includes(item.instanceId),
      ),
    [summary, targetAccounts],
  );
  const accountName = (id: string) => {
    const item = summary?.tradeAccounts.find((entry) => entry.instanceId === id);

    return item?.name || item?.server || t('copyUnknownState');
  };
  const [directResultState, setDirectResultState] = useState<{
    owner: string;
    record: DirectOrderRecord;
  } | null>(null);
  const directResult =
    directResultState?.owner === owner ? directResultState.record : null;
  const directRequestId = directResult?.requestId;
  const [directPollError, setDirectPollError] = useState('');
  const setDirectResult = (record: DirectOrderRecord | null) => {
    setDirectResultState(record ? { owner, record } : null);
    setDirectPollError('');
  };
  const directPending =
    directResult?.legs.some((leg) => leg.status === 'pending') ?? false;
  useEffect(() => {
    if (!directRequestId || !directPending) {
      return;
    }
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const record = await getDirectOrder(directRequestId);
        if (!active) {
          return;
        }
        setDirectResultState((current) =>
          current?.owner === owner && current.record.requestId === record.requestId
            ? { owner, record }
            : current,
        );
        setDirectPollError('');
        if (record.legs.some((leg) => leg.status === 'pending')) {
          timer = window.setTimeout(() => void poll(), 1200);
        }
      } catch (reason) {
        if (active) {
          setDirectPollError(reason instanceof Error ? reason.message : String(reason));
          timer = window.setTimeout(() => void poll(), 3000);
        }
      }
    };
    void poll();

    return () => {
      active = false;
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
    };
  }, [directPending, directRequestId, owner]);
  const executionTarget = useMemo(
    () => resolveExecutionTarget({ mode, symbol, symbolInfo, connectedBrokers }),
    [connectedBrokers, mode, symbol, symbolInfo],
  );
  // Read-only data sources never reach the broker; Core's 409 stays authoritative.
  const tradable = executionTarget.isNonMt5
    ? mode === 'paper' || executionTarget.brokerConnected
    : isTradableSymbol(symbolInfo ?? symbol, account?.instanceId);
  const route = useTradeSymbolMapping(symbol, account, mode);
  // Cluster legs reuse the overlay book's broker-specific instrument metadata.
  const clusterPositions = useMemo(
    () => liveOverlayBook(symbol, route.mapping?.tradeSymbol).positions,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [livePositions, symbol, symbolInfo, route.mapping?.tradeSymbol],
  );
  const port = useMemo(
    () =>
      account
        ? liveExecutionPort(account, (id) =>
            useLiveTradingStore.getState().orders.some((order) => order.id === id),
          )
        : null,
    [account],
  );
  const gridReview = useGridBatchReview((inputs, expected, mapping) =>
    placeBatch(
      liveExecutionPort(
        expected,
        (id) => useLiveTradingStore.getState().orders.some((order) => order.id === id),
        mapping?.tradeSymbol,
      ),
      inputs,
    ),
  );
  const preferenceKey = `zonetrading.one-click.${owner}.${account?.login ?? 'unknown'}.${account?.server ?? 'unknown'}.${account?.instanceId ? `${account.instanceId}.` : ''}${symbol}`;
  const [review, setReview] = useState<OrderReviewState | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  // One-click execution is device-local safety state: never synced through the
  // workspace or account preferences, re-read per account/symbol key.
  const [fastState, setFastState] = useState(() => ({
    key: preferenceKey,
    value: readOneClick(preferenceKey, oneClick),
  }));
  const fast =
    fastState.key === preferenceKey
      ? fastState.value
      : readOneClick(preferenceKey, oneClick);
  const setFast = (update: (value: boolean) => boolean) => {
    const value = update(fast);
    writeOneClick(preferenceKey, value);
    setFastState({ key: preferenceKey, value });
  };
  const pending = useRef<{
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
  } | null>(null);
  const cancel = () => {
    if (sending) {
      return;
    }
    pending.current?.reject(new Error('Order cancelled.'));
    pending.current = null;
    setReview(null);
  };
  useEffect(
    () => () => {
      pending.current?.reject(new Error('Order panel closed.'));
      pending.current = null;
    },
    [],
  );
  const execute = async (
    input: ReplayOrderInput,
    expected: Mt5Account,
    mapping?: ResolveResponse,
  ) =>
    sendLiveTrade(
      {
        action: 'place',
        symbol: input.instrument.symbol,
        side: input.side,
        kind: input.kind,
        quantity: input.quantity,
        price: input.price,
        stopLoss: input.stopLoss,
        takeProfit: input.takeProfit,
        targets: input.partialTakeProfits,
      },
      expected,
      mapping?.tradeSymbol,
    );
  const executeDirect = async (
    input: ReplayOrderInput,
    accountIds = selectedAccounts.map((item) => item.instanceId),
  ) => {
    if (input.partialTakeProfits?.length) {
      throw new Error(t('copyNoPartialTargets'));
    }
    if (input.instrument.symbol !== symbol) {
      throw new Error('Chart symbol changed. Review the order again.');
    }
    const routes = await getCurrentTradeRoutes();
    const accounts = (summary?.tradeAccounts ?? []).filter((item) =>
      accountIds.includes(item.instanceId),
    );
    if (accounts.length !== accountIds.length) {
      throw new Error(t('copyTargetAccountChanged'));
    }
    const targets = accounts.map((item) => {
      const source = input.instrument.symbol.split(':', 1)[0];
      const tradeSymbol =
        source === `mt5-${item.instanceId}`
          ? input.instrument.symbol.slice(source.length + 1)
          : resolveTradeSymbol(routes.routes, item.instanceId, input.instrument.symbol);

      return {
        instanceId: item.instanceId,
        tradeSymbol,
      };
    });
    const record = await placeDirectOrder({
      requestId: createRequestId('direct'),
      symbol: input.instrument.symbol,
      side: input.side,
      kind: input.kind,
      quantity: input.quantity,
      price: input.kind === 'MARKET' ? null : (input.price ?? null),
      stopLoss: input.stopLoss ?? null,
      takeProfit: input.takeProfit ?? null,
      targets,
      timeoutSeconds: 20,
      expectedMode: mode,
    });
    setDirectResult(record);
    const accepted = record.legs.some(
      (leg) => leg.status === 'ok' || leg.status === 'pending',
    );
    if (!accepted) {
      throw new Error(t('copyNoLegAccepted'));
    }

    return record;
  };
  const submit = async (input: ReplayOrderInput) => {
    if (targetAccounts.length) {
      if (!session || !summary) {
        throw new Error(t('copySignInRequired'));
      }
      if (!isTradableSymbol(input.instrument.symbol, targetAccounts[0])) {
        throw new Error('Trading is not available for this data source.');
      }
      if (fast) {
        return executeDirect(input);
      }
      setSendError('');
      setReview({
        input,
        account,
        priceOffset,
        targetAccounts: selectedAccounts.map((item) => item.instanceId),
      });

      return new Promise((resolve, reject) => {
        pending.current = { resolve, reject };
      });
    }
    if (!account) {
      throw new Error('MT5 account unavailable.');
    }
    if (!tradable) {
      throw new Error('Trading is not available for this data source.');
    }
    if (!route.ready) {
      throw new Error(route.error || t('copyLoading'));
    }
    if (fast) {
      return execute(input, account, route.mapping);
    }
    setSendError('');
    setReview({
      input,
      account,
      priceOffset,
      mapping: route.mapping,
      targetAccounts: [],
    });

    return new Promise((resolve, reject) => {
      pending.current = { resolve, reject };
    });
  };
  const confirm = async () => {
    if (!review || sending) {
      return;
    }
    setSending(true);
    try {
      if (review.input.instrument.symbol !== symbol) {
        throw new Error('Chart symbol changed. Review the order again.');
      }
      let result: unknown;
      if (review.targetAccounts.length) {
        result = await executeDirect(review.input, review.targetAccounts);
      } else if (review.account) {
        result = await execute(review.input, review.account, review.mapping);
      } else {
        throw new Error(t('copyTargetAccountChanged'));
      }
      pending.current?.resolve(result);
      pending.current = null;
      setReview(null);
    } catch (e) {
      setSendError(e instanceof Error ? e.message : 'MT5 order failed.');
      pending.current?.reject(
        e instanceof Error ? e : new Error('MT5 order failed.', { cause: e }),
      );
      pending.current = null;
      setReview(null);
    } finally {
      setSending(false);
    }
  };

  const directReady =
    targetAccounts.length > 0 &&
    !!session &&
    !!summary &&
    selectedAccounts.length === targetAccounts.length &&
    !summaryLoading &&
    !summaryError &&
    isTradableSymbol(symbol, targetAccounts[0]);

  return (
    <>
      <div
        className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground"
        data-testid="execution-target-badge"
      >
        <span>Execution</span>
        <Chip color={executionTarget.color}>{executionTarget.label}</Chip>
      </div>
      {!targetAccounts.length && route.required && account && (
        <TradeRouteNotice
          symbol={symbol}
          account={account}
          mapping={route.mapping}
          error={route.error}
          onRetry={route.reload}
        />
      )}
      <OrderTicket
        symbol={symbol}
        symbolInfo={symbolInfo}
        targetControl={
          (summary?.tradeAccounts.length ?? 0) > 0 ? (
            <OrderTargetSelect
              accounts={summary?.tradeAccounts ?? []}
              accountIds={targetAccounts}
              activeAccountId={account?.instanceId}
              isDisabled={sending}
              onChange={(accountIds) => {
                setTargetAccounts(accountIds);
                setDirectResult(null);
              }}
            />
          ) : undefined
        }
        execution={{
          quote: tick
            ? {
                symbol,
                bid: tick.bid,
                ask: tick.ask,
                timeMs: tick.timestamp,
                sequence: 0,
                last: 0,
                volume: 0,
              }
            : undefined,
          ready: targetAccounts.length
            ? directReady
            : !!account?.tradingAllowed && !error && tradable && route.ready,
          currency: account?.currency ?? 'USD',
          label: targetAccounts.length
            ? `${t('copySelectedAccounts')} · ${selectedAccounts.length}`
            : mode === 'paper'
              ? 'Paper trading'
              : account?.tradeMode === 2
                ? 'Live MT5'
                : 'MT5 demo',
          error: targetAccounts.length
            ? sendError ||
              summaryError ||
              (summaryLoading ? t('copyLoading') : '') ||
              (!isTradableSymbol(symbol, targetAccounts[0])
                ? 'Trading is not available for this data source.'
                : directReady
                  ? ''
                  : t('copySignInRequired'))
            : error ||
              sendError ||
              route.error ||
              (tradable ? '' : 'Trading is not available for this data source.'),
          submit,
          submitBatch: (inputs) =>
            targetAccounts.length
              ? Promise.reject(new Error(t('copyNoBatch')))
              : tradable && account?.tradingAllowed && route.ready
                ? gridReview.request(inputs, account, priceOffset, route.mapping)
                : Promise.reject(
                    new Error(
                      tradable
                        ? t(
                            tradingBlockKey(account?.tradingDisabledReason) ??
                              'tradingBlockGeneric',
                          )
                        : 'Trading is not available for this data source.',
                    ),
                  ),
          positions: clusterPositions,
          port,
          oneClick: fast,
          onToggleOneClick: () => setFast((value) => !value),
        }}
      />
      <GridBatchReview
        review={gridReview.review}
        sending={gridReview.sending}
        paper={mode === 'paper'}
        onCancel={gridReview.cancel}
        onConfirm={() => void gridReview.confirm()}
      />
      {directResult && (
        <div
          className="space-y-2 border-t border-border px-3 py-2"
          data-testid="direct-order-result"
        >
          {directPending && (
            <Alert
              status="accent"
              title={t('copyLegPending')}
            >
              {t('copyLegPendingHint')}
            </Alert>
          )}
          {directPollError && (
            <Alert
              status="danger"
              title={t('copyLoadFailed')}
            >
              {directPollError}
            </Alert>
          )}
          <DirectOrderLegResults
            legs={directResult.legs}
            accountName={accountName}
          />
        </div>
      )}
      {!targetAccounts.length && account && !account.tradingAllowed && (
        <div className="border-t border-border px-3 py-2 text-[10px] text-muted-foreground">
          <p className="text-amber-600">
            {(() => {
              const key = tradingBlockKey(account.tradingDisabledReason);

              return key
                ? t(key)
                : (account.tradingDisabledReason ?? t('tradingBlockGeneric'));
            })()}
          </p>
        </div>
      )}
      <OrderReviewDialog
        review={review}
        paper={mode === 'paper'}
        sending={sending}
        accountName={accountName}
        onCancel={cancel}
        onConfirm={() => void confirm()}
      />
    </>
  );
}
