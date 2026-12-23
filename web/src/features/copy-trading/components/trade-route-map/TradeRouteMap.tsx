import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ChartCandlestick,
  Check,
  CheckCircle2,
  CircleDashed,
  GripVertical,
  Link2,
  LoaderCircle,
  Pencil,
  Server,
  Unlink2,
  X,
} from 'lucide-react';

import {
  Button,
  Input,
  ScrollArea,
  Select,
  Tooltip,
} from '../../../../shared/ui/index.ts';
import { useVirtualWindow } from '../../../../shared/ui/virtual-list/useVirtualWindow.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { RouteMapProps } from './types.ts';
import './trade-route-map.css';

const DRAG_TYPE = 'application/x-zonetrading-route-symbol';
const ROW_HEIGHT = 68;
const ROW_STEP = 76;

/** The columns and wires share one scroll surface, so ports never drift apart. */
export function TradeRouteMap({
  sourceId,
  sourceName,
  sourceLogo,
  accountName,
  accountLogo,
  rows,
  ready,
  resetKey,
  onOpen,
  onSelect,
  onConnect,
  onDisconnect,
  onCancel,
}: RouteMapProps) {
  const { t } = useI18n();
  const board = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState({ width: 0, x1: 0, x2: 0 });
  const [dragging, setDragging] = useState('');
  const [dropActive, setDropActive] = useState(false);
  const marker = useId().replace(/:/g, '');
  const connected = rows.filter((row) => row.target).length;

  const sourceIndices = useMemo(
    () => new Map(rows.map((row, index) => [row.id, index])),
    [rows],
  );
  const retained = useMemo(
    () =>
      rows.flatMap((row, index) => (row.editing || row.id === dragging ? [index] : [])),
    [rows, dragging],
  );
  const { viewportRef, indices, totalSize, scrollToIndex } = useVirtualWindow({
    count: rows.length,
    rowHeight: ROW_STEP,
    scrollMargin: 60,
    resetKey: resetKey ?? sourceId,
    retainIndices: retained,
  });
  const pendingFocus = useRef<string | null>(null);
  const editingId = rows.find((row) => row.editing)?.id;
  const lastEditing = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (editingId && editingId !== lastEditing.current) {
      scrollToIndex(sourceIndices.get(editingId)!);
    }
    lastEditing.current = editingId;
  }, [editingId, sourceIndices, scrollToIndex]);
  useLayoutEffect(() => {
    const element = board.current;
    if (!element) {
      return;
    }
    const measure = () => {
      const width = element.clientWidth;
      const headings = element.parentElement?.querySelector('.trade-route-map__headings');
      const left = headings?.firstElementChild?.getBoundingClientRect();
      const right = headings?.lastElementChild?.getBoundingClientRect();
      const bounds = element.getBoundingClientRect();
      const x1 = left ? left.right - bounds.left : width / 2;
      const x2 = right ? right.left - bounds.left : width / 2;
      setGeometry((current) =>
        current.width === width && current.x1 === x1 && current.x2 === x2
          ? current
          : { width, x1, x2 },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();

    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (pendingFocus.current) {
      const button = board.current?.querySelector<HTMLElement>(
        `[data-route-source-index="${pendingFocus.current}"] button`,
      );
      if (button) {
        button.focus({ preventScroll: true });
        pendingFocus.current = null;
      }
    }
  }, [indices]);
  // Off-screen endpoints use their fixed row position; measuring every MT5 symbol
  // would negate virtualization. Only wires touching a rendered row are mounted.
  const wireRows = indices
    .map((index) => rows[index]!)
    .filter((row) => row.target || row.editing);
  const { x1, x2 } = geometry;
  const curve = Math.max(16, (x2 - x1) * 0.52);
  const wires = geometry.width
    ? wireRows.map((row) => {
        const y1 = 6 + sourceIndices.get(row.id)! * ROW_STEP + ROW_HEIGHT / 2;
        const y2 = 6 + sourceIndices.get(row.id)! * ROW_STEP + ROW_HEIGHT / 2;

        return {
          id: row.id,
          path: `M ${x1} ${y1} C ${x1 + curve} ${y1}, ${x2 - curve} ${y2}, ${x2} ${y2}`,
          state: row.error ? 'error' : row.editing ? 'draft' : 'connected',
        };
      })
    : [];

  return (
    <div
      className="trade-route-map"
      data-testid="trade-route-map"
    >
      <ScrollArea
        label={t('copyChartSymbols')}
        className="trade-route-map__scroll"
        horizontal
        viewportRef={viewportRef}
      >
        <div className="trade-route-map__surface">
          <div className="trade-route-map__headings">
            <div className="trade-route-map__heading">
              {sourceLogo ? (
                <img
                  src={sourceLogo}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="trade-route-map__logo"
                />
              ) : (
                <ChartCandlestick
                  aria-hidden="true"
                  size={16}
                />
              )}
              <span>
                <small>{t('copyChartSymbols')}</small>
                <strong>{sourceName}</strong>
              </span>
              <span className="trade-route-map__count">{rows.length}</span>
            </div>
            <ArrowLeftRight
              className="trade-route-map__direction"
              size={15}
              aria-hidden="true"
            />
            <div className="trade-route-map__heading">
              {accountLogo ? (
                <img
                  src={accountLogo}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="trade-route-map__logo"
                />
              ) : (
                <Server
                  aria-hidden="true"
                  size={16}
                />
              )}
              <span>
                <small>{t('copyTradeSymbol')}</small>
                <strong>{accountName}</strong>
              </span>
              <span className="trade-route-map__count">
                {connected}/{rows.length}
              </span>
            </div>
          </div>
          <div
            className="trade-route-map__board"
            ref={board}
            onDragOver={(event) => {
              const inTargetColumn =
                event.clientX - event.currentTarget.getBoundingClientRect().left >= x2;
              if (dragging && ready && !editingId && inTargetColumn) {
                event.preventDefault();
                event.dataTransfer.dropEffect = 'link';
                setDropActive(true);
              } else {
                setDropActive(false);
              }
            }}
            onDragLeave={(event) => {
              const next = event.relatedTarget;
              if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
                setDropActive(false);
              }
            }}
            onDrop={(event) => {
              const inTargetColumn =
                event.clientX - event.currentTarget.getBoundingClientRect().left >= x2;
              const id = event.dataTransfer.getData(DRAG_TYPE);
              const source = rows.find((row) => row.id === id);
              const targetElement = (event.target as HTMLElement).closest<HTMLElement>(
                '[data-route-target]',
              );
              const target = targetElement
                ? rows.find((row) => row.id === targetElement.dataset.routeTarget)
                : undefined;
              if (
                !inTargetColumn ||
                !ready ||
                editingId ||
                !source ||
                source.busy ||
                target?.busy ||
                target?.editing
              ) {
                setDropActive(false);

                return;
              }

              event.preventDefault();
              setDragging('');
              setDropActive(false);
              onOpen(id, target?.target ?? undefined);
            }}
            style={{ height: Math.max(0, totalSize - 8) + 12 }}
          >
            <svg
              className="trade-route-map__wires"
              aria-hidden="true"
            >
              <defs>
                {['connected', 'draft', 'error'].map((state) => (
                  <marker
                    key={state}
                    id={`${marker}-${state}`}
                    markerWidth="6"
                    markerHeight="6"
                    refX="5"
                    refY="3"
                    orient="auto"
                    markerUnits="userSpaceOnUse"
                  >
                    <path
                      d="M 0 0 L 6 3 L 0 6 Z"
                      className={`trade-route-map__arrow trade-route-map__arrow--${state}`}
                    />
                  </marker>
                ))}
              </defs>
              {wires.map((wire) => (
                <path
                  key={wire.id}
                  d={wire.path}
                  data-route-id={wire.id}
                  data-state={wire.state}
                  className="trade-route-map__wire"
                  markerEnd={`url(#${marker}-${wire.state})`}
                />
              ))}
            </svg>
            <div
              className="trade-route-map__dropzone"
              data-active={dropActive}
              data-testid="trade-route-dropzone"
              role="region"
              aria-label={t('copyRouteDropHint')}
            >
              {!connected && !editingId && (
                <div className="trade-route-map__empty-target">
                  <Link2
                    size={17}
                    aria-hidden="true"
                  />
                  <strong>{t('copyRouteDropTitle')}</strong>
                  <small>{t('copyRouteDropHint')}</small>
                </div>
              )}
            </div>
            {indices.map((index) => {
              const row = rows[index]!;

              return (
                <div
                  key={`source:${row.id}`}
                  className="trade-route-map__source"
                  data-route-source={row.id}
                  data-route-source-index={index}
                  data-state={
                    row.editing ? 'selected' : row.target ? 'connected' : 'missing'
                  }
                  style={{ top: 6 + index * ROW_STEP, height: ROW_HEIGHT }}
                  draggable={ready && !row.busy}
                  onDragStart={(event) => {
                    event.dataTransfer.setData(DRAG_TYPE, row.id);
                    event.dataTransfer.effectAllowed = 'link';
                    setDragging(row.id);
                  }}
                  onDragEnd={() => {
                    setDragging('');
                    setDropActive(false);
                  }}
                >
                  <Button
                    variant="ghost"
                    className="trade-route-map__source-button"
                    isDisabled={!ready || row.busy}
                    aria-label={`${t('copyChooseRouteSource')} ${row.code}`}
                    aria-pressed={row.editing}
                    onKeyDown={(event) => {
                      const next =
                        event.key === 'ArrowDown'
                          ? index + 1
                          : event.key === 'ArrowUp'
                            ? index - 1
                            : event.key === 'Home'
                              ? 0
                              : event.key === 'End'
                                ? rows.length - 1
                                : null;
                      if (next !== null && next >= 0 && next < rows.length) {
                        event.preventDefault();
                        pendingFocus.current = String(next);
                        scrollToIndex(next);
                        const target = board.current?.querySelector<HTMLElement>(
                          `[data-route-source-index="${next}"] button`,
                        );
                        if (target) {
                          target.focus({ preventScroll: true });
                          pendingFocus.current = null;
                        }
                      }
                    }}
                    onPress={() => onOpen(row.id)}
                  >
                    <span className="trade-route-map__symbol-icon">
                      <ChartCandlestick
                        size={15}
                        aria-hidden="true"
                      />
                    </span>
                    <span className="trade-route-map__symbol-text">
                      <strong>{row.code}</strong>
                      <small>{row.description || sourceName}</small>
                    </span>
                    <GripVertical
                      size={12}
                      className="trade-route-map__grip"
                      aria-hidden="true"
                    />
                  </Button>
                  <span
                    className="trade-route-map__port trade-route-map__port--source"
                    aria-hidden="true"
                  />
                </div>
              );
            })}
            {indices.map((index) => {
              const row = rows[index]!;
              if (!row.target && !row.editing) {
                return null;
              }

              return (
                <div
                  key={`target:${row.id}`}
                  className="trade-route-map__target"
                  data-route-target={row.id}
                  style={{ top: 6 + index * ROW_STEP, height: ROW_HEIGHT }}
                  data-testid={`trade-symbol-route-${sourceId}-${row.code}`}
                  data-state={
                    row.error
                      ? 'error'
                      : row.editing
                        ? 'selected'
                        : row.target
                          ? 'connected'
                          : 'missing'
                  }
                >
                  <span
                    className="trade-route-map__port trade-route-map__port--target"
                    aria-hidden="true"
                  />
                  <div className="trade-route-map__target-content">
                    <span
                      className="trade-route-map__symbol-icon"
                      aria-hidden="true"
                    >
                      {row.busy ? (
                        <LoaderCircle
                          size={15}
                          className="trade-route-map__spinner"
                        />
                      ) : row.target ? (
                        <Link2 size={15} />
                      ) : (
                        <CircleDashed size={15} />
                      )}
                    </span>
                    <div className="trade-route-map__symbol-text">
                      {row.editing && row.manual ? (
                        <Input
                          label={`${t('copyTradeSymbol')} ${row.code}`}
                          labelHidden
                          value={row.selected}
                          placeholder={t('copyTradeSymbolPlaceholder')}
                          onChange={(value) => onSelect(row.id, value)}
                          isDisabled={row.busy}
                          className="trade-route-map__select"
                        />
                      ) : row.editing ? (
                        <Select
                          label={`${t('copyTradeSymbol')} ${row.code}`}
                          labelHidden
                          value={row.selected}
                          options={row.options}
                          onChange={(value) => onSelect(row.id, value)}
                          isDisabled={row.busy || !row.options.length}
                          className="trade-route-map__select"
                        />
                      ) : (
                        <strong>{row.target || t('copyRouteUnlinked')}</strong>
                      )}
                      <small>
                        {row.editing
                          ? t('copyRouteReviewTarget')
                          : row.target
                            ? `${row.code} · ${t('copyConnected')}`
                            : row.code}
                      </small>
                    </div>
                    {row.target && !row.editing && (
                      <CheckCircle2
                        size={13}
                        className="trade-route-map__check"
                        aria-label={t('copyConnected')}
                      />
                    )}
                  </div>
                  <div className="trade-route-map__actions">
                    {row.editing ? (
                      <>
                        <Button
                          size="sm"
                          variant="primary"
                          className="trade-route-map__confirm"
                          aria-label={t('copyConnectMapping')}
                          isDisabled={!ready || row.busy || !row.selected}
                          onPress={() => onConnect(row.id)}
                        >
                          <Check
                            size={12}
                            aria-hidden="true"
                          />
                          <span>{t('copyConnectMapping')}</span>
                        </Button>
                        <Button
                          isIconOnly
                          size="sm"
                          variant="ghost"
                          aria-label={t('copyCancel')}
                          isDisabled={row.busy}
                          onPress={onCancel}
                        >
                          <X size={13} />
                        </Button>
                      </>
                    ) : (
                      <>
                        <Tooltip
                          content={
                            row.target ? t('copyChangeMapping') : t('copyConnectMapping')
                          }
                        >
                          <Button
                            isIconOnly
                            size="sm"
                            variant="ghost"
                            aria-label={
                              row.target
                                ? t('copyChangeMapping')
                                : t('copyConnectMapping')
                            }
                            isDisabled={!ready || row.busy}
                            onPress={() => onOpen(row.id)}
                          >
                            {row.target ? <Pencil size={13} /> : <Link2 size={13} />}
                          </Button>
                        </Tooltip>
                        {row.removable && (
                          <Tooltip content={t('copyDisconnectMapping')}>
                            <Button
                              isIconOnly
                              size="sm"
                              variant="ghost"
                              aria-label={t('copyDisconnectMapping')}
                              isDisabled={!ready || row.busy}
                              onPress={() => onDisconnect(row.id)}
                            >
                              <Unlink2 size={13} />
                            </Button>
                          </Tooltip>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </ScrollArea>
      <div className="trade-route-map__legend">
        <span>
          <i data-state="connected" />
          {t('copyConnected')}
        </span>
        {!!editingId && (
          <span>
            <i data-state="draft" />
            {t('copyRouteDraft')}
          </span>
        )}
        <small>{t('copyRouteDragHint')}</small>
      </div>
    </div>
  );
}
