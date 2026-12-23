import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import {
  drawingTimeframes,
  drawingVisibilityPatch,
  timeframesAtOrBelow,
} from '../../../lib/chart-plugins/drawing-tools/drawingVisibility.ts';
import {
  getFibSettings,
  type FibSettings,
} from '../../../lib/chart-plugins/drawing-tools/fibonacci.ts';
import {
  getPositionSettings,
  type PositionSettings,
} from '../../../lib/chart-plugins/drawing-tools/positionSettings.ts';
import {
  getRectangleSettings,
  type RectangleSettings,
} from '../../../lib/chart-plugins/drawing-tools/rectangleSettings.ts';
import type { DrawingLine } from '../constants.ts';
import { TIMEFRAMES } from '../constants.ts';
import { DrawingNumber } from '../drawing-number-input/DrawingNumberInput.tsx';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';
import { supportsQuickText } from './helpers.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { Tooltip } from '../../../../../shared/ui/tooltip/Tooltip.tsx';

type Props = { drawing: DrawingLine; onChange: (patch: Partial<DrawingLine>) => void };
const alignment = ['left', 'center', 'right'];
const vertical = ['above', 'middle', 'below'];
const options = (values: string[]) =>
  values.map((value) => ({
    value,
    label: value.replace('outside-', 'Outside ').replace(/^./, (c) => c.toUpperCase()),
  }));

function PlacementIcon({
  value,
  vertical: isVertical,
}: {
  value: string;
  vertical?: boolean;
}) {
  if (value === 'auto') {
    return (
      <svg
        viewBox="0 0 24 24"
        className="h-4 w-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        aria-hidden="true"
      >
        <path d="m3 17 6-8 6 7 6-9M6 4h6m0 17h6" />
      </svg>
    );
  }
  const at = isVertical
    ? value === 'above'
      ? 2
      : value === 'top'
        ? 6
        : value === 'below'
          ? 20
          : value === 'bottom'
            ? 16
            : 11
    : value === 'outside-left'
      ? 1
      : value === 'left'
        ? 4
        : value === 'outside-right'
          ? 17
          : value === 'right'
            ? 14
            : 9;

  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      {isVertical ? (
        <>
          <path
            d="M3 4h18M3 20h18"
            opacity=".35"
          />
          <path d={'M8 ' + at + 'h8m-8 3h8'} />
        </>
      ) : (
        <>
          <path
            d="M4 3v18M20 3v18"
            opacity=".35"
          />
          <path d={'M' + at + ' 8h6m-6 4h4m-4 4h6'} />
        </>
      )}
    </svg>
  );
}

function PlacementButtons({
  label,
  value,
  values,
  vertical: isVertical,
  onChange,
}: {
  label: string;
  value: string;
  values: string[];
  vertical?: boolean;
  onChange: (value: string) => void;
}) {
  const text = useTerminalText();

  return (
    <div
      role="group"
      aria-label={text(label)}
      className="inline-flex shrink-0 items-center gap-0.5"
    >
      {options(values).map((option) => (
        <ControlButton
          key={option.value}
          type="button"
          aria-label={text(option.label)}
          title={text(option.label)}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={
            'inline-flex h-6 min-h-0 w-6 min-w-0 items-center justify-center rounded-sm hover:bg-secondary ' +
            (option.value === value
              ? 'bg-primary/15 text-primary'
              : 'text-muted-foreground')
          }
        >
          <PlacementIcon
            value={option.value}
            vertical={isVertical}
          />
        </ControlButton>
      ))}
    </div>
  );
}

const Separator = () => (
  <div
    role="separator"
    aria-orientation="vertical"
    className="mx-0.5 h-4 shrink-0 border-l border-border"
  />
);

export function QuickDrawingTextControls({ drawing: d, onChange }: Props) {
  const text = useTerminalText();
  if (!supportsQuickText(d)) {
    return null;
  }
  const fib =
    d.type === 'fibonacci' || d.type === 'fibextension' ? getFibSettings(d) : undefined;
  const position = d.type === 'position' ? getPositionSettings(d) : undefined;
  const rectangle = d.type === 'rectangle' ? getRectangleSettings(d) : undefined;
  const note = d.type === 'note' || d.type === 'price-note';
  const wave = d.type === 'path' && !!(d.elliottPattern || d.pathPattern);
  const offsetLabel = d.pathPattern ? 'Pattern' : 'Elliott';
  const fibPatch = (patch: Partial<FibSettings>) =>
    onChange({ fibSettings: { ...fib!, ...patch } });
  const positionPatch = (patch: Partial<PositionSettings>) =>
    onChange({ positionSettings: { ...position!, ...patch } });
  const rectanglePatch = (patch: Partial<RectangleSettings>) =>
    onChange({ rectangleSettings: { ...rectangle!, ...patch } });
  const color =
    position?.textColor ??
    (note
      ? (d.noteSettings?.textColor ?? '#ffffff')
      : d.type === 'text'
        ? d.color
        : (d.textColor ?? d.color));
  const size =
    fib?.fontSize ?? position?.fontSize ?? d.fontSize ?? (d.type === 'text' ? 14 : 12);
  const horizontal =
    fib?.labelHorizontal ??
    position?.labelPosition ??
    (note ? d.noteSettings?.textAlign : d.textAlign) ??
    'center';
  const placement = rectangle
    ? rectangle.textPlacement === 'inside'
      ? rectangle.textVertical
      : rectangle.textPlacement
    : (fib?.labelVertical ?? d.textPosition ?? (wave ? 'auto' : 'above'));
  const horizontalOptions = [
    ...alignment,
    ...(fib ? ['outside-left', 'outside-right'] : position ? ['outside-right'] : []),
  ];

  return (
    <div
      role="group"
      aria-label={text('Quick text settings')}
      className="inline-flex max-w-full shrink-0 flex-wrap items-center gap-1 border-l border-border pl-1"
    >
      <Tooltip
        content={text('Text color')}
        inline
      >
        <label className="relative flex h-6 w-6 items-center justify-center text-xs font-semibold">
          <span
            className="border-b-2"
            style={{ borderColor: color }}
          >
            A
          </span>
          <ControlInput
            type="color"
            aria-label={text('Quick text color')}
            value={color.slice(0, 7)}
            onChange={(event) => {
              const textColor = event.target.value;
              if (position) {
                positionPatch({ textColor });
              } else if (note) {
                onChange({ noteSettings: { ...d.noteSettings, textColor } });
              } else {
                onChange(d.type === 'text' ? { color: textColor } : { textColor });
              }
            }}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>
      </Tooltip>
      <DrawingNumber
        plain
        label="Quick text size"
        value={size}
        min={fib || position || rectangle ? 6 : 1}
        max={position ? 32 : fib ? 48 : 96}
        step={0.5}
        className="h-6 w-11 px-1 text-[11px]"
        onChange={(fontSize) =>
          fib
            ? fibPatch({ fontSize })
            : position
              ? positionPatch({ fontSize })
              : onChange({ fontSize })
        }
      />
      <Separator />
      <PlacementButtons
        label="Quick text alignment"
        value={horizontal}
        values={horizontalOptions}
        onChange={(value) => {
          if (fib) {
            fibPatch({ labelHorizontal: value as FibSettings['labelHorizontal'] });
          } else if (position) {
            positionPatch({ labelPosition: value as PositionSettings['labelPosition'] });
          } else if (note) {
            onChange({
              noteSettings: {
                ...d.noteSettings,
                textAlign: value as DrawingLine['textAlign'],
              },
            });
          } else {
            onChange({ textAlign: value as DrawingLine['textAlign'] });
          }
        }}
      />
      {!position && !note && d.type !== 'text' && (
        <>
          <Separator />
          <PlacementButtons
            label="Quick text position"
            value={placement}
            vertical
            values={
              rectangle
                ? ['above', 'top', 'middle', 'bottom', 'below']
                : wave
                  ? ['auto', ...vertical]
                  : vertical
            }
            onChange={(value) => {
              if (rectangle) {
                rectanglePatch(
                  value === 'above' || value === 'below'
                    ? { textPlacement: value }
                    : {
                        textPlacement: 'inside',
                        textVertical: value as RectangleSettings['textVertical'],
                      },
                );
              } else if (fib) {
                fibPatch({ labelVertical: value as FibSettings['labelVertical'] });
              } else {
                onChange({
                  textPosition:
                    value === 'auto' ? undefined : (value as DrawingLine['textPosition']),
                });
              }
            }}
          />
        </>
      )}
      {wave && (
        <>
          <Separator />
          <div
            role="group"
            aria-label={`${text(offsetLabel)} ${text('text offsets')}`}
            className="inline-flex items-center gap-1"
          >
            <Tooltip
              content={text('Text horizontal offset (px)')}
              inline
            >
              <label className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                X
                <DrawingNumber
                  plain
                  label={`${offsetLabel} text horizontal offset`}
                  value={d.textOffsetX ?? 0}
                  min={-500}
                  max={500}
                  onChange={(textOffsetX) => onChange({ textOffsetX })}
                  className="h-6 w-10 px-1 text-[11px]"
                />
              </label>
            </Tooltip>
            <Tooltip
              content={text('Text vertical offset (px)')}
              inline
            >
              <label className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                Y
                <DrawingNumber
                  plain
                  label={`${offsetLabel} text vertical offset`}
                  value={d.textOffsetY ?? 0}
                  min={-500}
                  max={500}
                  onChange={(textOffsetY) => onChange({ textOffsetY })}
                  className="h-6 w-10 px-1 text-[11px]"
                />
              </label>
            </Tooltip>
          </div>
        </>
      )}
    </div>
  );
}

export function QuickDrawingVisibility({ drawing, onChange }: Props) {
  const text = useTerminalText();
  const selected = drawingTimeframes(drawing);
  const ceiling = selected?.length
    ? TIMEFRAMES.find((tf) => {
        const range = timeframesAtOrBelow(tf);

        return (
          range.length === selected.length &&
          range.every((value) => selected.includes(value))
        );
      })
    : undefined;
  const value = selected === undefined ? 'all' : (ceiling ?? 'custom');

  return (
    <ReplayDropdown
      label={text('Quick timeframe visibility')}
      value={value}
      showChevron={false}
      className="h-6 gap-1 px-1"
      options={[
        { value: 'all', label: 'All timeframes', caption: 'All TF' },
        ...(value === 'custom'
          ? [
              {
                value: 'custom',
                label: selected?.length ? 'Custom timeframes' : 'No timeframes',
                caption: selected?.length ? 'Custom TF' : 'No TF',
              },
            ]
          : []),
        ...TIMEFRAMES.map((tf) => ({
          value: tf,
          label: tf + ' ' + text('and below'),
          caption: '≤ ' + tf,
        })),
      ]}
      onChange={(tf) => {
        if (tf !== 'custom') {
          onChange(
            drawingVisibilityPatch(
              drawing,
              tf === 'all' ? undefined : timeframesAtOrBelow(tf),
            ),
          );
        }
      }}
    />
  );
}
