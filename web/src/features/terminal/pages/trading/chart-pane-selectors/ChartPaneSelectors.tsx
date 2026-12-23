import { Check, Settings2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import {
  INDICATOR_REGISTRY,
  WITHDRAWN_INDICATORS,
  type IndicatorType,
} from '../../../lib/indicators.ts';
import { cn } from '../../../lib/utils.ts';
import type { Symbol } from '../../../services/schemas.ts';
import { IndicatorIcon } from '../chart-tool-icons/ChartToolIcons.tsx';
import { CHART_DROPDOWN, CHART_DROPDOWN_ITEM } from '../chartControlStyles.ts';
import type { Timeframe } from '../constants.ts';
import { useChartPreferences } from '../../../hooks/useChartPreferences.ts';
import { toolbarTimeframes } from '../toolbar-timeframes/model.ts';
import { SymbolSwitcher } from '../../../../chart/components/symbol-switcher/SymbolSwitcher.tsx';
import type { MarketSymbol } from '../../../../market-data/api.ts';
import { MT5_SOURCE } from '../../../../market-data/source.ts';
import { openIctSettings } from '../ict-settings-host/helpers.ts';
import { IctSettingsHost } from '../ict-settings-host/IctSettingsHost.tsx';
import {
  ExtraIndicatorSettingsButton,
  ExtraIndicatorSettingsHost,
} from '../overlay-indicator-settings/OverlayIndicatorSettings.tsx';
import { useDismissChartDropdown } from '../useDismissChartDropdown.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';

/** Pane symbol control opens the same search panel as Ctrl+K. */
export function ChartPaneSymbolDropdown({
  symbols,
  value,
  onChange,
}: {
  symbols: Symbol[];
  value: string;
  onChange: (symbol: string) => void;
}) {
  const text = useTerminalText();
  const marketSymbols = useMemo<MarketSymbol[]>(
    () =>
      symbols.map((symbol) => ({
        ...symbol,
        displayName: symbol.displayName ?? undefined,
        source: symbol.source ?? MT5_SOURCE,
      })),
    [symbols],
  );

  return (
    <div className="relative min-w-0 flex-1">
      <SymbolSwitcher
        symbol={value}
        symbols={marketSymbols}
        onChange={onChange}
        renderTrigger={(show, open) => (
          <ControlButton
            type="button"
            aria-label={text('Chart symbol')}
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={show}
            className="pane-control pane-control--symbol"
          >
            <span className="min-w-0 flex-1 truncate text-xs font-semibold tracking-tight text-foreground">
              {value}
            </span>
          </ControlButton>
        )}
      />
    </div>
  );
}

export function ChartPaneIndicatorsDropdown({
  indicators,
  onToggle,
  settingsScope = 'single',
}: {
  indicators: IndicatorType[];
  onToggle: (indicator: IndicatorType) => void;
  settingsScope?: string;
}) {
  const text = useTerminalText();
  const [open, setOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number } | null>(
    null,
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);
  useDismissChartDropdown(open, rootRef, close);

  const showMenu = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }
    const width = Math.min(240, window.innerWidth - 16);
    setMenuPosition({
      top: Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 320)),
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
    });
    setOpen(true);
  };

  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
    >
      <IctSettingsHost scope={settingsScope} />
      <ExtraIndicatorSettingsHost scope={settingsScope} />
      <ControlButton
        type="button"
        aria-label={text('Chart indicators')}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close() : showMenu())}
        className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors border ${
          open || indicators.length > 0
            ? 'border-primary/50 text-primary'
            : 'text-muted-foreground hover:border-border hover:bg-secondary hover:text-foreground'
        }`}
      >
        <IndicatorIcon className="h-[18px] w-[18px]" />
        {indicators.length > 0 && (
          <span className="absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-0.5 text-[8px] font-semibold leading-none text-primary-foreground">
            {indicators.length}
          </span>
        )}
      </ControlButton>
      {open && menuPosition && (
        <div
          role="listbox"
          aria-label={text('Chart indicators')}
          className={cn(
            CHART_DROPDOWN,
            'fixed max-h-[min(384px,calc(100vh-16px))] w-[240px] overflow-y-auto',
          )}
          style={menuPosition}
        >
          <div className="px-2 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            {text('Indicators for this chart')}
          </div>
          {INDICATOR_REGISTRY.filter(
            (indicator) =>
              !WITHDRAWN_INDICATORS.has(indicator.type) ||
              indicators.includes(indicator.type),
          ).map((indicator) => {
            const active = indicators.includes(indicator.type);

            return (
              <div
                key={indicator.type}
                className="flex items-center gap-0.5"
              >
                <ControlButton
                  key={indicator.type}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => onToggle(indicator.type)}
                  className={cn(
                    CHART_DROPDOWN_ITEM,
                    'min-w-0 flex-1',
                    active ? 'bg-primary/10 text-primary' : 'text-foreground',
                  )}
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: indicator.color }}
                  />
                  <span className="min-w-0 flex-1 truncate">{indicator.label}</span>
                  <span className="shrink-0 text-[9px] text-muted-foreground">
                    {indicator.pane}
                  </span>
                  {active && <Check className="h-3 w-3 shrink-0 text-primary" />}
                </ControlButton>
                {indicator.type === 'ICT' && (
                  <ControlButton
                    type="button"
                    aria-label={text('Configure ICT')}
                    title={text('ICT settings')}
                    onClick={() => {
                      openIctSettings(settingsScope);
                      close();
                    }}
                    className="mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    <Settings2 className="h-3.5 w-3.5" />
                  </ControlButton>
                )}
                <ExtraIndicatorSettingsButton
                  type={indicator.type}
                  scope={settingsScope}
                  onOpened={close}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ChartPaneTimeframeDropdown({
  value,
  onChange,
}: {
  value: Timeframe;
  onChange: (timeframe: Timeframe) => void;
}) {
  const text = useTerminalText();
  const preferences = useChartPreferences();
  const [open, setOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number } | null>(
    null,
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);
  useDismissChartDropdown(open, rootRef, close);

  const showMenu = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }
    setMenuPosition({
      top: Math.max(
        8,
        Math.min(
          rect.bottom + 6,
          window.innerHeight - Math.min(392, window.innerHeight - 16),
        ),
      ),
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 124)),
    });
    setOpen(true);
  };

  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
    >
      <ControlButton
        type="button"
        aria-label={text('Chart timeframe')}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close() : showMenu())}
        className="pane-control pane-control--timeframe"
      >
        {value}
      </ControlButton>
      {open && menuPosition && (
        <div
          role="listbox"
          aria-label={text('Timeframes')}
          className={cn(
            CHART_DROPDOWN,
            'fixed max-h-[min(384px,calc(100vh-16px))] w-[116px] overflow-y-auto',
          )}
          style={menuPosition}
        >
          {toolbarTimeframes(preferences.toolbarTimeframes, value).map((timeframe) => (
            <ControlButton
              key={timeframe}
              type="button"
              role="option"
              aria-selected={timeframe === value}
              onClick={(event) => {
                onChange(timeframe);
                close();
                event.currentTarget.blur();
              }}
              className={cn(
                CHART_DROPDOWN_ITEM,
                'justify-between',
                timeframe === value
                  ? 'bg-primary/10 font-semibold text-primary'
                  : 'text-foreground',
              )}
            >
              {timeframe}
              {timeframe === value && <Check className="h-3.5 w-3.5" />}
            </ControlButton>
          ))}
        </div>
      )}
    </div>
  );
}
