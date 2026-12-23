import type { ComponentProps } from 'react';
import { sendLiveTrade, useLiveTradingStore } from '../../../services/liveTrading.ts';
import type { BrokerAction } from '../../../services/replayBroker.ts';
import { useTradingStore } from '../../../services/store/store.tsx';
import { ReplayOrderOverlay } from '../replay-order-overlay/ReplayOrderOverlay.tsx';
import { liveOverlayBook } from './helpers.ts';
import { useTradeSymbolMapping } from '../../../hooks/useTradeSymbolMapping.ts';

export function LiveOrderOverlay(
  props: Omit<ComponentProps<typeof ReplayOrderOverlay>, 'execution'>,
) {
  const account = useLiveTradingStore((state) => state.account);
  const mode = useLiveTradingStore((state) => state.mode);
  const positions = useLiveTradingStore((state) => state.positions);
  const orders = useLiveTradingStore((state) => state.orders);
  const error = useLiveTradingStore((state) => state.error);
  const tick = useTradingStore((state) => state.ticks[props.symbol]);
  const symbols = useTradingStore((state) => state.symbols);
  void tick;
  void symbols;
  void orders;
  const isReplaying = useTradingStore((state) => state.isReplaying);
  const route = useTradeSymbolMapping(props.symbol, account, mode);
  const mappedSymbol = route.mapping?.tradeSymbol;
  const book = liveOverlayBook(props.symbol, mappedSymbol);
  const execute = async (action: BrokerAction) => {
    if (action.type === 'place') {
      throw new Error('Place orders from the order panel.');
    }
    const expected = account ?? undefined;
    const ticket = Number(action.id);
    if (action.type === 'close') {
      return sendLiveTrade(
        { action: 'close', ticket, quantity: action.quantity },
        expected,
      );
    }
    if (action.type === 'cancel') {
      return sendLiveTrade({ action: 'cancel', ticket }, expected);
    }
    const pending = book.orders.some((order) => order.id === action.id);
    const { partialTakeProfits, ...changes } = action.changes;
    if ('breakEvenTrigger' in changes) {
      const { breakEvenTrigger, ...otherChanges } = changes;
      const result = await sendLiveTrade(
        { action: 'set-be-trigger', ticket, breakEvenTrigger },
        expected,
      );
      if (partialTakeProfits !== undefined) {
        if (Object.keys(otherChanges).length) {
          await sendLiveTrade(
            {
              action: pending ? 'modify-order' : 'modify-position',
              ticket,
              ...otherChanges,
            },
            expected,
          );
        }
        await sendLiveTrade(
          {
            action: 'set-targets',
            ticket,
            targets: partialTakeProfits.map(({ id, price, quantity }) => ({
              id,
              price,
              quantity,
            })),
          },
          expected,
        );
      } else if (Object.keys(otherChanges).length) {
        await sendLiveTrade(
          {
            action: pending ? 'modify-order' : 'modify-position',
            ticket,
            ...otherChanges,
          },
          expected,
        );
      }

      return result;
    }
    const onlyTargets = partialTakeProfits !== undefined && !Object.keys(changes).length;

    return sendLiveTrade(
      {
        action: pending
          ? 'modify-order'
          : onlyTargets
            ? 'set-targets'
            : 'modify-position',
        ticket,
        ...changes,
        ...(partialTakeProfits !== undefined
          ? {
              targets: partialTakeProfits.map(({ id, price, quantity }) => ({
                id,
                price,
                quantity,
              })),
            }
          : {}),
      },
      expected,
    );
  };
  const targetError = positions
    .filter((position) => position.symbolName === props.symbol)
    .flatMap((position) => position.partialTakeProfits ?? [])
    .find((target) => target.error)?.error;
  const breakEvenError = [...positions, ...orders].find(
    (item) => item.symbolName === props.symbol && item.breakEvenTriggerError,
  )?.breakEvenTriggerError;

  return (
    <>
      <ReplayOrderOverlay
        {...props}
        key={`${account?.instanceId}:${account?.login}:${account?.server}`}
        execution={{
          mode,
          book,
          readBook: () => liveOverlayBook(props.symbol, mappedSymbol),
          ready: !!account?.tradingAllowed && !error && !isReplaying && route.ready,
          currency: account?.currency ?? 'USD',
          execute,
        }}
      />
      {(targetError || breakEvenError) && (
        <div
          role="alert"
          className="absolute bottom-12 left-3 z-30 max-w-[80%] rounded-sm border border-destructive/30 bg-card px-2 py-1 text-[10px] text-destructive"
        >
          {targetError
            ? `Partial TP paused: ${targetError}`
            : `Automatic BE retrying: ${breakEvenError}`}
        </div>
      )}
    </>
  );
}
