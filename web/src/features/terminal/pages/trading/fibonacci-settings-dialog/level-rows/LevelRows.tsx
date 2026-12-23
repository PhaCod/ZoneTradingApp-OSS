import { ChevronDown, Copy, Settings2, X } from 'lucide-react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import {
  fibLevelColor,
  MAX_FIB_LEVELS,
} from '../../../../lib/chart-plugins/drawing-tools/fibonacci.ts';
import type {
  FibLevel,
  FibSettings,
} from '../../../../lib/chart-plugins/drawing-tools/fibonacci.ts';
import { cn } from '../../../../lib/utils.ts';
import {
  DRAWING_CONTROL as CHART_CONTROL,
  DRAWING_ICON_CONTROL as CHART_ICON_CONTROL,
} from '../../drawing-settings-controls/styles.ts';
import type { DrawingLine } from '../../constants.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { TerminalText } from '../../../../i18n/TerminalText.tsx';
import { NumberField } from '../number-field/NumberField.tsx';
import { Color } from '../color/Color.tsx';
import { Toggle } from '../toggle/Toggle.tsx';
import { Row } from '../row/Row.tsx';
import { Section } from '../section/Section.tsx';
import { Select } from '../select/Select.tsx';
import { inputClass, lineStyles, fillStyles } from '../styles.ts';

export function LevelRows({
  level,
  label,
  drawing,
  settings,
  calculated,
  expanded,
  onExpand,
  patch,
  remove,
  duplicate,
}: {
  level: FibLevel;
  label: string;
  drawing: DrawingLine;
  settings: FibSettings;
  calculated: string;
  expanded: boolean;
  onExpand: () => void;
  patch: (p: Partial<FibLevel>) => void;
  remove: () => void;
  duplicate: () => void;
}) {
  const text = useTerminalText();
  const color = fibLevelColor(drawing, settings, level);
  const ordered = [...settings.levels]
    .filter((l) => l.enabled)
    .sort((a, b) => a.value - b.value);
  const next = ordered[ordered.findIndex((l) => l.id === level.id) + 1];
  const bandColor =
    level.fillColor ?? (next ? fibLevelColor(drawing, settings, next) : drawing.color);

  return (
    <>
      <tr className={cn('border-t border-border/50', !level.enabled && 'opacity-50')}>
        <td>
          <ControlInput
            type="checkbox"
            aria-label={`${text(label)} ${text('enabled')}`}
            checked={level.enabled}
            onChange={(e) => patch({ enabled: e.target.checked })}
            className="h-3.5 min-h-0 w-3.5 min-w-0 accent-primary"
          />
        </td>
        <td>
          <NumberField
            label={`${label} ratio`}
            value={level.value}
            onChange={(value) => patch({ value })}
            className="w-20"
          />
        </td>
        <td>
          <ControlInput
            aria-label={`${text(label)} ${text('text')}`}
            value={level.text ?? ''}
            onChange={(e) => patch({ text: e.target.value })}
            placeholder={text('Label…')}
            className={cn(inputClass, 'w-28')}
          />
        </td>
        <td>
          <Color
            label={`${label} color`}
            value={color}
            onChange={(color) => patch({ color, colorMode: 'custom' })}
          />
        </td>
        <td>
          <NumberField
            label={`${label} width`}
            value={level.width ?? drawing.width ?? 1}
            min={0.1}
            max={10}
            step={0.1}
            onChange={(width) => patch({ width })}
            className="w-16"
          />
        </td>
        <td>
          <Select
            label={`${label} line style`}
            value={level.lineStyle ?? drawing.lineStyle ?? 'solid'}
            options={lineStyles}
            onChange={(lineStyle) =>
              patch({ lineStyle: lineStyle as FibLevel['lineStyle'] })
            }
          />
        </td>
        <td className="tabular-nums text-muted-foreground">{calculated}</td>
        <td>
          <div className="flex gap-0.5">
            <ControlButton
              type="button"
              aria-label={`${text(label)} ${text('settings')}`}
              aria-expanded={expanded}
              className={CHART_ICON_CONTROL}
              onClick={onExpand}
            >
              <Settings2 className="h-3.5 w-3.5" />
              <ChevronDown className="h-2 w-2" />
            </ControlButton>
            <ControlButton
              type="button"
              aria-label={`${text('Duplicate')} ${text(label.toLowerCase())}`}
              disabled={settings.levels.length >= MAX_FIB_LEVELS}
              className={CHART_ICON_CONTROL}
              onClick={duplicate}
            >
              <Copy className="h-3.5 w-3.5" />
            </ControlButton>
            <ControlButton
              type="button"
              aria-label={`${text('Delete')} ${text(label.toLowerCase())}`}
              className={CHART_ICON_CONTROL}
              onClick={remove}
            >
              <X className="h-3.5 w-3.5" />
            </ControlButton>
          </div>
        </td>
      </tr>
      {expanded && (
        <tr className="bg-secondary/30">
          <td
            colSpan={8}
            className="p-3"
          >
            <div className="grid gap-x-6 sm:grid-cols-2">
              <Section title={`${label} · Line & label`}>
                <Row label="Inherit base color">
                  <Toggle
                    label={`${label} use base color`}
                    checked={
                      level.colorMode === 'inherit' ||
                      (level.colorMode === 'palette' && settings.singleColor)
                    }
                    onChange={(inherit) =>
                      patch({
                        colorMode: inherit ? 'inherit' : 'custom',
                        color: level.color ?? drawing.color,
                      })
                    }
                  />
                </Row>
                <Row label="Line visibility">
                  <Toggle
                    label={`${label} show line`}
                    checked={level.lineVisible !== false}
                    onChange={(lineVisible) => patch({ lineVisible })}
                  />
                </Row>
                <Row label="Line opacity (%)">
                  <NumberField
                    label={`${label} opacity`}
                    value={(level.opacity ?? drawing.opacity ?? 1) * 100}
                    min={0}
                    max={100}
                    onChange={(opacity) => patch({ opacity: opacity / 100 })}
                  />
                </Row>
                <Row label="Label visibility">
                  <Toggle
                    label={`${label} show label`}
                    checked={level.labelVisible !== false}
                    onChange={(labelVisible) => patch({ labelVisible })}
                  />
                </Row>
                <Row label="Label color / size">
                  <Color
                    label={`${label} text color`}
                    value={level.textColor ?? drawing.textColor ?? color}
                    onChange={(textColor) => patch({ textColor })}
                  />
                  <NumberField
                    label={`${label} font size`}
                    value={level.fontSize ?? settings.fontSize}
                    min={6}
                    max={48}
                    step={0.5}
                    onChange={(fontSize) => patch({ fontSize })}
                  />
                </Row>
              </Section>
              <Section title="Band to next enabled ratio">
                <Row label="Fill this band">
                  <Toggle
                    label={`${label} show band`}
                    checked={level.fillVisible !== false}
                    onChange={(fillVisible) => patch({ fillVisible })}
                  />
                </Row>
                <Row label="Band colors">
                  <Color
                    label={`${label} band color`}
                    value={bandColor}
                    onChange={(fillColor) => patch({ fillColor })}
                  />
                  <Color
                    label={`${label} gradient end color`}
                    value={level.fillColor2 ?? color}
                    onChange={(fillColor2) => patch({ fillColor2 })}
                  />
                </Row>
                <Row label="Band style">
                  <Select
                    label={`${label} band style`}
                    value={level.fillStyle ?? settings.fillStyle}
                    options={fillStyles}
                    onChange={(fillStyle) =>
                      patch({ fillStyle: fillStyle as FibLevel['fillStyle'] })
                    }
                  />
                </Row>
                <Row label="Band opacity (%)">
                  <NumberField
                    label={`${label} band opacity`}
                    value={(level.fillOpacity ?? settings.fillOpacity) * 100}
                    min={0}
                    max={100}
                    onChange={(fillOpacity) => patch({ fillOpacity: fillOpacity / 100 })}
                  />
                </Row>
              </Section>
            </div>
            <ControlButton
              type="button"
              className={CHART_CONTROL}
              onClick={() =>
                patch({
                  width: undefined,
                  lineStyle: undefined,
                  opacity: undefined,
                  lineVisible: undefined,
                  labelVisible: undefined,
                  textColor: undefined,
                  fontSize: undefined,
                  fillVisible: undefined,
                  fillColor: undefined,
                  fillColor2: undefined,
                  fillOpacity: undefined,
                  fillStyle: undefined,
                })
              }
            >
              <TerminalText label={'Reset overrides to master style'} />
            </ControlButton>
          </td>
        </tr>
      )}
    </>
  );
}
