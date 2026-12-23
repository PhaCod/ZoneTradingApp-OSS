import '../drawing-settings-controls/drawing-settings-controls.css';
import './tool-settings-dialog.css';
import { Lock, RotateCcw, Save, Settings2, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import {
  ControlButton,
  ControlInput,
  ControlTextArea,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import { useDragOffset } from '../../../hooks/useDragOffset.ts';
import { extraToolSettings } from '../../../lib/chart-plugins/drawing-tools/extra-tools/settings/index.ts';
import { LINE_STYLES } from '../../../lib/chart-plugins/drawing-tools/extra-tools/options.ts';
import {
  EXTRA_TOOLS,
  extraSupportsText,
} from '../../../lib/chart-plugins/drawing-tools/extraTools.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { cn } from '../../../lib/utils.ts';
import type { DrawingLine, DrawingLineStyle, ExtraDrawingType } from '../constants.ts';
import {
  DrawingColor as Color,
  drawingInput,
  DrawingNumberField as NumberField,
  DrawingSettingsRow as Row,
  DrawingSettingsSection as Section,
  DrawingSettingsTabHeading,
  DrawingSettingsTabList,
  DrawingToggle as Toggle,
} from '../drawing-settings-controls/DrawingSettingsControls.tsx';
import {
  DRAWING_CONTROL,
  DRAWING_ICON_CONTROL,
} from '../drawing-settings-controls/styles.ts';
import { DrawingTemplatesMenu } from '../drawing-templates-menu/DrawingTemplatesMenu.tsx';
import { DrawingVisibilitySettings } from '../drawing-visibility-settings/DrawingVisibilitySettings.tsx';
import { DRAWING_TOOL_GROUPS } from '../drawingToolCatalog.ts';
import { setTypeDefault } from '../drawingStyles.ts';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';
import {
  ANCHOR_KEYS,
  anchorPricePatch,
  anchorTimePatch,
  localDateTime,
  parseLocalDateTime,
} from './coordinates.ts';
import { partLabel } from './labels.ts';
import { ToolOptionSections } from './ToolOptionControls.tsx';

type Tab = 'Style' | 'Text' | 'Coordinates' | 'Visibility';

const LINE_STYLE_OPTIONS = LINE_STYLES.map((value) => ({ value, label: value }));

export interface ToolSettingsDialogProps {
  drawing: DrawingLine;
  currentTf: string;
  initialTab?: 'Style' | 'Text' | 'Coordinates';
  onUpdate: (d: DrawingLine) => void;
  onRemove: () => void;
  onClose: () => void;
}

const toolLabel = (type: string) =>
  DRAWING_TOOL_GROUPS.flatMap((group) => group.tools).find((tool) => tool.tool === type)
    ?.label ?? type;

/**
 * TradingView-style settings for geometry tools: Style / Text / Coordinates /
 * Visibility. Tool-specific sections come from extra-tools/settings; edits
 * preview live, Ok keeps them and Cancel restores the drawing as it was opened.
 */
export function ToolSettingsDialog({
  drawing,
  currentTf,
  initialTab = 'Style',
  onUpdate,
  onRemove,
  onClose,
}: ToolSettingsDialogProps) {
  const text = useTerminalText();
  const drag = useDragOffset();
  const type = drawing.type as ExtraDrawingType;
  const spec = EXTRA_TOOLS[type];
  const settings = extraToolSettings(type);
  const effective = settings.effectiveColors?.(drawing) ?? {};
  const options = settings.options;
  const sections = options?.schema.sections ?? [];
  const styleSections = sections.filter(
    (section) => (section.tab ?? 'style') === 'style',
  );
  const textSections = sections.filter((section) => section.tab === 'text');
  const hasTextContent = extraSupportsText(type);
  const tabs: readonly Tab[] =
    hasTextContent || textSections.length
      ? ['Style', 'Text', 'Coordinates', 'Visibility']
      : ['Style', 'Coordinates', 'Visibility'];
  const [tab, setTab] = useState<Tab>(tabs.includes(initialTab) ? initialTab : 'Style');
  const [opened] = useState(() => structuredClone(drawing));
  const [message, setMessage] = useState('');
  const values = options?.read(drawing) ?? {};
  const name = toolLabel(type);
  const patch = (p: Partial<DrawingLine>) => onUpdate({ ...drawing, ...p });
  const setValue = (key: string, value: unknown) => {
    if (options) {
      patch(options.patch(drawing, { [key]: value }));
    }
  };
  const showLine = settings.line !== false;
  const showFill = spec.fill != null && settings.fill !== false;
  const locked = drawing.locked === true;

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
            aria-describedby={undefined}
            onEscapeKeyDown={(e) => e.stopPropagation()}
            style={drag.style}
            className="drawing-settings-dialog drawing-settings-dialog--tool"
          >
            <header
              onPointerDown={drag.onPointerDown}
              className="drawing-settings__header"
            >
              <Dialog.Title className="drawing-settings__title">
                <Settings2
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
                {text(name)}
              </Dialog.Title>
              <ControlButton
                type="button"
                onClick={onClose}
                aria-label={text('Close drawing settings')}
                className={DRAWING_ICON_CONTROL}
              >
                <X aria-hidden="true" />
              </ControlButton>
            </header>
            <DrawingSettingsTabList
              label="Drawing settings sections"
              tabs={tabs}
              value={tab}
              onChange={(next) => {
                setTab(next);
                setMessage('');
              }}
            />
            <div
              role="tabpanel"
              aria-label={text(tab)}
              className="drawing-settings__body"
            >
              <DrawingSettingsTabHeading tab={tab} />
              {tab === 'Style' && (
                <>
                  {showLine && (
                    <Section title="Line">
                      <Row label="Color / width">
                        <Color
                          label="Drawing line color"
                          value={drawing.color}
                          onChange={(color) => patch({ color })}
                        />
                        <NumberField
                          label="Drawing line width"
                          value={drawing.width ?? 1.5}
                          min={0.1}
                          max={10}
                          step={0.5}
                          onChange={(width) => patch({ width })}
                          className="w-14"
                        />
                      </Row>
                      <Row label="Line style">
                        <ReplayDropdown
                          label="Drawing line style"
                          value={drawing.lineStyle ?? 'solid'}
                          options={LINE_STYLE_OPTIONS}
                          onChange={(lineStyle) =>
                            patch({ lineStyle: lineStyle as DrawingLineStyle })
                          }
                          restoreFocus
                          className="tool-settings__select"
                        />
                      </Row>
                    </Section>
                  )}
                  {showFill && (
                    <Section title="Background">
                      <Row label="Color / opacity (%)">
                        <Color
                          label="Drawing fill color"
                          value={
                            drawing.fillColor ?? effective.fillColor ?? drawing.color
                          }
                          onChange={(fillColor) => patch({ fillColor })}
                        />
                        <NumberField
                          label="Drawing fill opacity"
                          value={Math.round((drawing.fillOpacity ?? spec.fill!) * 100)}
                          min={0}
                          max={100}
                          step={1}
                          onChange={(value) => patch({ fillOpacity: value / 100 })}
                          className="w-14"
                        />
                      </Row>
                    </Section>
                  )}
                  <ToolOptionSections
                    sections={styleSections}
                    values={values}
                    setValue={setValue}
                  />
                </>
              )}
              {tab === 'Text' && (
                <>
                  {hasTextContent && (
                    <Section title="Text">
                      <ControlTextArea
                        aria-label={text('Drawing text')}
                        rows={4}
                        placeholder={text('Text')}
                        value={drawing.text ?? ''}
                        onChange={(e) => patch({ text: e.target.value })}
                        className={cn(drawingInput, 'tool-settings__textarea')}
                      />
                      <Row label="Color / font size">
                        <Color
                          label="Drawing text color"
                          value={
                            drawing.textColor ?? effective.textColor ?? drawing.color
                          }
                          onChange={(textColor) => patch({ textColor })}
                        />
                        <NumberField
                          label="Drawing font size"
                          value={drawing.fontSize ?? 11}
                          min={6}
                          max={96}
                          step={0.5}
                          onChange={(fontSize) => patch({ fontSize })}
                          className="w-14"
                        />
                      </Row>
                      <Row label="Emphasis">
                        <Toggle
                          label="Bold"
                          checked={drawing.bold ?? false}
                          onChange={(bold) => patch({ bold })}
                        />
                        <Toggle
                          label="Italic"
                          checked={drawing.italic ?? false}
                          onChange={(italic) => patch({ italic })}
                        />
                      </Row>
                    </Section>
                  )}
                  <ToolOptionSections
                    sections={textSections}
                    values={values}
                    setValue={setValue}
                  />
                </>
              )}
              {tab === 'Coordinates' && (
                <>
                  {locked && (
                    <p
                      role="status"
                      className="tool-settings__notice"
                    >
                      <Lock aria-hidden="true" />
                      {text('This drawing is locked. Unlock it to edit coordinates.')}
                    </p>
                  )}
                  {ANCHOR_KEYS.slice(0, spec.points).map(([timeKey, priceKey], index) => {
                    const point =
                      spec.points === 1
                        ? text('Anchor')
                        : `${text('Point')} ${index + 1}`;
                    const time = drawing[timeKey];
                    const price = drawing[priceKey];

                    return (
                      <Section
                        key={timeKey}
                        title={point}
                      >
                        {price != null && (
                          <Row label="Price">
                            <NumberField
                              label={partLabel(point, text('Price'))}
                              value={price}
                              disabled={locked}
                              onChange={(value) =>
                                patch(anchorPricePatch(drawing, priceKey, value))
                              }
                              className="w-36"
                            />
                          </Row>
                        )}
                        {time != null && (
                          <Row label="Bar date and time">
                            <ControlInput
                              type="datetime-local"
                              step={1}
                              aria-label={partLabel(point, text('Bar date and time'))}
                              value={localDateTime(time)}
                              disabled={locked}
                              onChange={(e) => {
                                const next = parseLocalDateTime(e.target.value);
                                if (next != null) {
                                  patch(anchorTimePatch(drawing, timeKey, next));
                                }
                              }}
                              className={cn(drawingInput, 'w-48 max-w-full')}
                            />
                          </Row>
                        )}
                      </Section>
                    );
                  })}
                </>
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
                        label="Lock drawing"
                        checked={locked}
                        onChange={(next) => patch({ locked: next })}
                      />
                    </Row>
                  </Section>
                </>
              )}
              {message && (
                <p
                  role="status"
                  className="drawing-settings__status"
                >
                  {text(message)}
                </p>
              )}
            </div>
            <footer className="drawing-settings__footer">
              <div className="drawing-settings__footer-group">
                <DrawingTemplatesMenu
                  drawing={drawing}
                  onApply={patch}
                  label="Template"
                  className={DRAWING_CONTROL}
                />
                {options && (
                  <ControlButton
                    type="button"
                    className={DRAWING_CONTROL}
                    onClick={() => {
                      patch(options.reset(drawing));
                      setMessage('Tool settings reset. Style and anchors are unchanged.');
                    }}
                  >
                    <RotateCcw aria-hidden="true" />
                    {text('Reset settings')}
                  </ControlButton>
                )}
                <ControlButton
                  type="button"
                  className={DRAWING_CONTROL}
                  onClick={() => {
                    setTypeDefault(drawing.type, drawing);
                    setMessage('Saved as the style for new drawings of this type.');
                  }}
                >
                  <Save aria-hidden="true" />
                  {text('Set as default')}
                </ControlButton>
              </div>
              <div className="drawing-settings__footer-group">
                <ControlButton
                  type="button"
                  aria-label={text('Delete drawing')}
                  title={text('Delete drawing')}
                  onClick={() => {
                    onRemove();
                    onClose();
                  }}
                  className={cn(DRAWING_ICON_CONTROL, 'drawing-settings__danger')}
                >
                  <Trash2 aria-hidden="true" />
                </ControlButton>
                <ControlButton
                  type="button"
                  className={DRAWING_CONTROL}
                  onClick={() => {
                    if (JSON.stringify(drawing) !== JSON.stringify(opened)) {
                      onUpdate(opened);
                    }
                    onClose();
                  }}
                >
                  {text('Cancel')}
                </ControlButton>
                <ControlButton
                  type="button"
                  onClick={onClose}
                  className="drawing-settings__done"
                >
                  {text('Ok')}
                </ControlButton>
              </div>
            </footer>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
