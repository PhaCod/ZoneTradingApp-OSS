import '../drawing-quick-controls/drawing-quick-controls.css';
import '../drawing-settings-controls/drawing-settings-controls.css';
import { Save, RotateCcw, Settings2, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import { useDragOffset } from '../../../hooks/useDragOffset.ts';
import { isExtraType } from '../../../lib/chart-plugins/drawing-tools/extraTools.ts';
import { builtinToolOptions } from '../../../lib/chart-plugins/drawing-tools/extra-tools/settings/builtin.settings.ts';
import type { DrawingLine } from '../constants.ts';
import { supportsQuickText } from '../drawing-quick-controls/helpers.ts';
import { DrawingTemplatesMenu } from '../drawing-templates-menu/DrawingTemplatesMenu.tsx';
import { DrawingVisibilitySettings } from '../drawing-visibility-settings/DrawingVisibilitySettings.tsx';
import { setTypeDefault } from '../drawingStyles.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import {
  DrawingSettingsTabHeading,
  DrawingSettingsTabList,
} from '../drawing-settings-controls/DrawingSettingsControls.tsx';
import { FibonacciSettingsDialog } from '../fibonacci-settings-dialog/FibonacciSettingsDialog.tsx';
import { PositionSettingsDialog } from '../position-settings-dialog/PositionSettingsDialog.tsx';
import { RectangleSettingsDialog } from '../rectangle-settings-dialog/RectangleSettingsDialog.tsx';
import { ToolOptionSections } from '../tool-settings-dialog/ToolOptionControls.tsx';
import { ToolSettingsDialog } from '../tool-settings-dialog/ToolSettingsDialog.tsx';
import { CoordinateInputs } from './coordinate-inputs/CoordinateInputs.tsx';
import { TextSettings } from './text-settings/TextSettings.tsx';
import { LineStyleSection } from './line-style-section/LineStyleSection.tsx';
import { TrendlineTextSettings } from './trendline-text-settings/TrendlineTextSettings.tsx';
import type { DrawingSettingsProps } from './types.ts';

export function DrawingSettingsDialog({
  drawing,
  accountEquity = 0,
  accentColor = '#0ecb81',
  currentTf,
  initialTab = [
    'trendline',
    'horizontal',
    'vertical',
    'channel',
    'arrow',
    'rectangle',
    'ellipse',
    'triangle',
    'path',
  ].includes(drawing.type)
    ? 'Text'
    : 'Style',
  onUpdate,
  onRemove,
  onClose,
}: DrawingSettingsProps) {
  const text = useTerminalText();
  const patch = (p: Partial<DrawingLine>) => onUpdate({ ...drawing, ...p });
  const drag = useDragOffset();
  const isText =
    drawing.type === 'text' || drawing.type === 'note' || drawing.type === 'price-note';

  const isTrendline = supportsQuickText(drawing) && !isText;
  const [trendTab, setTrendTab] = useState<
    'Style' | 'Text' | 'Coordinates' | 'Visibility'
  >(initialTab);
  const [message, setMessage] = useState('');
  const options = builtinToolOptions(drawing);
  const optionValues = options?.read(drawing) ?? {};
  const setOption = (key: string, value: unknown) => {
    if (options) {
      patch(options.patch(drawing, { [key]: value }));
    }
  };

  if (drawing.type === 'rectangle') {
    return (
      <RectangleSettingsDialog
        drawing={drawing}
        initialTab={initialTab}
        currentTf={currentTf}
        onUpdate={onUpdate}
        onRemove={onRemove}
        onClose={onClose}
      />
    );
  }
  if (drawing.type === 'position') {
    return (
      <PositionSettingsDialog
        drawing={drawing}
        currentTf={currentTf}
        accountEquity={accountEquity}
        accentColor={accentColor}
        onUpdate={onUpdate}
        onRemove={onRemove}
        onClose={onClose}
      />
    );
  }
  if (isExtraType(drawing.type)) {
    return (
      <ToolSettingsDialog
        drawing={drawing}
        currentTf={currentTf}
        initialTab={initialTab}
        onUpdate={onUpdate}
        onRemove={onRemove}
        onClose={onClose}
      />
    );
  }
  if (drawing.type === 'fibonacci' || drawing.type === 'fibextension') {
    return (
      <FibonacciSettingsDialog
        drawing={drawing}
        currentTf={currentTf}
        onUpdate={onUpdate}
        onRemove={onRemove}
        onClose={onClose}
      />
    );
  }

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
            aria-label={`${text(drawing.type)} ${text('settings')}`}
            aria-describedby={undefined}
            onEscapeKeyDown={(e) => e.stopPropagation()}
            className="drawing-settings-dialog"
            style={drag.style}
          >
            <div
              onPointerDown={drag.onPointerDown}
              className="drawing-settings__header"
            >
              <Dialog.Title className="drawing-settings__title capitalize">
                <Settings2
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
                {text(drawing.type)} {text('settings')}
              </Dialog.Title>
              <ControlButton
                type="button"
                onClick={onClose}
                aria-label={text('Close drawing settings')}
                className="drawing-settings__icon-button"
              >
                <X aria-hidden="true" />
              </ControlButton>
            </div>

            <DrawingSettingsTabList
              label="Drawing settings sections"
              tabs={
                isTrendline
                  ? (['Style', 'Text', 'Coordinates', 'Visibility'] as const)
                  : (['Style', 'Coordinates', 'Visibility'] as const)
              }
              value={trendTab}
              onChange={setTrendTab}
            />
            <div
              role="tabpanel"
              aria-label={text(trendTab)}
              className="drawing-settings__body"
            >
              <DrawingSettingsTabHeading tab={trendTab} />
              {trendTab === 'Style' &&
                (isText ? (
                  <TextSettings
                    drawing={drawing}
                    patch={patch}
                  />
                ) : (
                  <LineStyleSection
                    drawing={drawing}
                    patch={patch}
                  />
                ))}
              {trendTab === 'Style' && options && (
                <ToolOptionSections
                  sections={options.schema.sections}
                  values={optionValues}
                  setValue={setOption}
                />
              )}
              {trendTab === 'Text' && (
                <TrendlineTextSettings
                  drawing={drawing}
                  patch={patch}
                />
              )}
              {trendTab === 'Coordinates' && (
                <CoordinateInputs
                  drawing={drawing}
                  patch={patch}
                />
              )}
              {trendTab === 'Visibility' && (
                <DrawingVisibilitySettings
                  drawing={drawing}
                  currentTf={currentTf}
                  onChange={patch}
                />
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
                  label="Templates"
                  className="drawing-settings__button"
                />
                {options && (
                  <ControlButton
                    type="button"
                    className="drawing-settings__button"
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
                  className="drawing-settings__button"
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
                  className="drawing-settings__icon-button drawing-settings__danger"
                >
                  <Trash2 aria-hidden="true" />
                </ControlButton>
                <ControlButton
                  type="button"
                  onClick={onClose}
                  className="drawing-settings__done"
                >
                  {text('Done')}
                </ControlButton>
              </div>
            </footer>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
