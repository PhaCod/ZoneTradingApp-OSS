import { ChevronDown, ChevronUp, RotateCcw, type LucideIcon } from 'lucide-react';
import { type ReactNode } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { Tooltip } from '../../../../../../shared/ui/index.ts';
import { Switch as SharedSwitch } from '../../../../../../shared/ui/switch/Switch.tsx';
import { type ChartPreferences } from '../../../../hooks/useChartPreferences.ts';
import { cn } from '../../../../lib/utils.ts';
import { useUpdateChartPreferences } from '../context.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';

export function Section({
  title,
  icon: Icon,
  guide,
  children,
}: {
  title: string;
  icon?: LucideIcon;
  /** Id the tab's guide highlights (`data-guide`). */
  guide?: string;
  children: ReactNode;
}) {
  const text = useTerminalText();

  return (
    <section
      className="chart-settings-dialog__group"
      data-guide={guide}
    >
      <h3 className="chart-settings-dialog__group-title">
        {Icon && (
          <Icon
            className="h-3.5 w-3.5 text-muted-foreground"
            aria-hidden="true"
          />
        )}
        {text(title)}
      </h3>
      {children}
    </section>
  );
}

export function Row({
  label,
  hint,
  children,
  disabled,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
  disabled?: boolean;
}) {
  const text = useTerminalText();

  return (
    <div className={cn('chart-settings-dialog__row', disabled && 'opacity-40')}>
      <div className="chart-settings-dialog__row-copy">
        <div className="chart-settings-dialog__label">{text(label)}</div>
        {hint && <p className="chart-settings-dialog__hint">{text(hint)}</p>}
      </div>
      <div className="chart-settings-dialog__row-controls">{children}</div>
    </div>
  );
}

export function Switch({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  const text = useTerminalText();

  return (
    <SharedSwitch
      label={text(label)}
      labelHidden
      checked={checked}
      onChange={onChange}
      isDisabled={disabled}
      className="chart-settings-switch"
    />
  );
}

export function ToggleRow({
  label,
  hint,
  checked,
  onChange,
  disabled,
  children,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <Row
      label={label}
      hint={hint}
      disabled={disabled}
    >
      {children}
      <Switch
        label={label}
        checked={checked}
        onChange={onChange}
        disabled={disabled}
      />
    </Row>
  );
}

export type ColorPreference = Extract<
  keyof ChartPreferences,
  `color${string}` | `candle${string}Color`
>;

export function ColorSwatch({
  label,
  pref,
  value,
  fallback,
}: {
  label: string;
  pref: ColorPreference;
  value: string;
  fallback: string;
}) {
  const text = useTerminalText();
  const update = useUpdateChartPreferences();
  const color = value || fallback;
  const inputColor = /^#[0-9a-f]{3}$/i.test(color)
    ? `#${color
        .slice(1)
        .split('')
        .map((digit) => digit + digit)
        .join('')}`
    : color;

  return (
    <ControlInput
      type="color"
      aria-label={text(label)}
      value={inputColor}
      onChange={(event) => update({ [pref]: event.target.value })}
      className="chart-settings-dialog__swatch"
    />
  );
}

export function MeasureColorSwatch({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const text = useTerminalText();

  return (
    <ControlInput
      type="color"
      aria-label={text(label)}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="chart-settings-dialog__swatch"
    />
  );
}

export function ColorRow({
  label,
  pref,
  value,
  fallback,
}: {
  label: string;
  pref: ColorPreference;
  value: string;
  fallback: string;
}) {
  const text = useTerminalText();
  const update = useUpdateChartPreferences();

  return (
    <Row label={text(label)}>
      <ColorSwatch
        label={text(label)}
        pref={pref}
        value={value}
        fallback={fallback}
      />
      {value && (
        <Tooltip
          content={text('Use default color')}
          placement="top"
          delay={180}
          closeDelay={0}
          offset={6}
          wrapTrigger
        >
          <ControlButton
            type="button"
            aria-label={`${text('Reset')} ${text(label)}`}
            onClick={() => update({ [pref]: '' })}
            className="chart-settings-dialog__icon-button"
          >
            <RotateCcw
              size={13}
              strokeWidth={1.7}
              aria-hidden="true"
            />
          </ControlButton>
        </Tooltip>
      )}
    </Row>
  );
}

export function NumberSetting({
  label,
  value,
  min,
  max,
  step = 1,
  hint,
  onChange,
}: {
  label: string;
  value: string;
  min: number;
  max: number;
  step?: number;
  hint?: string;
  onChange: (value: string) => void;
}) {
  const text = useTerminalText();

  const numeric = value.trim() === '' ? NaN : Number(value);
  const hasValue = Number.isFinite(numeric);
  const changeByStep = (direction: -1 | 1) => {
    if (!hasValue) {
      onChange(String(min));

      return;
    }
    // Align to the same step grid as the native number input.
    const units = (numeric - min) / step;
    const aligned =
      direction === 1 ? Math.floor(units + 1e-9) + 1 : Math.ceil(units - 1e-9) - 1;
    const next = Math.min(max, Math.max(min, min + aligned * step));
    onChange(String(Number(next.toFixed(10))));
  };

  return (
    <Row
      label={text(label)}
      hint={hint ? text(hint) : undefined}
    >
      <div className="chart-settings-dialog__stepper">
        <ControlInput
          type="number"
          aria-label={text(label)}
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="chart-settings-dialog__number"
        />
        <div className="chart-settings-dialog__stepper-actions">
          <ControlButton
            type="button"
            aria-label={`${text('Increase')} ${text(label)}`}
            disabled={hasValue && numeric >= max}
            onClick={() => changeByStep(1)}
            className="chart-settings-dialog__stepper-button"
          >
            <ChevronUp
              size={10}
              strokeWidth={1.7}
              aria-hidden="true"
            />
          </ControlButton>
          <ControlButton
            type="button"
            aria-label={`${text('Decrease')} ${text(label)}`}
            disabled={hasValue && numeric <= min}
            onClick={() => changeByStep(-1)}
            className="chart-settings-dialog__stepper-button"
          >
            <ChevronDown
              size={10}
              strokeWidth={1.7}
              aria-hidden="true"
            />
          </ControlButton>
        </div>
      </div>
    </Row>
  );
}
