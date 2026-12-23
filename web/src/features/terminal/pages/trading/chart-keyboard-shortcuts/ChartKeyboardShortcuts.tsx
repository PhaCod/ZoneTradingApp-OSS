import { Clock, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import type { ChartType } from '../chartTypes.ts';
import { TIMEFRAMES, type Timeframe } from '../constants.ts';
import { searchSymbols } from '../symbol-search-dialog/helpers.ts';
import { marketSymbolKey } from '../../../../market-data/source.ts';
import {
  SymbolSearchDialog,
  type SearchableSymbol,
} from '../symbol-search-dialog/SymbolSearchDialog.tsx';
import { parseTimeframeInput } from '../timeframeInput.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import { getResolvedBindings } from '../../../../keyboard-shortcuts/index.ts';

/** Rebindable chart-type actions; `null` toggles footprint and back. */
const CHART_TYPE_ACTIONS: Record<string, ChartType | null> = {
  'chart.typeCandles': 'candles',
  'chart.typeLine': 'line',
  'chart.toggleFootprint': null,
};

export function ChartKeyboardShortcuts({
  onChartTypeChange,
  onTimeframeChange,
  label,
  chartType = 'candles',
  previousChartType,
  symbols = [],
  onSymbolChange,
}: {
  onChartTypeChange: (type: ChartType) => void;
  onTimeframeChange: (timeframe: Timeframe) => void;
  label: string;
  chartType?: ChartType;
  previousChartType?: Exclude<ChartType, 'footprint'>;
  symbols?: SearchableSymbol[];
  onSymbolChange?: (symbol: string) => void;
}) {
  const [input, setInput] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [symbolQuery, setSymbolQuery] = useState<string | null>(null);
  const [symbolSubmitted, setSymbolSubmitted] = useState(false);
  const symbolInputRef = useRef<HTMLInputElement>(null);
  const symbolContentRef = useRef<HTMLDivElement>(null);
  const previousType = useRef<ChartType>(previousChartType ?? 'candles');
  const currentType = useRef(chartType);
  currentType.current = chartType;
  if (chartType !== 'footprint') {
    previousType.current = chartType;
  } else if (previousChartType) {
    previousType.current = previousChartType;
  }
  // Opening the portal and transferring focus are asynchronous. Keep the draft
  // immediately available to keys arriving before React mounts/focuses the input.
  const draftRef = useRef<string | null>(null);
  const symbolDraftRef = useRef<string | null>(null);
  const parsed = input == null ? null : parseTimeframeInput(input);

  const close = useCallback(() => {
    draftRef.current = null;
    setInput(null);
  }, []);
  const applyInterval = useCallback(
    (value: string) => {
      const timeframe = parseTimeframeInput(value);
      if (!timeframe) {
        setSubmitted(true);

        return;
      }
      onTimeframeChange(timeframe);
      close();
    },
    [close, onTimeframeChange],
  );
  const closeSymbolSearch = useCallback(() => {
    symbolDraftRef.current = null;
    setSymbolQuery(null);
    setSymbolSubmitted(false);
  }, []);
  const applySymbol = useCallback(
    (query: string) => {
      // Letters open symbol search, but a prefix-unit interval such as H1, M15
      // or S30 typed there still changes the interval.
      const interval = /^[smhdw]\d+$/i.test(query.trim())
        ? parseTimeframeInput(query.trim())
        : null;
      if (interval) {
        onTimeframeChange(interval);
        closeSymbolSearch();

        return;
      }
      const match = searchSymbols(symbols, query)[0];
      if (!match) {
        setSymbolSubmitted(true);

        return;
      }
      onSymbolChange?.(marketSymbolKey(match));
      closeSymbolSearch();
    },
    [closeSymbolSearch, onSymbolChange, onTimeframeChange, symbols],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }
      const modified = event.ctrlKey || event.metaKey || event.altKey;
      const target = event.target;
      const key = event.key.toLowerCase();
      if (modified && (symbolDraftRef.current != null || draftRef.current != null)) {
        return;
      }
      if (symbolDraftRef.current != null) {
        const insidePopup =
          target instanceof Node && symbolContentRef.current?.contains(target);
        if (!insidePopup) {
          if (key === 'enter') {
            event.preventDefault();
            applySymbol(symbolDraftRef.current);
          } else if (key === 'escape') {
            event.preventDefault();
            closeSymbolSearch();
          } else if (!event.isComposing && /^[a-z0-9]$/.test(key)) {
            event.preventDefault();
            symbolDraftRef.current += key.toUpperCase();
            setSymbolQuery(symbolDraftRef.current);
            setSymbolSubmitted(false);
          } else if (key === 'backspace') {
            event.preventDefault();
            symbolDraftRef.current = symbolDraftRef.current.slice(0, -1);
            setSymbolQuery(symbolDraftRef.current);
            setSymbolSubmitted(false);
          }
        }

        return;
      }
      if (draftRef.current != null) {
        const insidePopup =
          target instanceof Node && contentRef.current?.contains(target);
        if (!insidePopup) {
          if (key === 'enter') {
            event.preventDefault();
            applyInterval(draftRef.current);
          } else if (key === 'escape') {
            event.preventDefault();
            close();
          } else if (!event.isComposing && /^[0-9smhdw]$/.test(key)) {
            event.preventDefault();
            draftRef.current += key.toUpperCase();
            setInput(draftRef.current);
          }
        }

        return;
      }
      if (event.isComposing) {
        return;
      }
      if (
        target instanceof Element &&
        target.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="menu"], [role="listbox"], [role="dialog"]',
        )
      ) {
        return;
      }
      if (
        document.querySelector(
          '[role="dialog"][aria-modal="true"], [role="menu"], [role="listbox"]',
        )
      ) {
        return;
      }
      const bindings = getResolvedBindings();
      const action = bindings.match(event, ['chart']);
      if (action && action in CHART_TYPE_ACTIONS) {
        if (event.repeat) {
          return;
        }
        event.preventDefault();
        const next =
          action === 'chart.toggleFootprint'
            ? currentType.current === 'footprint'
              ? previousType.current
              : 'footprint'
            : CHART_TYPE_ACTIONS[action]!;
        if (next !== 'footprint') {
          previousType.current = next;
        }
        currentType.current = next;
        onChartTypeChange(next);

        return;
      }
      // Modified chords and keys bound to any other action belong to their owner;
      // bound bare letters therefore never start type-to-search.
      if (modified || bindings.match(event) !== null) {
        return;
      }
      // Digits start the interval prompt. Letters search symbols when that is
      // available, so symbols starting with S/M/H/D/W stay reachable.
      if (/^[0-9]$/.test(key) || (!onSymbolChange && /^[smhdw]$/.test(key))) {
        event.preventDefault();
        setSubmitted(false);
        draftRef.current = key.toUpperCase();
        setInput(draftRef.current);
      } else if (onSymbolChange && /^[a-z]$/.test(key)) {
        event.preventDefault();
        symbolDraftRef.current = key.toUpperCase();
        setSymbolQuery(symbolDraftRef.current);
        setSymbolSubmitted(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    applyInterval,
    applySymbol,
    close,
    closeSymbolSearch,
    onChartTypeChange,
    onSymbolChange,
  ]);

  return (
    <>
      <SymbolSearchDialog
        query={symbolQuery}
        symbols={symbols}
        submitted={symbolSubmitted}
        inputRef={symbolInputRef}
        contentRef={symbolContentRef}
        onQueryChange={(value) => {
          symbolDraftRef.current = value;
          setSymbolQuery(value);
          setSymbolSubmitted(false);
        }}
        onSubmit={applySymbol}
        onSelect={(symbol) => {
          onSymbolChange?.(symbol);
          closeSymbolSearch();
        }}
        onClose={closeSymbolSearch}
      />
      <Dialog.Root
        open={input != null}
        onOpenChange={(open) => {
          if (!open) {
            close();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[140] bg-black/25" />
          <Dialog.Content
            ref={contentRef}
            className="fixed left-1/2 top-[24%] z-[141] w-[min(360px,calc(100vw-2rem))] -translate-x-1/2 rounded-md border border-border bg-card text-card-foreground outline-none"
            onCloseAutoFocus={(event) => event.preventDefault()}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              inputRef.current?.focus();
            }}
          >
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <Dialog.Title className="flex items-center gap-2 text-sm font-medium">
                <Clock className="h-4 w-4 text-muted-foreground" />
                <TerminalText label={'Change interval'} />
              </Dialog.Title>
              <Dialog.Close
                aria-label="Close interval input"
                className="rounded p-1 text-muted-foreground hover:bg-secondary"
              >
                <X className="h-3.5 w-3.5" />
              </Dialog.Close>
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                applyInterval(inputRef.current?.value ?? draftRef.current ?? '');
              }}
              className="space-y-3 p-4"
            >
              <Dialog.Description className="text-xs text-muted-foreground">
                {label}{' '}
                <TerminalText label={'· Type minutes, H1 or 30S, then press Enter.'} />
              </Dialog.Description>
              <div className="flex h-11 items-center gap-2 rounded border border-border bg-background px-3 focus-within:border-primary/60">
                <ControlInput
                  ref={inputRef}
                  aria-label="Chart interval"
                  value={input ?? ''}
                  onChange={(event) => {
                    draftRef.current = event.target.value.toUpperCase();
                    setInput(draftRef.current);
                    setSubmitted(false);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') {
                      return;
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    // Read the DOM value, including pending IME composition, rather
                    // than waiting for an implicit form submit or a state update.
                    applyInterval(event.currentTarget.value);
                  }}
                  aria-invalid={submitted && !parsed}
                  className="min-w-0 flex-1 border-0 bg-transparent p-0 text-lg font-medium tabular-nums outline-none focus:ring-0"
                  autoComplete="off"
                  spellCheck={false}
                />
                <span className="text-xs text-muted-foreground">{parsed ?? '—'}</span>
              </div>
              {submitted && !parsed && (
                <p
                  role="alert"
                  className="text-xs text-destructive"
                >
                  <TerminalText label={'Choose a supported interval:'} />{' '}
                  {TIMEFRAMES.join(', ')}.
                </p>
              )}
              <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                <span>
                  <TerminalText label={'Esc to cancel'} />
                </span>
                <ControlButton
                  type="submit"
                  className="rounded bg-secondary px-3 py-1.5 text-xs text-foreground hover:bg-secondary/70"
                >
                  <TerminalText label={'Apply ↵'} />
                </ControlButton>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
