import { Switch } from '../../../../../shared/ui/switch/Switch.tsx';
import { ControlInput } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { pineTextPixels } from '../../../lib/ict/appearance.ts';
import type { IctInput, IctValue } from '../../../lib/ict/settings.ts';
import { IctNumericInput } from '../ict-numeric-input/IctNumericInput.tsx';
import { IctSymbolPicker } from '../ict-symbol-picker/IctSymbolPicker.tsx';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';
import { SessionTimePicker } from '../session-time-picker/SessionTimePicker.tsx';
import type { SearchableSymbol } from '../symbol-search-dialog/SymbolSearchDialog.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';

export function IctInputControl({
  item,
  value,
  onChange,
  symbols,
}: {
  item: IctInput;
  value: IctValue;
  onChange: (value: IctValue) => void;
  symbols: readonly SearchableSymbol[];
}) {
  const text = useTerminalText();
  const label = `${text(item.label)} (${item.key})`;
  if (item.type === 'bool') {
    return (
      <Switch
        label={label}
        labelHidden
        checked={Boolean(value)}
        onChange={onChange}
      />
    );
  }

  if (item.type === 'font-size') {
    return (
      <IctNumericInput
        value={pineTextPixels(String(value))}
        item={item}
        onChange={onChange}
      />
    );
  }
  if (item.type === 'int' || item.type === 'float') {
    return (
      <IctNumericInput
        value={Number(value)}
        item={item}
        onChange={onChange}
      />
    );
  }
  if (item.type === 'session') {
    return (
      <SessionTimePicker
        label={label}
        value={String(value)}
        onChange={onChange}
      />
    );
  }
  if (item.type === 'symbol') {
    return (
      <IctSymbolPicker
        label={label}
        value={String(value)}
        symbols={symbols}
        onChange={onChange}
      />
    );
  }
  if (item.type === 'color') {
    const color = String(value);
    const alpha =
      color.length === 9 ? Math.round((parseInt(color.slice(7), 16) / 255) * 100) : 100;

    return (
      <div className="flex items-center gap-2">
        <ControlInput
          type="color"
          aria-label={label}
          value={color.slice(0, 7)}
          onChange={(e) =>
            onChange(e.target.value + (color.length === 9 ? color.slice(7) : ''))
          }
          className="h-7 w-9 rounded-sm border border-border bg-background p-0.5"
        />
        <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
          <ControlInput
            type="number"
            aria-label={`${label} ${text('opacity')}`}
            min={0}
            max={100}
            step={1}
            value={alpha}
            onChange={(e) =>
              onChange(
                color.slice(0, 7) +
                  Math.round(
                    (Math.max(0, Math.min(100, Number(e.target.value))) / 100) * 255,
                  )
                    .toString(16)
                    .padStart(2, '0'),
              )
            }
            className="h-7 w-12 rounded-sm border border-border bg-background px-1 text-right text-[11px] text-foreground outline-none"
          />
          %
        </label>
      </div>
    );
  }
  const options =
    item.options ??
    (item.type === 'timeframe'
      ? [
          '1S',
          '5S',
          '15S',
          '30S',
          '1',
          '3',
          '5',
          '15',
          '30',
          '60',
          '120',
          '240',
          'D',
          'W',
        ]
      : null);
  if (options) {
    return (
      <ReplayDropdown
        label={label}
        value={String(value)}
        options={options.map((value) => ({ value, label: value }))}
        onChange={onChange}
        className="min-w-24 max-w-[220px]"
        restoreFocus
      />
    );
  }

  return (
    <div>
      <ControlInput
        type="text"
        aria-label={label}
        value={String(value)}
        placeholder={item.type === 'session' ? 'HHMM-HHMM' : undefined}
        onChange={(e) => onChange(e.target.value)}
        className="h-7 w-44 max-w-[42vw] rounded-sm border border-border bg-background px-2 text-xs outline-none focus:border-primary"
      />
    </div>
  );
}
