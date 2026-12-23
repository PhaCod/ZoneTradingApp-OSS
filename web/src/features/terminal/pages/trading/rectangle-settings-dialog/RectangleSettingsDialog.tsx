import '../drawing-settings-controls/drawing-settings-controls.css';
import { RotateCcw, Save, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import {
  ControlButton,
  ControlInput,
  ControlTextArea,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import { useDragOffset } from '../../../hooks/useDragOffset.ts';
import {
  drawingProjection,
  drawingProjectionPatch,
} from '../../../lib/chart-plugins/drawing-tools/drawingProjection.ts';
import {
  getRectangleSettings,
  RECTANGLE_PRESETS,
  rectanglePreset,
  type RectangleSettings,
} from '../../../lib/chart-plugins/drawing-tools/rectangleSettings.ts';
import { cn } from '../../../lib/utils.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import {
  DRAWING_CONTROL as CHART_CONTROL,
  DRAWING_ICON_CONTROL as CHART_ICON_CONTROL,
} from '../drawing-settings-controls/styles.ts';
import type { DrawingLine } from '../constants.ts';
import {
  DrawingColor as Color,
  drawingInput as input,
  DrawingNumberField as NumberField,
  DrawingSettingsRow as Row,
  DrawingSettingsSection as Section,
  DrawingSelect as Select,
  DrawingToggle as Toggle,
  DrawingSettingsTabHeading,
  DrawingSettingsTabList,
} from '../drawing-settings-controls/DrawingSettingsControls.tsx';
import { DrawingVisibilitySettings } from '../drawing-visibility-settings/DrawingVisibilitySettings.tsx';
import {
  deleteTemplate,
  drawingTemplatePatch,
  getTemplates,
  saveTemplate,
  setTypeDefault,
} from '../drawingStyles.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

const tabs = ['Style', 'Text', 'Coordinates', 'Visibility', 'Presets'] as const;
const patterns = ['solid', 'dashed', 'dotted', 'dash-dot'];
export function RectangleSettingsDialog({
  drawing,
  initialTab = 'Style',
  currentTf,
  onUpdate,
  onRemove,
  onClose,
}: {
  drawing: DrawingLine;
  initialTab?: 'Style' | 'Text' | 'Coordinates';
  currentTf: string;
  onUpdate: (d: DrawingLine) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]>(initialTab);
  const text = useTerminalText();
  const [name, setName] = useState('');
  const [templates, setTemplates] = useState(() => getTemplates(drawing.type));
  const [message, setMessage] = useState('');
  const drag = useDragOffset();
  const s = getRectangleSettings(drawing);
  const projection = drawingProjection(drawing);
  const patch = (p: Partial<DrawingLine>) => onUpdate({ ...drawing, ...p });
  const config = (p: Partial<RectangleSettings>) =>
    patch({ rectangleSettings: { ...s, ...p } });
  const dateText = (time?: number) => {
    if (time == null) {
      return '';
    }
    const d = new Date(time * 1000);

    return Number.isFinite(d.getTime())
      ? new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
      : '';
  };

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[145] flex items-center justify-center bg-black/40 p-3">
          <Dialog.Content
            style={drag.style}
            className="drawing-settings-dialog drawing-settings-dialog--rectangle"
          >
            <div
              onPointerDown={drag.onPointerDown}
              className="drawing-settings__header"
            >
              <div>
                <Dialog.Title className="drawing-settings__title">
                  {text('Rectangle settings')}
                </Dialog.Title>
                <Dialog.Description className="drawing-settings__subtitle">
                  {text('Shape, text and live projection')}
                </Dialog.Description>
              </div>
              <Dialog.Close
                aria-label={text('Close rectangle settings')}
                className={CHART_ICON_CONTROL}
              >
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>
            <DrawingSettingsTabList
              label="Rectangle settings sections"
              tabs={tabs}
              value={tab}
              onChange={(item) => {
                setTab(item);
                setMessage('');
              }}
            />
            <div
              role="tabpanel"
              className="drawing-settings__body"
            >
              <DrawingSettingsTabHeading tab={tab} />
              {tab === 'Style' && (
                <>
                  <Section title="Border">
                    <Row label="Visibility / color">
                      <Toggle
                        label="Show rectangle border"
                        checked={s.showBorder}
                        onChange={(showBorder) => config({ showBorder })}
                      />
                      <Color
                        label="Rectangle border color"
                        value={drawing.color}
                        onChange={(color) => patch({ color })}
                      />
                    </Row>
                    <Row label="Width / pattern">
                      <NumberField
                        label="Rectangle border width"
                        value={drawing.width ?? 1.5}
                        min={0.1}
                        max={10}
                        step={0.1}
                        onChange={(width) => patch({ width })}
                      />
                      <Select
                        label="Rectangle border pattern"
                        value={drawing.lineStyle ?? 'solid'}
                        options={patterns}
                        onChange={(lineStyle) =>
                          patch({
                            lineStyle: lineStyle as DrawingLine['lineStyle'],
                          })
                        }
                      />
                    </Row>
                    <Row label="Opacity (%) / corner radius (px)">
                      <NumberField
                        label="Rectangle border opacity"
                        value={(drawing.opacity ?? 1) * 100}
                        min={0}
                        max={100}
                        onChange={(opacity) => patch({ opacity: opacity / 100 })}
                      />
                      <NumberField
                        label="Rectangle corner radius"
                        value={s.cornerRadius}
                        min={0}
                        max={100}
                        onChange={(cornerRadius) => config({ cornerRadius })}
                      />
                    </Row>
                  </Section>
                  <Section title="Background">
                    <Row label="Visibility / color">
                      <Toggle
                        label="Show rectangle fill"
                        checked={s.showFill}
                        onChange={(showFill) => config({ showFill })}
                      />
                      <Color
                        label="Rectangle fill color"
                        value={drawing.fillColor ?? drawing.color}
                        onChange={(fillColor) => patch({ fillColor })}
                      />
                    </Row>
                    <Row label="Fill type">
                      <Select
                        label="Rectangle fill type"
                        value={s.fillStyle}
                        options={['solid', 'gradient']}
                        onChange={(fillStyle) =>
                          config({
                            fillStyle: fillStyle as RectangleSettings['fillStyle'],
                          })
                        }
                      />
                      {s.fillStyle === 'gradient' && (
                        <Color
                          label="Rectangle gradient end color"
                          value={s.fillColor2}
                          onChange={(fillColor2) => config({ fillColor2 })}
                        />
                      )}
                    </Row>
                    <Row label="Fill opacity (%)">
                      <NumberField
                        label="Rectangle fill opacity"
                        value={(drawing.fillOpacity ?? 0.14) * 100}
                        min={0}
                        max={100}
                        onChange={(fillOpacity) =>
                          patch({ fillOpacity: fillOpacity / 100 })
                        }
                      />
                    </Row>
                  </Section>
                  <Section title="Midpoint line">
                    <Row label="Visibility / color">
                      <Toggle
                        label="Show rectangle midpoint"
                        checked={s.showCenterLine}
                        onChange={(showCenterLine) => config({ showCenterLine })}
                      />
                      <Color
                        label="Rectangle midpoint color"
                        value={s.centerLineColor}
                        onChange={(centerLineColor) => config({ centerLineColor })}
                      />
                    </Row>
                    {s.showCenterLine && (
                      <Row label="Width / pattern">
                        <NumberField
                          label="Rectangle midpoint width"
                          value={s.centerLineWidth}
                          min={0.1}
                          max={10}
                          onChange={(centerLineWidth) => config({ centerLineWidth })}
                        />
                        <Select
                          label="Rectangle midpoint pattern"
                          value={s.centerLineStyle}
                          options={patterns}
                          onChange={(centerLineStyle) =>
                            config({
                              centerLineStyle:
                                centerLineStyle as RectangleSettings['centerLineStyle'],
                            })
                          }
                        />
                      </Row>
                    )}
                  </Section>
                  <Section title="Extension">
                    <Row label="Follow the current candle">
                      <Toggle
                        label="Extend from current bar"
                        checked={projection.enabled}
                        onChange={(enabled) =>
                          patch(drawingProjectionPatch(drawing, enabled))
                        }
                      />
                    </Row>
                    {projection.enabled && (
                      <Row label="Bars beyond current candle">
                        <NumberField
                          label="Rectangle projection bars"
                          value={projection.bars}
                          min={0}
                          max={5000}
                          step={1}
                          onChange={(bars) =>
                            patch(drawingProjectionPatch(drawing, true, bars))
                          }
                        />
                      </Row>
                    )}
                    <Row label="Extend to chart edges">
                      <Toggle
                        label="Extend rectangle left"
                        checked={drawing.extendLeft ?? false}
                        onChange={(extendLeft) => patch({ extendLeft })}
                      />
                      <Toggle
                        label="Extend rectangle right"
                        checked={drawing.extendRight ?? false}
                        onChange={(extendRight) =>
                          patch({
                            extendRight,
                            ...(extendRight ? { extendFromCurrent: false } : {}),
                          })
                        }
                      />
                    </Row>
                  </Section>
                </>
              )}
              {tab === 'Text' && (
                <>
                  <Section title="Text">
                    <ControlTextArea
                      aria-label={text('Rectangle text')}
                      rows={4}
                      placeholder={text('Add a note to this zone…')}
                      value={drawing.text ?? ''}
                      onChange={(e) => patch({ text: e.target.value })}
                      className={cn(input, 'mt-2 h-auto w-full resize-y py-2 leading-5')}
                    />
                    <Row label="Color / font size">
                      <Color
                        label="Rectangle text color"
                        value={drawing.textColor ?? drawing.color}
                        onChange={(textColor) => patch({ textColor })}
                      />
                      <NumberField
                        label="Rectangle font size"
                        value={drawing.fontSize ?? 12}
                        min={6}
                        max={96}
                        step={0.5}
                        onChange={(fontSize) => patch({ fontSize })}
                      />
                    </Row>
                    <Row label="Font family">
                      <Select
                        label="Rectangle font family"
                        value={drawing.fontFamily ?? 'Arial'}
                        options={['Arial', 'monospace', 'serif']}
                        onChange={(fontFamily) =>
                          patch({
                            fontFamily: fontFamily as DrawingLine['fontFamily'],
                          })
                        }
                      />
                    </Row>
                    <Row label="Emphasis">
                      <Toggle
                        label="Bold rectangle text"
                        checked={drawing.bold ?? false}
                        onChange={(bold) => patch({ bold })}
                      />
                      <Toggle
                        label="Italic rectangle text"
                        checked={drawing.italic ?? false}
                        onChange={(italic) => patch({ italic })}
                      />
                      <Toggle
                        label="Underline rectangle text"
                        checked={drawing.underline ?? false}
                        onChange={(underline) => patch({ underline })}
                      />
                    </Row>
                  </Section>
                  <Section title="Placement">
                    <Row label="Horizontal / vertical alignment">
                      <Select
                        label="Rectangle horizontal alignment"
                        value={drawing.textAlign ?? 'center'}
                        options={['left', 'center', 'right']}
                        onChange={(textAlign) =>
                          patch({
                            textAlign: textAlign as DrawingLine['textAlign'],
                          })
                        }
                      />
                      <Select
                        label="Rectangle vertical alignment"
                        value={s.textVertical}
                        options={['top', 'middle', 'bottom']}
                        onChange={(textVertical) =>
                          config({
                            textVertical:
                              textVertical as RectangleSettings['textVertical'],
                          })
                        }
                      />
                    </Row>
                    <Row label="Text position">
                      <Select
                        label="Rectangle text position"
                        value={s.textPlacement}
                        options={['inside', 'above', 'below']}
                        onChange={(textPlacement) =>
                          config({
                            textPlacement:
                              textPlacement as RectangleSettings['textPlacement'],
                          })
                        }
                      />
                    </Row>
                    <Row label="Padding (px)">
                      <NumberField
                        label="Rectangle text padding"
                        value={s.textPadding}
                        min={0}
                        max={100}
                        onChange={(textPadding) => config({ textPadding })}
                      />
                    </Row>
                    <Row label="Offsets X / Y (px)">
                      <NumberField
                        label="Rectangle text horizontal offset"
                        value={drawing.textOffsetX ?? 0}
                        min={-5000}
                        max={5000}
                        onChange={(textOffsetX) => patch({ textOffsetX })}
                      />
                      <NumberField
                        label="Rectangle text vertical offset"
                        value={drawing.textOffsetY ?? 0}
                        min={-5000}
                        max={5000}
                        onChange={(textOffsetY) => patch({ textOffsetY })}
                      />
                    </Row>
                    <Row label="Text flow">
                      <Toggle
                        label="Wrap rectangle text"
                        checked={s.wrapText}
                        onChange={(wrapText) => config({ wrapText })}
                      />
                      <Toggle
                        label="Fit text inside rectangle"
                        checked={s.autoFitText}
                        onChange={(autoFitText) => config({ autoFitText })}
                      />
                    </Row>
                    <Row label="Clip text to shape">
                      <Toggle
                        label="Clip rectangle text"
                        checked={s.clipText}
                        onChange={(clipText) => config({ clipText })}
                      />
                    </Row>
                  </Section>
                  <Section title="Text background">
                    <Row label="Visibility / color">
                      <Toggle
                        label="Rectangle text background"
                        checked={drawing.textBg ?? false}
                        onChange={(textBg) => patch({ textBg })}
                      />
                      <Color
                        label="Rectangle text background color"
                        value={drawing.textBgColor ?? '#131722'}
                        onChange={(textBgColor) => patch({ textBgColor })}
                      />
                    </Row>
                    <Row label="Background opacity (%)">
                      <NumberField
                        label="Rectangle text background opacity"
                        value={s.textBackgroundOpacity * 100}
                        min={0}
                        max={100}
                        onChange={(value) =>
                          config({ textBackgroundOpacity: value / 100 })
                        }
                      />
                    </Row>
                    <Row label="Border / color">
                      <Toggle
                        label="Rectangle text border"
                        checked={drawing.textBorder ?? false}
                        onChange={(textBorder) => patch({ textBorder })}
                      />
                      <Color
                        label="Rectangle text border color"
                        value={drawing.textBorderColor ?? drawing.color}
                        onChange={(textBorderColor) => patch({ textBorderColor })}
                      />
                    </Row>
                  </Section>
                </>
              )}
              {tab === 'Coordinates' && (
                <Section title="Anchor points">
                  {(
                    [
                      ['Start', 'price', 'time'],
                      ['End', 'price2', 'time2'],
                    ] as const
                  ).map(([label, priceKey, timeKey]) => (
                    <div key={label}>
                      <Row label={`${label} price`}>
                        <NumberField
                          label={`Rectangle ${label.toLowerCase()} price`}
                          value={drawing[priceKey] ?? drawing.price}
                          onChange={(value) => patch({ [priceKey]: value })}
                          className="w-40"
                        />
                      </Row>
                      <Row label={`${label} time (local)`}>
                        <ControlInput
                          type="datetime-local"
                          step={1}
                          aria-label={text(`Rectangle ${label.toLowerCase()} time`)}
                          value={dateText(drawing[timeKey])}
                          onChange={(e) => {
                            const t = new Date(e.target.value).getTime() / 1000;
                            if (Number.isFinite(t)) {
                              patch({ [timeKey]: t });
                            }
                          }}
                          className={cn(input, 'w-48 max-w-full')}
                        />
                      </Row>
                      <Row label="Unix time (seconds)">
                        <NumberField
                          label={`Rectangle ${label.toLowerCase()} Unix time`}
                          value={drawing[timeKey] ?? 0}
                          onChange={(value) => patch({ [timeKey]: value })}
                          className="w-40"
                        />
                      </Row>
                    </div>
                  ))}
                  <p className="mt-3 text-[11px] text-muted-foreground">
                    <TerminalText
                      label={
                        'Current-bar extension moves the zone’s end handles. Drag the endpoint to adjust its extent.'
                      }
                    />
                  </p>
                </Section>
              )}
              {tab === 'Visibility' && (
                <>
                  <DrawingVisibilitySettings
                    drawing={drawing}
                    currentTf={currentTf}
                    onChange={patch}
                  />
                  <Section title="Editing">
                    <Row label="Prevent accidental edits">
                      <Toggle
                        label="Lock rectangle"
                        checked={drawing.locked ?? false}
                        onChange={(locked) => patch({ locked })}
                      />
                    </Row>
                  </Section>
                </>
              )}
              {tab === 'Presets' && (
                <>
                  <Section title="Built-in styles">
                    <div className="grid grid-cols-2 gap-2 py-2 sm:grid-cols-3">
                      {RECTANGLE_PRESETS.map((p) => (
                        <ControlButton
                          key={p.id}
                          type="button"
                          aria-label={`${text('Apply')} ${text(p.label)} ${text('rectangle preset')}`}
                          onClick={() => patch(rectanglePreset(p.id, drawing))}
                          className="rounded border border-border p-3 text-left text-[11px] hover:border-primary/50 flex h-auto min-h-0 w-full min-w-0 flex-col items-stretch justify-start gap-0 whitespace-normal"
                        >
                          <span
                            className="mb-2 block h-9 rounded border"
                            style={{
                              borderColor: p.color,
                              backgroundColor:
                                p.fill +
                                Math.round(p.opacity * 255)
                                  .toString(16)
                                  .padStart(2, '0'),
                            }}
                          />
                          {text(p.label)}
                        </ControlButton>
                      ))}
                    </div>
                  </Section>
                  <Section title="Your rectangle styles">
                    <div className="flex gap-2 py-2">
                      <ControlInput
                        aria-label={text('Rectangle style name')}
                        value={name}
                        placeholder={text('Name this style…')}
                        onChange={(e) => setName(e.target.value)}
                        className={cn(input, 'flex-1')}
                      />
                      <ControlButton
                        type="button"
                        className={CHART_CONTROL}
                        disabled={!name.trim()}
                        onClick={() => {
                          saveTemplate(name.trim(), drawing);
                          setTemplates(getTemplates(drawing.type));
                          setMessage(`${text('Saved')} ${name.trim()}.`);
                          setName('');
                        }}
                      >
                        <Save className="h-3.5 w-3.5" />
                        {text('Save')}
                      </ControlButton>
                    </div>
                    {templates
                      .filter((t) => t.style.rectangleSettings)
                      .map((t) => (
                        <div
                          key={t.name}
                          className="flex items-center justify-between border-b border-border/40 py-2 text-[11px]"
                        >
                          <span>{t.name}</span>
                          <div className="flex gap-1">
                            <ControlButton
                              type="button"
                              className={CHART_CONTROL}
                              onClick={() =>
                                patch(drawingTemplatePatch(drawing, t.style))
                              }
                            >
                              {text('Apply')}
                            </ControlButton>
                            <ControlButton
                              type="button"
                              aria-label={`${text('Delete')} ${t.name} ${text('rectangle style')}`}
                              className={CHART_ICON_CONTROL}
                              onClick={() => {
                                deleteTemplate(t.name, t.type);
                                setTemplates(getTemplates(drawing.type));
                              }}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </ControlButton>
                          </div>
                        </div>
                      ))}
                    <p className="mt-3 text-[11px] text-muted-foreground">
                      <TerminalText
                        label={
                          'Templates include text, appearance and timeframe visibility. Each rectangle keeps its own anchor points.'
                        }
                      />
                    </p>
                  </Section>
                </>
              )}
              {message && (
                <p
                  role="status"
                  className="mt-3 text-[11px] text-primary"
                >
                  {text(message)}
                </p>
              )}
            </div>
            <footer className="drawing-settings__footer">
              <div className="drawing-settings__footer-group">
                <ControlButton
                  type="button"
                  aria-label={text('Reset rectangle style')}
                  className={CHART_CONTROL}
                  onClick={() => {
                    patch({
                      ...rectanglePreset('zone', {
                        ...drawing,
                        rectangleSettings: undefined,
                      }),
                      fontFamily: 'Arial',
                      bold: false,
                      italic: false,
                      underline: false,
                      textOffsetX: 0,
                      textOffsetY: 0,
                    });
                    setMessage(
                      text('Rectangle style reset. Text and anchors are unchanged.'),
                    );
                  }}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{text('Reset style')}</span>
                </ControlButton>
                <ControlButton
                  type="button"
                  className={CHART_CONTROL}
                  onClick={() => {
                    setTypeDefault('rectangle', drawing);
                    setMessage(text('Saved as the style for new rectangles.'));
                  }}
                >
                  <Save className="h-3.5 w-3.5" />
                  {text('Set as default')}
                </ControlButton>
              </div>
              <div className="drawing-settings__footer-group">
                <ControlButton
                  type="button"
                  aria-label={text('Delete rectangle drawing')}
                  className={cn(CHART_ICON_CONTROL, 'drawing-settings__danger')}
                  onClick={() => {
                    onRemove();
                    onClose();
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </ControlButton>
                <Dialog.Close className="drawing-settings__done">
                  <TerminalText label={'Done'} />
                </Dialog.Close>
              </div>
            </footer>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
