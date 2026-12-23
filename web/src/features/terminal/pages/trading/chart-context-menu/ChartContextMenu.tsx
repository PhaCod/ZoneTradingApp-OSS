import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Bell,
  ClipboardCopy,
  ListTree,
  RotateCcw,
  Settings,
  Trash2,
  Zap,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../lib/utils.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import {
  buyOrderKind,
  sellOrderKind,
  type QuickOrderKind,
  type QuickOrderSide,
} from '../chart-quick-order/quickOrder.ts';

/** Pending orders at the clicked price, sized by the right panel's ticket. */
export interface ChartQuickOrder {
  bid: number;
  ask: number;
  /** Ticket lots, or null while the order panel is closed. */
  lots: string | null;
  oneClick: boolean;
  onPlace: (side: QuickOrderSide, kind: QuickOrderKind, price: number) => void;
}

// ── Chart context menu (TradingView-style right-click menu) ──────────────────
// Rendered by ChartPanel at the cursor position when the user right-clicks
// empty chart space (right-clicks on a drawing open the drawing menu instead).

export interface ChartContextMenuProps {
  x: number;
  y: number;
  /** Price under the cursor (null when the click landed off the price scale). */
  price: number | null;
  priceOffset?: number;
  pipDigits: number;
  symbol: string;
  drawingsCount: number;
  indicatorsCount: number;
  onClose: () => void;
  onResetView: () => void;
  onCopyPrice: (price: number) => void;
  onAddAlert?: (price: number) => void;
  quickOrder?: ChartQuickOrder;
  /** Price-scale "+" menu: alert and orders only. */
  compact?: boolean;
  onOpenObjectTree: () => void;
  onRemoveAllDrawings?: () => void;
  onClearIndicators?: () => void;
  onOpenSettings: () => void;
}

function MenuItem({
  icon,
  label,
  onClick,
  danger = false,
  trailing,
}: {
  icon?: ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
  trailing?: ReactNode;
}) {
  const text = useTerminalText();

  return (
    <ControlButton
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs transition-colors',
        danger
          ? 'text-red-400 hover:bg-red-500/10'
          : 'text-foreground hover:bg-secondary',
      )}
    >
      <span className="flex h-3.5 w-3.5 items-center justify-center text-muted-foreground">
        {icon}
      </span>
      <span className="flex-1 truncate">{text(label)}</span>
      {trailing}
    </ControlButton>
  );
}

function Separator() {
  return <div className="my-1 border-t border-border" />;
}

function TradeSection({
  price,
  priceOffset = 0,
  pipDigits,
  symbol,
  onAddAlert,
  quickOrder,
  onClose,
}: Pick<
  ChartContextMenuProps,
  'pipDigits' | 'priceOffset' | 'symbol' | 'onAddAlert' | 'quickOrder' | 'onClose'
> & { price: number }) {
  const text = useTerminalText();
  const p = (price + priceOffset).toFixed(pipDigits);
  const orders = quickOrder
    ? ([
        ['BUY', buyOrderKind(price, quickOrder.ask)],
        ['SELL', sellOrderKind(price, quickOrder.bid)],
      ] as const)
    : [];

  return (
    <>
      {onAddAlert && (
        <MenuItem
          icon={<Bell className="h-3.5 w-3.5" />}
          label={`${text('Add alert on')} ${symbol} ${text('at')} ${p}`}
          onClick={() => {
            onAddAlert(price);
            onClose();
          }}
        />
      )}
      {quickOrder &&
        orders.map(([side, kind]) => (
          <MenuItem
            key={side}
            icon={
              side === 'BUY' ? (
                <ArrowUpFromLine className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <ArrowDownToLine className="h-3.5 w-3.5 text-red-400" />
              )
            }
            label={[
              text(`${side === 'BUY' ? 'Buy' : 'Sell'} ${kind.toLowerCase()}`),
              quickOrder.lots,
              symbol,
              '@',
              p,
            ]
              .filter(Boolean)
              .join(' ')}
            trailing={
              quickOrder.oneClick ? (
                <Zap
                  aria-label={text('One-click trading')}
                  className="h-3 w-3 shrink-0 text-amber-400"
                />
              ) : undefined
            }
            onClick={() => {
              quickOrder.onPlace(side, kind, price);
              onClose();
            }}
          />
        ))}
    </>
  );
}

export function ChartContextMenu(props: ChartContextMenuProps) {
  const {
    x,
    y,
    price,
    pipDigits,
    drawingsCount,
    indicatorsCount,
    onClose,
    onResetView,
    onCopyPrice,
    onOpenObjectTree,
    onRemoveAllDrawings,
    onClearIndicators,
    onOpenSettings,
  } = props;
  const text = useTerminalText();

  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });

  // Clamp into the viewport once the real menu size is known.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) {
      return;
    }
    const rect = el.getBoundingClientRect();
    setPos({
      x: Math.min(x, window.innerWidth - rect.width - 8),
      y: Math.min(y, window.innerHeight - rect.height - 8),
    });
  }, [x, y]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <>
      {/* click-away backdrop (also swallows the next right-click) */}
      <div
        className="fixed inset-0 z-40"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        ref={menuRef}
        style={{ left: pos.x, top: pos.y }}
        className="fixed z-50 min-w-[230px] rounded-sm border border-border bg-card py-1"
      >
        {props.compact && price != null ? (
          <TradeSection
            {...props}
            price={price}
          />
        ) : (
          <>
            <MenuItem
              icon={<RotateCcw className="h-3.5 w-3.5" />}
              label={text('Reset chart view')}
              onClick={() => {
                onResetView();
                onClose();
              }}
            />
            {price != null && (
              <>
                <Separator />
                <MenuItem
                  icon={<ClipboardCopy className="h-3.5 w-3.5" />}
                  label={`${text('Copy price')} ${(price + (props.priceOffset ?? 0)).toFixed(pipDigits)}`}
                  onClick={() => {
                    onCopyPrice(price);
                    onClose();
                  }}
                />
                <Separator />
                <TradeSection
                  {...props}
                  price={price}
                />
              </>
            )}
            <Separator />
            <MenuItem
              icon={<ListTree className="h-3.5 w-3.5" />}
              label={text('Object tree')}
              onClick={() => {
                onOpenObjectTree();
                onClose();
              }}
            />
            {(drawingsCount > 0 || indicatorsCount > 0) && <Separator />}
            {drawingsCount > 0 && onRemoveAllDrawings && (
              <MenuItem
                icon={<Trash2 className="h-3.5 w-3.5" />}
                label={`${text('Remove')} ${drawingsCount} ${text(drawingsCount === 1 ? 'drawing' : 'drawings')}`}
                danger
                onClick={() => {
                  onRemoveAllDrawings();
                  onClose();
                }}
              />
            )}
            {indicatorsCount > 0 && onClearIndicators && (
              <MenuItem
                icon={<Trash2 className="h-3.5 w-3.5" />}
                label={`${text('Remove')} ${indicatorsCount} ${text(indicatorsCount === 1 ? 'indicator' : 'indicators')}`}
                danger
                onClick={() => {
                  onClearIndicators();
                  onClose();
                }}
              />
            )}
            <Separator />
            <MenuItem
              icon={<Settings className="h-3.5 w-3.5" />}
              label={text('Chart Settings…')}
              onClick={() => {
                onOpenSettings();
                onClose();
              }}
            />
          </>
        )}
      </div>
    </>
  );
}
