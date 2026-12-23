import { buildReplayLevels } from './levels.ts';
import { ReplayBreakEvenDraft } from './replay-break-even-draft/ReplayBreakEvenDraft.tsx';
import { ReplayOrderError } from './replay-order-error/ReplayOrderError.tsx';
import { ReplayProjectedPnl } from './replay-projected-pnl/ReplayProjectedPnl.tsx';
import { ReplayEditOrderDialog } from './replay-edit-order-dialog/ReplayEditOrderDialog.tsx';
import { LineStyle } from 'lightweight-charts';
import type { IChartApi, IPriceLine, ISeriesApi } from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { breakEvenAction } from '../../../services/orderPlanning.ts';
import { roundReplayPrice } from '../../../services/replayBroker.ts';
import type { BrokerAction, ReplayOrder } from '../../../services/replayBroker.ts';
import {
  canEditReplaySession,
  synchronizedReplayAction,
  useReplayTradingStore,
} from '../../../services/replayTradingStore.ts';
import type { submitReplayAction } from '../../../services/replayTradingStore.ts';
import { smartBrokerPrice } from '../smartPrice.ts';
import { bracketFieldAt, bracketPreviewError } from '../replayBracketDrag.ts';
import { addTargetAt, projectedTradePnl, remainingTargetLots } from '../tradeTargets.ts';
import type { OverlayExecution, Level, EditField, DragState } from './types.ts';
import { ReplayLevelLabel } from './replay-level-label/ReplayLevelLabel.tsx';

export function ReplayOrderOverlay({
  symbol,
  seriesRef,
  containerRef,
  chartEpoch,
  disabled = false,
  execution,
  labelMarginLeft = 8,
  priceOffset = 0,
  colors,
}: {
  symbol: string;
  seriesRef: RefObject<ISeriesApi<'Candlestick'> | null>;
  chartRef: RefObject<IChartApi | null>;
  containerRef: RefObject<HTMLDivElement | null>;
  chartEpoch: number;
  disabled?: boolean;
  execution?: OverlayExecution;
  labelMarginLeft?: number;
  priceOffset?: number;
  colors?: {
    positionLong: string;
    positionShort: string;
    orderLine: string;
    tpLine: string;
    slLine: string;
  };
}) {
  const session = useReplayTradingStore((s) =>
    s.sessions.find((session) => session.id === s.activeId),
  );
  const book = execution?.book ?? session?.book;
  const mode = execution ? (execution.mode ?? 'live') : 'replay';
  const currency = execution?.currency ?? session?.settings.currency ?? 'USD';
  const ready =
    (execution ? execution.ready : canEditReplaySession(session)) && !disabled;
  const readBook = () => {
    if (execution) {
      return execution.readBook();
    }
    const state = useReplayTradingStore.getState();

    return state.sessions.find((session) => session.id === state.activeId)?.book;
  };
  const execute = (action: BrokerAction) =>
    execution ? execution.execute(action) : synchronizedReplayAction(symbol, action);
  const money = (value: number) =>
    `${value >= 0 ? '+' : '−'}${currency === 'USD' ? '$' : ''}${Math.abs(value).toFixed(2)}${currency === 'USD' ? '' : ` ${currency}`}`;
  const displayPrice = (price: number) =>
    priceOffset ? String(Number((price + priceOffset).toFixed(8))) : String(price);
  const linesRef = useRef(new Map<string, IPriceLine>());
  const draftLine = useRef<IPriceLine | null>(null);
  const drag = useRef<DragState | null>(null);
  const pendingPreview = useRef<{ key: string; price: number } | null>(null);
  const [coordinates, setCoordinates] = useState<Record<string, number>>({});
  const [preview, setPreview] = useState<{
    key: string;
    price: number;
    field: EditField;
    level: Level;
    draft: boolean;
  } | null>(null);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editItem, setEditItem] = useState<{
    item: ReplayOrder;
    pending: boolean;
  } | null>(null);
  // Under-water BE: a draggable draft TP at entry that the user applies explicitly.
  const [beDraft, setBeDraft] = useState<{ level: Level; price: number } | null>(null);
  const beLine = useRef<IPriceLine | null>(null);
  const beDrag = useRef<number | null>(null);
  const [tpEdit, setTpEdit] = useState<{ key: string; value: string } | null>(null);
  const clearDraft = () => {
    if (draftLine.current) {
      try {
        seriesRef.current?.removePriceLine(draftLine.current);
      } catch {
        /* chart was recreated */
      }
    }
    draftLine.current = null;
  };
  const previewErrorFor = (level: Level, field: EditField, price: number) => {
    if (field === 'price') {
      return null;
    }
    if (field === 'breakEvenTrigger') {
      return (price - level.entryPrice) * (level.side === 'BUY' ? 1 : -1) > 0
        ? null
        : 'BE trigger must be beyond entry in the profitable direction.';
    }
    const current = readBook();
    const quote = current?.quotes[symbol];
    const reference = level.pending
      ? current?.orders.find((o) => o.id === level.id)?.price
      : level.side === 'BUY'
        ? quote?.bid
        : quote?.ask;

    return bracketPreviewError({
      field,
      price,
      side: level.side,
      reference,
      tickSize: level.instrument.tickSize,
    });
  };
  const currentLevelPrice = (level: Level) => {
    const book = readBook();
    const item = level.pending
      ? book?.orders.find((o) => o.id === level.id)
      : book?.positions.find((p) => p.id === level.id);
    if (!item) {
      return undefined;
    }
    if (level.partialId) {
      return item.partialTakeProfits?.find((target) => target.id === level.partialId)
        ?.price;
    }
    if (level.field === 'entry') {
      return book?.positions.find((p) => p.id === level.id)?.entryPrice;
    }

    return item[level.field];
  };
  const levels = buildReplayLevels({ book, symbol, money, colors });
  const levelsRef = useRef(levels);
  levelsRef.current = levels;
  const signature = levels.map((l) => `${l.key}:${l.price}:${l.color}`).join('|');
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) {
      return;
    }
    const wanted = new Set(levelsRef.current.map((l) => l.key));
    for (const [key, line] of linesRef.current) {
      if (!wanted.has(key)) {
        series.removePriceLine(line);
        linesRef.current.delete(key);
      }
    }
    for (const level of levelsRef.current) {
      const line = linesRef.current.get(level.key);
      if (!line) {
        linesRef.current.set(
          level.key,
          series.createPriceLine({
            price: level.price,
            color: level.color,
            lineWidth: 1,
            lineStyle: level.field === 'entry' ? LineStyle.Dotted : LineStyle.Dashed,
            axisLabelVisible: true,
            title: '',
          }),
        );
      } else if (
        drag.current?.level.key !== level.key &&
        pendingPreview.current?.key !== level.key
      ) {
        line.applyOptions({ price: level.price, color: level.color });
      }
    }
  }, [signature, chartEpoch, seriesRef]);
  useEffect(() => {
    const series = seriesRef.current;

    return () => {
      for (const line of linesRef.current.values()) {
        try {
          series?.removePriceLine(line);
        } catch {
          /* chart was recreated */
        }
      }
      linesRef.current.clear();
      clearDraft();
    };
  }, [chartEpoch, seriesRef]);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      const series = seriesRef.current;
      const next: Record<string, number> = {};
      if (series) {
        for (const level of levelsRef.current) {
          const y = series.priceToCoordinate(
            drag.current?.level.key === level.key && drag.current.mode === 'move'
              ? drag.current.price
              : pendingPreview.current?.key === level.key
                ? pendingPreview.current.price
                : level.price,
          );
          if (y != null) {
            next[level.key] = Math.round(y);
          }
        }
      }
      setCoordinates((old) =>
        JSON.stringify(old) === JSON.stringify(next) ? old : next,
      );
      frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);

    return () => cancelAnimationFrame(frame);
  }, [chartEpoch, seriesRef]);
  const act = async (action: Parameters<typeof submitReplayAction>[1]) => {
    try {
      await execute(action);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to update order');
    }
  };
  /** In profit: SL to entry. Under water: draft TP at entry to drag and apply. */
  const breakEven = (level: Level) => {
    const quote = readBook()?.quotes[symbol];
    if (!quote) {
      setError('A live price is required.');

      return;
    }
    const action = breakEvenAction({
      side: level.side,
      breakEven: level.entryPrice,
      quote,
      tickSize: level.instrument.tickSize,
    });
    if (action.type === 'stopLoss') {
      setBeDraft(null);
      void act({ type: 'modify', id: level.id, changes: { stopLoss: action.price } });
    } else if (action.type === 'takeProfit') {
      setError(null);
      setBeDraft({ level, price: action.price });
    } else {
      setError(action.reason);
    }
  };
  const applyBeDraft = () => {
    if (!beDraft) {
      return;
    }
    const invalid = previewErrorFor(beDraft.level, 'takeProfit', beDraft.price);
    if (invalid) {
      setError(invalid);

      return;
    }
    const draft = beDraft;
    setBeDraft(null);
    void act({
      type: 'modify',
      id: draft.level.id,
      changes: { takeProfit: draft.price },
    });
  };
  const applyTpEdit = (level: Level, item: ReplayOrder | undefined) => {
    const raw = tpEdit?.value ?? '';
    setTpEdit(null);
    if (!item || !(Number(raw) > 0)) {
      return;
    }
    // Same smart shorthand as the ticket ("49" near the exit quote), in chart space.
    const quote = readBook()?.quotes[symbol];
    const tick = level.instrument.tickSize;
    const smart = smartBrokerPrice(
      raw,
      quote ? (level.side === 'BUY' ? quote.bid : quote.ask) : undefined,
      level.side === 'BUY',
      Math.min(10, Math.max(0, Math.ceil(-Math.log10(tick)) + 2)),
      tick,
      priceOffset,
      level.price,
    );
    if (!(smart > 0)) {
      return;
    }
    const price = roundReplayPrice(smart, level.instrument);
    if (price === level.price) {
      return;
    }
    const invalid = previewErrorFor(level, 'takeProfit', price);
    if (invalid) {
      setError(invalid);

      return;
    }
    void act({
      type: 'modify',
      id: level.id,
      changes: level.partialId
        ? {
            partialTakeProfits: (item.partialTakeProfits ?? []).map((target) =>
              target.id === level.partialId ? { ...target, price } : target,
            ),
          }
        : { takeProfit: price },
    });
  };
  useEffect(() => {
    const series = seriesRef.current;
    if (!series || !beDraft) {
      return;
    }
    if (!beLine.current) {
      beLine.current = series.createPriceLine({
        price: beDraft.price,
        color: colors?.tpLine ?? '#089981',
        title: 'TP at BE',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
      });
    } else {
      beLine.current.applyOptions({ price: beDraft.price });
    }
  }, [beDraft, seriesRef, colors?.tpLine]);
  useEffect(() => {
    if (beDraft) {
      return;
    }
    if (beLine.current) {
      try {
        seriesRef.current?.removePriceLine(beLine.current);
      } catch {
        /* chart was recreated */
      }
      beLine.current = null;
    }
  }, [beDraft, seriesRef]);
  useEffect(() => {
    const series = seriesRef.current;

    return () => {
      if (beLine.current) {
        try {
          series?.removePriceLine(beLine.current);
        } catch {
          /* chart was recreated */
        }
      }
      beLine.current = null;
      setBeDraft(null);
      setTpEdit(null);
    };
  }, [chartEpoch, symbol, seriesRef]);
  const draftPositionOpen =
    !beDraft || !!book?.positions.some((position) => position.id === beDraft.level.id);
  useEffect(() => {
    if (!draftPositionOpen) {
      setBeDraft(null);
    }
  }, [draftPositionOpen]);
  const moveBeDraft = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (beDrag.current !== event.pointerId) {
      return;
    }
    const rect = containerRef.current?.getBoundingClientRect();
    const raw = rect
      ? seriesRef.current?.coordinateToPrice(event.clientY - rect.top)
      : null;
    if (raw == null || !Number.isFinite(raw) || raw <= 0) {
      return;
    }
    setBeDraft((draft) =>
      draft ? { ...draft, price: roundReplayPrice(raw, draft.level.instrument) } : draft,
    );
  };
  const beginDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    level: Level,
    mode: DragState['mode'],
  ) => {
    if (!ready || committing || event.button !== 0 || drag.current) {
      return;
    }
    const rect = containerRef.current?.getBoundingClientRect();
    const y = seriesRef.current?.priceToCoordinate(level.price);
    if (!rect || y == null) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setError(null);
    drag.current = {
      level,
      mode,
      field: mode === 'auto' ? null : mode === 'move' ? (level.field as EditField) : mode,
      offset: event.clientY - rect.top - y,
      startY: event.clientY,
      price: level.price,
      moved: false,
      pointerId: event.pointerId,
      target: event.currentTarget,
    };
  };
  const moveDrag = (event: PointerEvent) => {
    const moving = drag.current;
    if (!moving || moving.pointerId !== event.pointerId) {
      return;
    }
    const rect = containerRef.current?.getBoundingClientRect();
    const series = seriesRef.current;
    if (!rect || !series) {
      return;
    }
    moving.moved = Math.abs(event.clientY - moving.startY) >= 4;
    if (!moving.moved) {
      moving.price = moving.level.price;
      clearDraft();
      setPreview(null);
      if (moving.mode === 'move') {
        linesRef.current
          .get(moving.level.key)
          ?.applyOptions({ price: moving.level.price });
      }

      return;
    }
    const raw = series.coordinateToPrice(event.clientY - rect.top - moving.offset);
    if (raw == null || !Number.isFinite(raw) || raw <= 0) {
      return;
    }
    const price = roundReplayPrice(raw, moving.level.instrument);
    moving.price = price;
    moving.field =
      moving.mode === 'auto'
        ? bracketFieldAt(moving.level.side, moving.level.entryPrice, price)
        : moving.mode === 'move'
          ? (moving.level.field as EditField)
          : moving.mode;
    if (!moving.field) {
      clearDraft();
      setPreview(null);

      return;
    }
    const isDraft = moving.mode !== 'move';
    if (isDraft) {
      const color =
        moving.field === 'stopLoss'
          ? '#f23645'
          : moving.field === 'breakEvenTrigger'
            ? '#8b5cf6'
            : '#089981';
      const title = `${moving.field === 'stopLoss' ? 'SL' : moving.field === 'breakEvenTrigger' ? 'BE target' : 'TP'} preview`;
      if (!draftLine.current) {
        draftLine.current = series.createPriceLine({
          price,
          color,
          title,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
        });
      } else {
        draftLine.current.applyOptions({ price, color, title });
      }
    } else {
      linesRef.current.get(moving.level.key)?.applyOptions({ price });
    }
    setPreview({
      key: moving.level.key,
      price,
      field: moving.field,
      level: moving.level,
      draft: isDraft,
    });
  };
  const finishDrag = (cancel = false) => {
    const moving = drag.current;
    if (!moving) {
      return;
    }
    drag.current = null;
    if (moving.target.hasPointerCapture(moving.pointerId)) {
      moving.target.releasePointerCapture(moving.pointerId);
    }
    const restore = () => {
      if (moving.mode === 'move') {
        linesRef.current.get(moving.level.key)?.applyOptions({
          price: currentLevelPrice(moving.level) ?? moving.level.price,
        });
      }
      clearDraft();
      setPreview(null);
    };
    if (cancel || !moving.moved || !moving.field || moving.price === moving.level.price) {
      restore();

      return;
    }
    const invalid = previewErrorFor(moving.level, moving.field, moving.price);
    if (invalid) {
      restore();
      setError(invalid);

      return;
    }
    if (moving.mode === 'move') {
      pendingPreview.current = { key: moving.level.key, price: moving.price };
    }
    setCommitting(true);
    const book = readBook();
    const item = [...(book?.positions ?? []), ...(book?.orders ?? [])].find(
      (item) => item.id === moving.level.id,
    );
    let changes: Extract<BrokerAction, { type: 'modify' }>['changes'];
    try {
      changes = moving.level.partialId
        ? {
            partialTakeProfits: (item?.partialTakeProfits ?? []).map((target) =>
              target.id === moving.level.partialId
                ? { ...target, price: moving.price }
                : target,
            ),
          }
        : moving.mode !== 'move' && moving.field === 'takeProfit' && item
          ? addTargetAt(item, moving.price)
          : { [moving.field]: moving.price };
    } catch (error) {
      restore();
      setCommitting(false);
      setError(error instanceof Error ? error.message : 'Unable to add TP');

      return;
    }
    void execute({ type: 'modify', id: moving.level.id, changes })
      .then(() => setError(null))
      .catch((e) => setError(e instanceof Error ? e.message : 'Unable to update order'))
      .finally(() => {
        pendingPreview.current = null;
        clearDraft();
        setPreview(null);
        setCommitting(false);
        if (moving.mode === 'move') {
          linesRef.current.get(moving.level.key)?.applyOptions({
            price: currentLevelPrice(moving.level) ?? moving.level.price,
          });
        }
      });
  };
  useEffect(() => {
    if (!preview?.draft || !draftLine.current) {
      return;
    }
    const invalid = previewErrorFor(preview.level, preview.field, preview.price);
    draftLine.current.applyOptions({
      color: invalid
        ? '#d97706'
        : preview.field === 'stopLoss'
          ? '#f23645'
          : preview.field === 'breakEvenTrigger'
            ? '#8b5cf6'
            : '#089981',
      title: `${preview.field === 'stopLoss' ? 'SL' : preview.field === 'breakEvenTrigger' ? 'BE target' : 'TP'} preview${invalid ? ' · invalid' : ''}`,
    });
  }, [preview, book?.quotes[symbol]]);
  const finishRef = useRef(finishDrag);
  finishRef.current = finishDrag;
  const moveRef = useRef(moveDrag);
  moveRef.current = moveDrag;
  useEffect(() => {
    const up = (event: PointerEvent) => {
      if (drag.current?.pointerId === event.pointerId) {
        finishRef.current();
      }
    };
    const cancel = () => finishRef.current(true);
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        cancel();
      }
    };
    const move = (event: PointerEvent) => moveRef.current(event);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape);

    return () => {
      cancel();
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', escape);
    };
  }, [chartEpoch, symbol]);
  const height = containerRef.current?.clientHeight ?? 0;
  const labelCoordinates: Record<string, number> = {};
  const visibleLevels = levels
    .filter(
      (level) =>
        coordinates[level.key] != null &&
        coordinates[level.key]! >= 28 &&
        coordinates[level.key]! <= height - 26,
    )
    .sort((a, b) => coordinates[a.key]! - coordinates[b.key]!);
  let previousY = 0;
  for (const level of visibleLevels) {
    previousY = Math.max(coordinates[level.key]!, previousY + 26);
    labelCoordinates[level.key] = previousY;
  }
  const overflow = Math.max(0, previousY - height + 26);
  if (overflow) {
    for (const key of Object.keys(labelCoordinates)) {
      labelCoordinates[key]! -= overflow;
    }
  }
  const previewItem = preview
    ? [...(book?.positions ?? []), ...(book?.orders ?? [])].find(
        (item) => item.id === preview.level.id,
      )
    : undefined;
  let previewLots = previewItem?.quantity ?? 0;
  if (previewItem && preview?.field === 'takeProfit') {
    previewLots = remainingTargetLots(previewItem, preview.level.partialId);
    if (preview.draft && previewItem.takeProfit != null) {
      previewLots = Number(
        (
          Math.floor(previewLots / 2 / previewItem.instrument.lotStep + 1e-8) *
          previewItem.instrument.lotStep
        ).toFixed(8),
      );
    }
  }
  const projected =
    previewItem && preview
      ? projectedTradePnl(previewItem, preview.price, previewLots)
      : null;
  const beDraftItem = beDraft
    ? book?.positions.find((position) => position.id === beDraft.level.id)
    : undefined;
  const beDraftCoordinate =
    beDraft && beDraftItem ? seriesRef.current?.priceToCoordinate(beDraft.price) : null;
  const beDraftY =
    beDraftCoordinate == null
      ? null
      : Math.max(20, Math.min(height - 20, Math.round(beDraftCoordinate)));
  const beDraftPnl =
    beDraft && beDraftItem
      ? projectedTradePnl(beDraftItem, beDraft.price, beDraftItem.quantity)
      : null;
  const beDraftInvalid = beDraft
    ? previewErrorFor(beDraft.level, 'takeProfit', beDraft.price)
    : null;

  return (
    <div
      aria-label={`${symbol} ${mode} order levels`}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
    >
      {visibleLevels.map((level) => (
        <ControlButton
          key={`line:${level.key}`}
          type="button"
          tabIndex={-1}
          disabled={!ready || committing}
          aria-label={`Drag ${mode} line ${level.field} ${level.id}`}
          data-replay-line-handle={level.field}
          title={
            level.field === 'entry'
              ? 'Drag toward profit for TP or toward loss for SL'
              : 'Drag to edit this level'
          }
          className="pointer-events-auto absolute left-0 right-[76px] h-2 min-h-0 -translate-y-1/2 cursor-ns-resize touch-none border-0 bg-transparent p-0 outline-none disabled:pointer-events-none"
          style={{ top: coordinates[level.key] }}
          onPointerDown={(event) =>
            beginDrag(event, level, level.field === 'entry' ? 'auto' : 'move')
          }
          onPointerCancel={() => finishDrag(true)}
          onLostPointerCapture={() => finishDrag(true)}
        />
      ))}
      <svg
        aria-hidden="true"
        className="absolute inset-0 h-full w-full overflow-visible"
      >
        {visibleLevels.map(
          (level) =>
            Math.abs(labelCoordinates[level.key]! - coordinates[level.key]!) > 2 && (
              <line
                key={level.key}
                x1={labelMarginLeft + 8}
                x2={labelMarginLeft + 8}
                y1={coordinates[level.key]}
                y2={labelCoordinates[level.key]}
                stroke={level.color}
                strokeWidth="1"
              />
            ),
        )}
      </svg>
      {levels.map((level) => {
        const y = labelCoordinates[level.key];
        if (
          y == null ||
          y < 28 ||
          y > (containerRef.current?.clientHeight ?? Infinity) - 26
        ) {
          return null;
        }
        const p = book?.positions.find((p) => p.id === level.id);
        const item = p ?? book?.orders.find((order) => order.id === level.id);
        const currentPreview = preview?.key === level.key ? preview : null;
        const invalidPreview = currentPreview
          ? previewErrorFor(level, currentPreview.field, currentPreview.price)
          : null;

        return (
          <ReplayLevelLabel
            key={level.key}
            level={level}
            y={y}
            labelMarginLeft={labelMarginLeft}
            ready={ready}
            committing={committing}
            mode={mode}
            beginDrag={beginDrag}
            finishDrag={finishDrag}
            setTpEdit={setTpEdit}
            displayPrice={displayPrice}
            tpEdit={tpEdit}
            currentPreview={currentPreview}
            invalidPreview={invalidPreview}
            projected={projected}
            money={money}
            item={item}
            applyTpEdit={applyTpEdit}
            execution={execution}
            priceOffset={priceOffset}
            book={book}
            symbol={symbol}
            execute={execute}
            setEditItem={setEditItem}
            p={p}
            breakEven={breakEven}
            act={act}
          />
        );
      })}
      {beDraft && beDraftY != null && (
        <ReplayBreakEvenDraft
          beDraft={beDraft}
          beDraftY={beDraftY}
          colors={colors}
          ready={ready}
          committing={committing}
          mode={mode}
          beDrag={beDrag}
          moveBeDraft={moveBeDraft}
          displayPrice={displayPrice}
          beDraftPnl={beDraftPnl}
          money={money}
          beDraftInvalid={beDraftInvalid}
          applyBeDraft={applyBeDraft}
          setBeDraft={setBeDraft}
        />
      )}
      {error && (
        <ReplayOrderError
          error={error}
          setError={setError}
        />
      )}
      {preview && preview.field !== 'price' && projected != null && (
        <ReplayProjectedPnl
          mode={mode}
          preview={preview}
          height={height}
          seriesRef={seriesRef}
          displayPrice={displayPrice}
          money={money}
          projected={projected}
          previewLots={previewLots}
        />
      )}
      <ReplayEditOrderDialog
        editItem={editItem}
        book={book}
        symbol={symbol}
        setEditItem={setEditItem}
        execution={execution}
        execute={execute}
      />
    </div>
  );
}
