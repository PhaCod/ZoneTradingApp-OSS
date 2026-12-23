import { useQueries } from '@tanstack/react-query';
import { Bell, BellOff } from 'lucide-react';
import { useContext, useEffect, useMemo, type CSSProperties } from 'react';
import type { JsonObject } from '../../../../shared/types/json.ts';
import { useWatchResize } from './useWatchResize.ts';
import { WATCH_CORNERS } from './size.ts';
import { useWatchDensity } from './useWatchDensity.ts';
import { TerminalIndicatorContext } from '../../../terminal/integration/IndicatorContext.tsx';
import { useWatchPosition } from './useWatchPosition.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import {
  Button,
  ScrollArea,
  SkeletonBlock,
  Tooltip,
} from '../../../../shared/ui/index.ts';
import { ControlButton } from '../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import type { IndicatorInstance } from '../../../indicators/registry/types.ts';
import { volumeHistoryOptions } from '../../history/volumeHistory.ts';
import { numberInput } from '../../calculations/series.ts';
import type { NativeStudyProps } from '../native-studies/types.ts';
import { volumeWatchRow, watchTimeframes } from './model.ts';
import { toast } from '../../../terminal/services/toast.ts';
import { useAuthStore } from '../../../terminal/services/store/store.tsx';
import {
  BubbleAlertTracker,
  claimBubbleAlert,
} from '../../notifications/BubbleAlertTracker.ts';
import './volume-watch.css';

export function VolumeWatch({
  instance,
  ...p
}: NativeStudyProps & { instance: IndicatorInstance }) {
  const { t, locale } = useI18n();
  const { inputs } = instance;
  const context = useContext(TerminalIndicatorContext);

  const updatePlacement = (patch: JsonObject) => {
    const pane = context?.layout.panes.find((pane) =>
      pane.indicators.some((item) => item.id === instance.id),
    );

    if (pane && context) {
      context.onChange(
        pane.id,
        pane.indicators.map((item) =>
          item.id === instance.id
            ? {
                ...item,
                inputs: {
                  ...item.inputs,
                  ...patch,
                },
              }
            : item,
        ),
      );
    }
  };

  const {
    panelRef,
    dragging,
    style: floatingStyle,
    onPointerDown,
    onKeyDown,
  } = useWatchPosition(
    inputs.floatingPosition,
    (position) => {
      updatePlacement({
        floatingPosition: { ...position },
      });
    },
    inputs.floatingSize,
  );

  const { sizeStyle, resizing, onResizePointerDown, onResizeKeyDown } = useWatchResize(
    panelRef,
    inputs.floatingSize,
    (size, position) =>
      updatePlacement({
        floatingSize: { ...size },
        floatingPosition: { ...position },
      }),
  );

  const { selected, invalid } = watchTimeframes(inputs.timeframes);

  const density = useWatchDensity(
    panelRef,
    selected.length,
    inputs.floatingSize != null || resizing,
  );

  const historyBars = Math.round(numberInput(inputs, 'historyBars', 550, 120, 2000));

  const cursor = p.replay && p.cursor != null ? p.cursor / 1000 : (p.clock ?? 0);

  // Stable range keys share requests across instances
  // and do not issue a query on every tick.
  const queries = useQueries({
    queries: selected.map(([, seconds]) =>
      volumeHistoryOptions(
        p.symbol,
        seconds,
        historyBars,
        cursor,
        p.replay,
        p.data.length > 0,
      ),
    ),
  });

  const data = queries.map((query) => query.data);

  const rows = selected.map(([, seconds], index) =>
    volumeWatchRow(
      data[index]?.slice(-historyBars) ?? [],
      seconds,
      cursor,
      p.replay ? { ...inputs, confirmedOnly: true } : inputs,
    ),
  );

  const position = ['top-right', 'bottom-left', 'bottom-right'].includes(
    String(inputs.position),
  )
    ? String(inputs.position)
    : 'top-left';

  const pending = queries.some((query) => query.isPending);
  const failed = queries.some((query) => query.isError);

  const format = new Intl.NumberFormat(locale, {
    notation: 'compact',
    maximumFractionDigits: 1,
  });

  const notify = inputs.notify === true;
  const owner = useAuthStore((state) => state.user?.id ?? 'guest');
  // A fresh tracker silently seeds current history whenever alerts are enabled.
  const tracker = useMemo(
    () => (notify ? new BubbleAlertTracker(`${owner}:watch:${p.symbol}`) : null),
    [notify, owner, p.symbol],
  );

  useEffect(() => {
    if (!tracker || p.replay) {
      return;
    }
    const events = selected.flatMap(([label, seconds], index) => {
      const bars = data[index]?.filter((bar) => bar.time <= cursor);
      if (!bars?.length) {
        return [];
      }
      const event = tracker.observe(
        p.symbol,
        label,
        seconds,
        rows[index]?.bubble ?? null,
        bars.at(-1)!.time,
      );

      // Shared claim keys keep duplicate panes and Bubble alerts from repeating it.
      return event && claimBubbleAlert(owner, event) ? [event] : [];
    });
    if (!events.length) {
      return;
    }
    const message = events
      .sort((a, b) => b.bubble.time - a.bubble.time)
      .map(
        (event) =>
          `${event.timeframe} ${t(event.bubble.direction === 1 ? 'studyBull' : 'studyBear')} ${format.format(event.bubble.volume)}`,
      )
      .join(' · ');
    toast.info(t('studyBubbleToastTitle'), `${p.symbol} · ${message}`, {
      durationMs: 8000,
    });
  });

  return (
    <section
      ref={panelRef}
      data-dragging={dragging || undefined}
      data-resizing={resizing || undefined}
      data-sized={inputs.floatingSize != null || resizing || undefined}
      data-density={density}
      className={`volume-watch volume-watch--${position}`}
      aria-label={t('studyWatchTitle')}
      data-instance={instance.id}
      style={
        {
          '--watch-bull': String(inputs.bullColor ?? '#089981'),
          '--watch-bear': String(inputs.bearColor ?? '#f23645'),
          ...floatingStyle,
          ...sizeStyle,
        } as CSSProperties
      }
    >
      <header className="volume-watch__header">
        <div
          className="volume-watch__move"
          role="group"
          tabIndex={0}
          aria-label={t('studyMoveWatch')}
          aria-description={t('studyMoveWatchHint')}
          onPointerDownCapture={onPointerDown}
          onKeyDown={onKeyDown}
        >
          <strong>{t('studyWatchTitle')}</strong>
          <span>{p.symbol}</span>
        </div>
        <ControlButton
          type="button"
          className="volume-watch__notify"
          aria-pressed={notify}
          aria-label={t(notify ? 'studyWatchNotifyOff' : 'studyWatchNotifyOn')}
          title={t(notify ? 'studyWatchNotifyOff' : 'studyWatchNotifyOn')}
          onClick={() => updatePlacement({ notify: !notify })}
        >
          {notify ? (
            <Bell
              size={13}
              aria-hidden="true"
            />
          ) : (
            <BellOff
              size={13}
              aria-hidden="true"
            />
          )}
        </ControlButton>
      </header>

      {invalid && <p className="volume-watch__message">{t('studyInvalidTimeframes')}</p>}

      <ScrollArea
        horizontal
        className="volume-watch__scroll"
        label={t('studyWatchTitle')}
      >
        <table>
          <thead>
            <tr>
              {[
                'TF',
                t('studyStructure'),
                t('studyBubble'),
                t('studyVolume'),
                t('studyAge'),
                t('studyClosed'),
              ].map((title) => (
                <th
                  key={title}
                  scope="col"
                >
                  {title}
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {selected.map(([label], index) => {
              const query = queries[index]!;
              const row = rows[index]!;

              const fresh =
                row.age != null && row.age <= numberInput(inputs, 'freshBars', 2, 0, 50);

              return (
                <tr
                  key={label}
                  data-fresh={fresh || undefined}
                >
                  <th scope="row">{label}</th>

                  {query.isPending ? (
                    <td colSpan={5}>
                      <SkeletonBlock height={14} />
                    </td>
                  ) : query.isError || !query.data?.length ? (
                    <td
                      colSpan={5}
                      className="volume-watch__message"
                    >
                      {t(query.isError ? 'studyUnavailable' : 'studyNoHistory')}{' '}
                      <Button
                        variant="ghost"
                        size="sm"
                        onPress={() => {
                          void query.refetch();
                        }}
                      >
                        {t('retry')}
                      </Button>
                    </td>
                  ) : (
                    <>
                      <td data-direction={row.structure?.direction}>
                        <Tooltip
                          content={
                            row.structure
                              ? new Date(row.structure.time * 1000).toLocaleString(locale)
                              : t('studyNoSignal')
                          }
                          inline
                        >
                          <span>
                            {row.structure
                              ? `${
                                  row.structure.direction === 1 ? '↑' : '↓'
                                } ${row.structure.kind}`
                              : '—'}
                          </span>
                        </Tooltip>
                      </td>

                      <td data-direction={row.bubble?.direction}>
                        {row.bubble
                          ? t(row.bubble.direction === 1 ? 'studyBull' : 'studyBear')
                          : '—'}
                      </td>

                      <td data-direction={row.bubble?.direction}>
                        {row.bubble ? format.format(row.bubble.volume) : '—'}
                      </td>

                      <td>{row.age ?? '—'}</td>

                      <td>{row.bubble ? (row.closed ? '✓' : t('studyLive')) : '—'}</td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollArea>

      {(pending || failed) && (
        <footer>{pending ? t('studyLoading') : t('studyUnavailable')}</footer>
      )}

      {/* Invisible resize hitboxes at four corners */}
      {WATCH_CORNERS.map((corner) => (
        <ControlButton
          key={corner}
          type="button"
          className={`volume-watch__resize volume-watch__resize--${corner}`}
          data-resize-corner={corner}
          aria-label={
            corner === 'se'
              ? t('studyResizeWatch')
              : `${t('studyResizeWatch')} · ${t(
                  corner === 'nw'
                    ? 'studyTopLeft'
                    : corner === 'ne'
                      ? 'studyTopRight'
                      : 'studyBottomLeft',
                )}`
          }
          aria-description={t('studyResizeWatchHint')}
          onPointerDownCapture={(event) => onResizePointerDown(event, corner)}
          onKeyDown={(event) => onResizeKeyDown(event, corner)}
        />
      ))}
    </section>
  );
}
