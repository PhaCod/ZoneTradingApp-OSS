import { Search } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { resolveIctSymbol } from '../../../lib/ict/security.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { searchSymbols } from '../symbol-search-dialog/helpers.ts';
import { marketSymbolKey } from '../../../../market-data/source.ts';
import {
  SymbolSearchDialog,
  type SearchableSymbol,
} from '../symbol-search-dialog/SymbolSearchDialog.tsx';

export function IctSymbolPicker({
  label,
  value,
  symbols,
  onChange,
}: {
  label: string;
  value: string;
  symbols: readonly SearchableSymbol[];
  onChange: (symbol: string) => void;
}) {
  const text = useTerminalText();
  const [query, setQuery] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();
  const names = useMemo(() => symbols.map(marketSymbolKey), [symbols]);
  const resolved = useMemo(() => resolveIctSymbol(value, names), [value, names]);
  const close = () => {
    setQuery(null);
    setSubmitted(false);
  };
  const select = (name: string) => {
    if (name !== value) {
      onChange(name);
    }
    close();
  };

  return (
    <div className="w-48 max-w-[45vw]">
      <ControlButton
        ref={triggerRef}
        type="button"
        aria-label={text(label)}
        aria-haspopup="dialog"
        aria-expanded={query != null}
        aria-describedby={descriptionId}
        aria-invalid={symbols.length > 0 && !resolved}
        onClick={() => {
          setSubmitted(false);
          setQuery('');
        }}
        className="flex h-8 w-full items-center gap-2 rounded-sm border border-border bg-background px-2 text-left text-xs hover:border-primary/50"
      >
        <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{(resolved ?? value) || text('Choose symbol')}</span>
      </ControlButton>
      <p
        id={descriptionId}
        className="mt-1 text-[10px] leading-4 text-muted-foreground"
      >
        {!symbols.length
          ? text('Loading broker symbols…')
          : resolved
            ? text('Broker symbol:') + ' ' + resolved
            : text('Symbol unavailable. Choose a broker symbol.')}
      </p>
      <SymbolSearchDialog
        title={text('Select SMT symbol')}
        layer="settings"
        query={query}
        symbols={symbols}
        selectedSymbol={resolved ?? value}
        onQueryChange={(value) => {
          setQuery(value);
          setSubmitted(false);
        }}
        onSelect={select}
        onClose={close}
        submitted={submitted}
        onSubmit={(value) => {
          const match = searchSymbols(symbols, value)[0];
          if (match) {
            select(marketSymbolKey(match));
          } else {
            setSubmitted(true);
          }
        }}
        returnFocusRef={triggerRef}
      />
    </div>
  );
}
