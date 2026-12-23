import { Switch } from '../../../../../shared/ui/switch/Switch.tsx';
import { ControlInput } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import type { Field, Values } from '../../../lib/overlay-indicators/settings.ts';
import { IctNumberField } from '../ict-number-field/IctNumberField.tsx';
import { Select } from '../../../../../shared/ui/select/Select.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';

export function OverlaySettingsControl({
  item,
  value,
  update,
}: {
  item: Field;
  value: Values[string];
  update: (value: Values[string]) => void;
}) {
  const text = useTerminalText();

  if (item.type === 'bool') {
    return (
      <Switch
        label={text(item.label)}
        labelHidden
        checked={Boolean(value)}
        onChange={update}
        className="overlay-settings__switch"
      />
    );
  }

  if (item.type === 'int' || item.type === 'float') {
    return (
      <IctNumberField
        label={text(item.label)}
        value={Number(value)}
        min={item.min ?? -1e6}
        max={item.max}
        step={item.step ?? (item.type === 'int' ? 1 : 0.1)}
        onChange={update}
        className="overlay-settings__number"
      />
    );
  }
  if (item.type === 'color') {
    const color = String(value);
    const alpha = color.length === 9 ? color.slice(7) : 'ff';

    return (
      <div className="overlay-settings__color">
        <ControlInput
          type="color"
          aria-label={text(item.label)}
          value={color.slice(0, 7)}
          onChange={(e) => update(e.target.value + (color.length === 9 ? alpha : ''))}
          className="overlay-settings__color-input"
        />
        <IctNumberField
          label={`${text(item.label)} ${text('opacity')} (%)`}
          value={Math.round((parseInt(alpha, 16) / 255) * 100)}
          min={0}
          max={100}
          step={1}
          className="overlay-settings__number"
          onChange={(opacity) =>
            update(
              color.slice(0, 7) +
                Math.round((opacity / 100) * 255)
                  .toString(16)
                  .padStart(2, '0'),
            )
          }
        />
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
          '1D',
          '1W',
          '1M',
        ]
      : null);
  if (options) {
    return (
      <Select
        label={text(item.label)}
        value={String(value)}
        options={options.map((option) => ({
          value: String(option),
          label: text(String(option)),
        }))}
        onChange={(next) =>
          update(typeof item.default === 'number' ? Number(next) : next)
        }
        restoreFocus
        labelHidden
        className="overlay-settings__select"
        popoverClassName="overlay-settings__select-popover"
      />
    );
  }

  return (
    <ControlInput
      aria-label={text(item.label)}
      value={String(value)}
      onChange={(e) => update(e.target.value)}
      className="overlay-settings__text-input"
    />
  );
}
