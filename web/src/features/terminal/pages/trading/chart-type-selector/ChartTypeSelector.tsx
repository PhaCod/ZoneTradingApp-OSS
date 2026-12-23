import {
  Bubbles,
  CandlestickChart,
  ChartArea,
  Check,
  Columns3,
  LineChart,
} from 'lucide-react';

import { useRef, useState } from 'react';

import * as DropdownMenu from '../../../../../shared/ui/menu-parts/MenuParts.tsx';

import { cn } from '../../../lib/utils.ts';

import { CHART_DROPDOWN, CHART_ICON_CONTROL } from '../chartControlStyles.ts';

import { CHART_TYPE_LABELS, normalizeChartType, type ChartType } from '../chartTypes.ts';

import { useDismissChartDropdown } from '../useDismissChartDropdown.ts';

import { useShortcutBindings } from '../../../../keyboard-shortcuts/index.ts';

import './chart-type-selector.css';

/* ========================================
   OHLC Bars icon
   ======================================== */

function HeikinAshiIcon({
  className,
  size = 14,
  strokeWidth = 1.7,
}: {
  className?: string;
  size?: number;
  strokeWidth?: number;
}) {
  // Two smoothed candles: a filled rising body beside a hollow one.
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 3v3M8 16v5M16 6v4M16 18v3" />
      <rect
        x="5"
        y="6"
        width="6"
        height="10"
        rx="1"
        fill="currentColor"
      />
      <rect
        x="13"
        y="10"
        width="6"
        height="8"
        rx="1"
      />
    </svg>
  );
}

function BarsIcon({
  className,
  size = 14,
  strokeWidth = 1.7,
}: {
  className?: string;
  size?: number;
  strokeWidth?: number;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 5v14M2 10h3M5 14h3" />
      <path d="M12 2v17M9 7h3M12 12h3" />
      <path d="M19 5v17M16 15h3M19 9h3" />
    </svg>
  );
}

/* ========================================
   Chart type definitions
   `shortcut` is the rebindable keyboard action id.
   ======================================== */

const CHART_TYPE_OPTIONS = [
  {
    value: 'candles',
    label: 'Candles',
    Icon: CandlestickChart,
    shortcut: 'chart.typeCandles',
  },
  {
    value: 'heikin-ashi',
    label: 'Heikin Ashi',
    Icon: HeikinAshiIcon,
    shortcut: undefined,
  },
  {
    value: 'line',
    label: 'Line',
    Icon: LineChart,
    shortcut: 'chart.typeLine',
  },
  {
    value: 'area',
    label: 'Area',
    Icon: ChartArea,
    shortcut: undefined,
  },
  {
    value: 'bars',
    label: 'Bars',
    Icon: BarsIcon,
    shortcut: undefined,
  },
  {
    value: 'footprint',
    label: 'Footprint',
    Icon: Columns3,
    shortcut: 'chart.toggleFootprint',
  },
  {
    value: 'bubble',
    label: 'Bubble',
    Icon: Bubbles,
    shortcut: undefined,
  },
] as const;

/* ========================================
   Chart type selector
   ======================================== */

export function ChartTypeSelector({
  value,
  onChange,
  variant = 'toolbar',
}: {
  value: ChartType;
  onChange: (value: ChartType) => void;
  variant?: 'toolbar' | 'pane';
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const [open, setOpen] = useState(false);
  const bindings = useShortcutBindings();
  const triggerShortcuts =
    CHART_TYPE_OPTIONS.map(({ shortcut }) =>
      shortcut ? bindings.aria(shortcut) : undefined,
    )
      .filter(Boolean)
      .join(' ') || undefined;

  useDismissChartDropdown(open, triggerRef, () => setOpen(false), contentRef);

  const activeOption = CHART_TYPE_OPTIONS.find((option) => option.value === value);

  const ActiveIcon = activeOption?.Icon ?? CandlestickChart;

  const handleChange = (next: string) => {
    const nextType = normalizeChartType(next);

    if (nextType !== value) {
      onChange(nextType);
    }

    setOpen(false);

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        triggerRef.current?.blur();
      });
    });
  };

  return (
    <DropdownMenu.Root
      modal={false}
      open={open}
      onOpenChange={setOpen}
    >
      {/* ========================================
          Trigger
          ======================================== */}

      <DropdownMenu.Trigger
        ref={triggerRef}
        type="button"
        aria-label={`Chart type: ${CHART_TYPE_LABELS[value]}`}
        aria-keyshortcuts={triggerShortcuts}
        data-variant={variant}
        className={cn(
          variant === 'pane' ? 'pane-control pane-control--icon' : CHART_ICON_CONTROL,

          'chart-type-selector-trigger',
        )}
      >
        <ActiveIcon
          className="chart-type-selector-trigger-icon"
          size={14}
          strokeWidth={1.7}
          aria-hidden="true"
        />
      </DropdownMenu.Trigger>

      {/* ========================================
          Dropdown
          ======================================== */}

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          ref={contentRef}
          align="start"
          sideOffset={5}
          className={cn(CHART_DROPDOWN, 'chart-type-selector-menu')}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            triggerRef.current?.blur();
          }}
        >
          <DropdownMenu.RadioGroup
            value={value}
            onValueChange={handleChange}
            className="chart-type-selector-list"
          >
            {CHART_TYPE_OPTIONS.map(({ value: type, label, Icon, shortcut }) => {
              const selected = value === type;

              return (
                <DropdownMenu.RadioItem
                  key={type}
                  value={type}
                  aria-label={label}
                  aria-keyshortcuts={shortcut ? bindings.aria(shortcut) : undefined}
                  data-selected={selected}
                  className="chart-type-selector-item"
                >
                  {/* Chart type icon */}

                  <Icon
                    className="chart-type-selector-item-icon"
                    size={14}
                    strokeWidth={1.7}
                    aria-hidden="true"
                  />

                  {/* Label */}

                  <span className="chart-type-selector-label">{label}</span>

                  {/* Keyboard shortcut */}

                  <kbd className="chart-type-selector-shortcut">
                    {shortcut ? bindings.label(shortcut) : ''}
                  </kbd>

                  {/* Selected indicator */}

                  <span
                    className="chart-type-selector-check"
                    aria-hidden="true"
                  >
                    {selected && (
                      <Check
                        size={12}
                        strokeWidth={1.8}
                      />
                    )}
                  </span>
                </DropdownMenu.RadioItem>
              );
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
