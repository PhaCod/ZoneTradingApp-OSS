import '../drawing-quick-controls/drawing-quick-controls.css';
import '../drawing-settings-controls/drawing-settings-controls.css';
import { Bell, Copy, Lock, LockOpen, Settings2, Trash2, Type } from 'lucide-react';
import { ControlInput } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { supportsCurrentBarExtension } from '../../../lib/chart-plugins/drawing-tools/drawingProjection.ts';
import { getFibSettings } from '../../../lib/chart-plugins/drawing-tools/fibonacci.ts';
import { updatePosition } from '../../../lib/chart-plugins/drawing-tools/position.ts';
import { cn } from '../../../lib/utils.ts';
import type { DrawingLine } from '../constants.ts';
import { DrawingNumber } from '../drawing-number-input/DrawingNumberInput.tsx';
import {
  QuickDrawingTextControls,
  QuickDrawingVisibility,
} from '../drawing-quick-controls/DrawingQuickControls.tsx';
import { supportsQuickText } from '../drawing-quick-controls/helpers.ts';
import { DrawingTemplatesMenu } from '../drawing-templates-menu/DrawingTemplatesMenu.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import { Divider } from './divider/Divider.tsx';
import { IconButton } from './icon-button/IconButton.tsx';
import { ColorSwatches } from './color-swatches/ColorSwatches.tsx';
import { CurrentBarExtensionControl } from './current-bar-extension-control/CurrentBarExtensionControl.tsx';
import { WidthButtons } from '../drawing-settings-controls/width-buttons/WidthButtons.tsx';
import { LineStyleButtons } from '../drawing-settings-controls/line-style-buttons/LineStyleButtons.tsx';
import type { DrawingToolbarProps } from './types.ts';

export function DrawingFloatingToolbar({
  drawing,
  accentColor = '#0ecb81',
  toolbarDock,
  toolbarStick,
  onUpdate,
  onClone,
  onRemove,
  onOpenSettings,
  onOpenTextSettings,
}: DrawingToolbarProps) {
  const text = useTerminalText();
  const patch = (p: Partial<DrawingLine>) => {
    let updated = { ...drawing, ...p };
    if (
      (drawing.type === 'fibonacci' || drawing.type === 'fibextension') &&
      p.color &&
      !p.fibSettings
    ) {
      updated.fibSettings = { ...getFibSettings(drawing), trendColor: p.color };
    }
    if (drawing.type === 'position') {
      updated = updatePosition(drawing, p);
    }
    onUpdate(updated);
  };

  return (
    <div
      role="toolbar"
      aria-label={text('Drawing quick settings')}
      className={cn(
        'drawing-quick-settings absolute left-1/2 -translate-x-1/2 z-20 flex w-max max-w-[calc(100%-16px)] flex-wrap items-center justify-center',
        toolbarStick && toolbarDock === 'top' ? 'top-12' : 'top-2',
      )}
    >
      <DrawingTemplatesMenu
        key={drawing.id}
        drawing={drawing}
        accentColor={accentColor}
        onApply={patch}
      />
      <Divider />
      {drawing.type === 'position' ? (
        <>
          <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <span>
              <TerminalText label={'TP'} />
            </span>
            <span
              className="relative h-3.5 w-3.5 rounded-full border border-border shadow-sm"
              style={{
                backgroundColor: drawing.profitColor ?? accentColor,
              }}
            >
              <ControlInput
                type="color"
                aria-label={text('Take profit color')}
                value={drawing.profitColor ?? accentColor}
                onChange={(e) => patch({ profitColor: e.target.value })}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
            </span>
          </label>
          <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <span>
              <TerminalText label={'SL'} />
            </span>
            <span
              className="relative h-3.5 w-3.5 rounded-full border border-border shadow-sm"
              style={{ backgroundColor: drawing.lossColor ?? '#f23645' }}
            >
              <ControlInput
                type="color"
                aria-label={text('Stop loss color')}
                value={drawing.lossColor ?? '#f23645'}
                onChange={(e) => patch({ lossColor: e.target.value })}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
            </span>
          </label>
        </>
      ) : (
        <>
          <ColorSwatches
            current={drawing.color}
            onPick={(color) => patch({ color })}
          />
          <Divider />
          <WidthButtons
            current={
              drawing.width ??
              (drawing.type === 'fibonacci' || drawing.type === 'fibextension' ? 1 : 2)
            }
            onPick={(width) => patch({ width })}
          />
          {drawing.type === 'path' && (
            <DrawingNumber
              plain
              label="Drawing line width"
              value={drawing.width ?? 2}
              min={0.01}
              max={10}
              step={0.01}
              onChange={(width) => patch({ width })}
              className="h-6 w-12 px-1 text-[11px]"
            />
          )}
          <Divider />
          <LineStyleButtons
            current={drawing.lineStyle ?? 'solid'}
            onPick={(lineStyle) => patch({ lineStyle })}
          />
        </>
      )}
      {supportsCurrentBarExtension(drawing) && (
        <>
          <Divider />
          <CurrentBarExtensionControl
            key={drawing.id}
            drawing={drawing}
            onChange={patch}
          />
        </>
      )}
      <QuickDrawingTextControls
        key={'text-' + drawing.id}
        drawing={drawing}
        onChange={patch}
      />
      <QuickDrawingVisibility
        drawing={drawing}
        onChange={patch}
      />
      <Divider />
      <IconButton
        title={drawing.locked ? 'Unlock' : 'Lock'}
        active={drawing.locked}
        onClick={() => patch({ locked: !drawing.locked })}
      >
        {drawing.locked ? (
          <Lock className="h-3.5 w-3.5" />
        ) : (
          <LockOpen className="h-3.5 w-3.5" />
        )}
      </IconButton>
      {(drawing.type === 'horizontal' || drawing.type === 'trendline') && (
        <IconButton
          title={drawing.alertEnabled ? 'Remove price alert' : 'Add price alert'}
          active={drawing.alertEnabled}
          onClick={() => patch({ alertEnabled: !drawing.alertEnabled })}
        >
          <Bell className="h-3.5 w-3.5" />
        </IconButton>
      )}
      <IconButton
        title={text('Clone')}
        onClick={onClone}
      >
        <Copy className="h-3.5 w-3.5" />
      </IconButton>
      <IconButton
        title={text('Settings')}
        onClick={onOpenSettings}
      >
        <Settings2 className="h-3.5 w-3.5" />
      </IconButton>
      {supportsQuickText(drawing) && (
        <IconButton
          title={
            drawing.type === 'text' ? 'Edit text' : `Add or edit ${drawing.type} text`
          }
          active={!!drawing.text}
          onClick={
            [
              'fibonacci',
              'fibextension',
              'position',
              'text',
              'note',
              'price-note',
            ].includes(drawing.type)
              ? onOpenSettings
              : (onOpenTextSettings ?? onOpenSettings)
          }
        >
          <Type className="h-3.5 w-3.5" />
        </IconButton>
      )}
      <IconButton
        title={text('Delete (Del)')}
        onClick={onRemove}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </IconButton>
    </div>
  );
}
