import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  ControlButton,
  ControlInput,
  ControlTextArea,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import {
  LINE_STYLES,
  type ColorValue,
  type LevelsOption,
  type LineValue,
  type ToggleLineValue,
  type ToolLevel,
  type ToolOption,
  type ToolOptionSection,
} from '../../../lib/chart-plugins/drawing-tools/extra-tools/options.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { cn } from '../../../lib/utils.ts';
import type { DrawingLineStyle } from '../constants.ts';
import {
  DrawingColor as Color,
  drawingInput,
  DrawingNumberField as NumberField,
  DrawingSettingsRow as Row,
  DrawingSettingsSection as Section,
  DrawingToggle as Toggle,
} from '../drawing-settings-controls/DrawingSettingsControls.tsx';
import {
  DRAWING_CONTROL,
  DRAWING_ICON_CONTROL,
} from '../drawing-settings-controls/styles.ts';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';
import { partLabel } from './labels.ts';

type Values = Readonly<Record<string, unknown>>;
type SetValue = (key: string, value: unknown) => void;

const LINE_STYLE_OPTIONS = LINE_STYLES.map((value) => ({ value, label: value }));

/** Checkbox named only for assistive tech (the row already shows the label). */
function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <ControlInput
      type="checkbox"
      aria-label={label}
      title={label}
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="tool-settings__check"
    />
  );
}

function LineStyleSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: DrawingLineStyle;
  onChange: (style: DrawingLineStyle) => void;
}) {
  return (
    <ReplayDropdown
      label={label}
      value={value}
      options={LINE_STYLE_OPTIONS}
      onChange={(style) => onChange(style as DrawingLineStyle)}
      restoreFocus
      className="tool-settings__select"
    />
  );
}

/** Width + pattern (and optionally colour) for one stroke. */
function LineControls({
  label,
  value,
  color = true,
  onChange,
}: {
  label: string;
  value: LineValue;
  color?: boolean;
  onChange: (value: LineValue) => void;
}) {
  const text = useTerminalText();

  return (
    <>
      {color && (
        <Color
          label={partLabel(text(label), text('Color'))}
          value={value.color}
          onChange={(next) => onChange({ ...value, color: next })}
        />
      )}
      <NumberField
        label={partLabel(text(label), text('Width'))}
        value={value.width}
        min={0.1}
        max={10}
        step={0.5}
        onChange={(width) => onChange({ ...value, width })}
        className="w-14"
      />
      <LineStyleSelect
        label={partLabel(text(label), text('Line style'))}
        value={value.style}
        onChange={(style) => onChange({ ...value, style })}
      />
    </>
  );
}

function LevelList({
  option,
  value,
  onChange,
}: {
  option: LevelsOption;
  value: ToolLevel[];
  onChange: (levels: ToolLevel[]) => void;
}) {
  const text = useTerminalText();
  const max = option.maxItems ?? 24;
  const edit = (index: number, patch: Partial<ToolLevel>) =>
    onChange(value.map((level, at) => (at === index ? { ...level, ...patch } : level)));

  return (
    <div
      className="tool-settings__levels"
      role="group"
      aria-label={text(option.label)}
    >
      {value.map((level, index) => {
        const name = `${text(option.label)} ${index + 1}`;

        return (
          <div
            key={index}
            className="tool-settings__level"
          >
            <Check
              label={partLabel(name, text('Visible'))}
              checked={level.enabled}
              onChange={(enabled) => edit(index, { enabled })}
            />
            <NumberField
              label={partLabel(name, text('Value'))}
              value={level.value}
              min={option.min}
              max={option.max}
              step={option.step ?? 'any'}
              onChange={(next) => edit(index, { value: next })}
              className="w-20"
            />
            <Color
              label={partLabel(name, text('Color'))}
              value={level.color}
              onChange={(color) => edit(index, { color })}
            />
            <ControlButton
              type="button"
              aria-label={`${text('Remove')} ${name}`}
              title={text('Remove')}
              className={DRAWING_ICON_CONTROL}
              onClick={() => onChange(value.filter((_, at) => at !== index))}
            >
              <Trash2 aria-hidden="true" />
            </ControlButton>
          </div>
        );
      })}
      {!value.length && (
        <p className="tool-settings__empty">{text('No levels. Add a level.')}</p>
      )}
      <div className="tool-settings__level-actions">
        <ControlButton
          type="button"
          className={DRAWING_CONTROL}
          disabled={value.length >= max}
          onClick={() => {
            const last = value.at(-1);
            onChange([
              ...value,
              {
                value: Number(((last?.value ?? 0) + 1).toFixed(6)),
                color: last?.color ?? option.default[0]?.color ?? '#787b86',
                enabled: true,
              },
            ]);
          }}
        >
          <Plus aria-hidden="true" />
          {text('Add level')}
        </ControlButton>
        <ControlButton
          type="button"
          className={DRAWING_CONTROL}
          onClick={() => onChange(option.default.map((level) => ({ ...level })))}
        >
          <RotateCcw aria-hidden="true" />
          {text('Reset levels')}
        </ControlButton>
      </div>
    </div>
  );
}

/** One declarative option rendered with the shared compact drawing controls. */
export function ToolOptionControl({
  option,
  value,
  setValue,
}: {
  option: ToolOption;
  value: unknown;
  setValue: SetValue;
}) {
  const text = useTerminalText();
  const set = (next: unknown) => setValue(option.key, next);
  switch (option.kind) {
    case 'toggle':
      return (
        <div className="drawing-settings__row">
          <div className="drawing-settings__row-copy">
            <Toggle
              label={option.label}
              checked={value as boolean}
              onChange={set}
            />
            {option.hint && <p>{text(option.hint)}</p>}
          </div>
        </div>
      );
    case 'number':
      return (
        <Row
          label={option.label}
          hint={option.hint}
        >
          <NumberField
            label={option.label}
            value={value as number}
            min={option.min}
            max={option.max}
            step={option.step ?? (option.integer ? 1 : 'any')}
            onChange={(next) => set(option.integer ? Math.round(next) : next)}
          />
        </Row>
      );
    case 'select':
      return (
        <Row
          label={option.label}
          hint={option.hint}
        >
          <ReplayDropdown
            label={option.label}
            value={value as string}
            options={option.options}
            onChange={set}
            restoreFocus
            className="tool-settings__select tool-settings__select--wide"
          />
        </Row>
      );
    case 'color': {
      const color = value as ColorValue;

      return (
        <Row
          label={option.label}
          hint={option.hint}
        >
          <Color
            label={partLabel(text(option.label), text('Color'))}
            value={color.color}
            onChange={(next) => set({ ...color, color: next })}
          />
          {option.opacity !== false && (
            <NumberField
              label={partLabel(text(option.label), text('Opacity (%)'))}
              value={Math.round(color.opacity * 100)}
              min={0}
              max={100}
              step={1}
              onChange={(next) => set({ ...color, opacity: next / 100 })}
              className="w-14"
            />
          )}
        </Row>
      );
    }
    case 'line':
      return (
        <Row
          label={option.label}
          hint={option.hint}
        >
          <LineControls
            label={option.label}
            value={value as LineValue}
            color={option.color !== false}
            onChange={set}
          />
        </Row>
      );
    case 'toggle-line': {
      const line = value as ToggleLineValue;

      return (
        <Row
          label={option.label}
          hint={option.hint}
        >
          <Check
            label={partLabel(text(option.label), text('Visible'))}
            checked={line.enabled}
            onChange={(enabled) => set({ ...line, enabled })}
          />
          {option.lineStyle ? (
            <LineControls
              label={option.label}
              value={line}
              onChange={(next) => set({ ...line, ...next })}
            />
          ) : (
            <Color
              label={partLabel(text(option.label), text('Color'))}
              value={line.color}
              onChange={(color) => set({ ...line, color })}
            />
          )}
        </Row>
      );
    }
    case 'levels':
      return (
        <LevelList
          option={option}
          value={value as ToolLevel[]}
          onChange={set}
        />
      );
    case 'text':
      return option.multiline ? (
        <ControlTextArea
          aria-label={text(option.label)}
          rows={3}
          placeholder={option.placeholder ? text(option.placeholder) : undefined}
          value={value as string}
          onChange={(e) => set(e.target.value)}
          className={cn(drawingInput, 'tool-settings__textarea')}
        />
      ) : (
        <Row
          label={option.label}
          hint={option.hint}
        >
          <ControlInput
            aria-label={text(option.label)}
            placeholder={option.placeholder ? text(option.placeholder) : undefined}
            maxLength={option.maxLength ?? 500}
            value={value as string}
            onChange={(e) => set(e.target.value)}
            className={cn(drawingInput, 'w-44')}
          />
        </Row>
      );
  }
}

/** Schema sections for one dialog tab, with headings, in declaration order. */
export function ToolOptionSections({
  sections,
  values,
  setValue,
}: {
  sections: readonly ToolOptionSection[];
  values: Values;
  setValue: SetValue;
}) {
  return (
    <>
      {sections.map((section) => {
        const visible = section.options.filter(
          (option) => !option.visibleWhen || option.visibleWhen(values),
        );

        return visible.length ? (
          <Section
            key={section.title}
            title={section.title}
          >
            {visible.map((option) => (
              <ToolOptionControl
                key={option.key}
                option={option}
                value={values[option.key]}
                setValue={setValue}
              />
            ))}
          </Section>
        ) : null;
      })}
    </>
  );
}
