import { ControlInput } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { extraSupportsFill } from '../../../../lib/chart-plugins/drawing-tools/extraTools.ts';
import { builtinToolOptions } from '../../../../lib/chart-plugins/drawing-tools/extra-tools/settings/builtin.settings.ts';
import {
  isFreehandPath,
  pathPattern,
} from '../../../../lib/chart-plugins/drawing-tools/pathPatterns.ts';
import type { DrawingLine } from '../../constants.ts';
import { DrawingNumber } from '../../drawing-number-input/DrawingNumberInput.tsx';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import {
  DrawingColor,
  DrawingSettingsRow as SettingsRow,
} from '../../drawing-settings-controls/DrawingSettingsControls.tsx';
import { ExtendToggles } from '../extend-toggles/ExtendToggles.tsx';
import { FillControls } from '../fill-controls/FillControls.tsx';
import { ArrowheadToggles } from '../arrowhead-toggles/ArrowheadToggles.tsx';
import { MeasureStyleControls } from '../measure-style-controls/MeasureStyleControls.tsx';
import { WidthButtons } from '../../drawing-settings-controls/width-buttons/WidthButtons.tsx';
import { LineStyleButtons } from '../../drawing-settings-controls/line-style-buttons/LineStyleButtons.tsx';

export function LineStyleSection({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  const text = useTerminalText();

  return (
    <>
      <SettingsRow label="Color">
        <DrawingColor
          label={'Drawing line color'}
          value={drawing.color}
          onChange={(value) => patch({ color: value })}
        />
      </SettingsRow>
      <SettingsRow label="Width">
        <div className="flex items-center gap-1">
          <WidthButtons
            current={drawing.width ?? 2}
            onPick={(width) => patch({ width })}
          />
          {!drawing.measure && (
            <DrawingNumber
              plain={drawing.type === 'path'}
              label="Drawing line width"
              value={drawing.width ?? 2}
              min={0.01}
              max={10}
              step={0.01}
              onChange={(width) => patch({ width })}
            />
          )}
        </div>
      </SettingsRow>
      {(drawing.type === 'trendline' || isFreehandPath(drawing)) && (
        <SettingsRow label="Line opacity (%)">
          <DrawingNumber
            label="Drawing line opacity"
            value={Math.round((drawing.opacity ?? 1) * 100)}
            min={0}
            max={100}
            onChange={(opacity) => patch({ opacity: opacity / 100 })}
          />
        </SettingsRow>
      )}
      <SettingsRow label="Style">
        <LineStyleButtons
          current={drawing.lineStyle ?? 'solid'}
          onPick={(lineStyle) => patch({ lineStyle })}
        />
      </SettingsRow>
      {drawing.type === 'trendline' && (
        <ExtendToggles
          drawing={drawing}
          patch={patch}
        />
      )}
      {(drawing.type === 'trendline' ||
        drawing.type === 'arrow' ||
        (drawing.type === 'path' && !drawing.pathKind)) && (
        <ArrowheadToggles
          drawing={drawing}
          patch={patch}
        />
      )}
      {drawing.measure && (
        <MeasureStyleControls
          drawing={drawing}
          patch={patch}
        />
      )}
      {drawing.type === 'path' && drawing.elliottPattern && (
        <SettingsRow label="Wave labels">
          <ControlInput
            type="checkbox"
            aria-label={text('Show Elliott wave labels')}
            checked={drawing.showWaveLabels !== false}
            onChange={(event) => patch({ showWaveLabels: event.target.checked })}
          />
        </SettingsRow>
      )}
      {drawing.type === 'path' && drawing.pathPattern && (
        <>
          <SettingsRow label="Pattern labels">
            <ControlInput
              type="checkbox"
              aria-label={text('Show pattern labels')}
              checked={drawing.showPatternLabels !== false}
              onChange={(event) => patch({ showPatternLabels: event.target.checked })}
            />
          </SettingsRow>
          {pathPattern(drawing)?.neckline && (
            <SettingsRow label="Neckline">
              <ControlInput
                type="checkbox"
                aria-label={text('Show neckline')}
                checked={drawing.showNeckline !== false}
                onChange={(event) => patch({ showNeckline: event.target.checked })}
              />
            </SettingsRow>
          )}
        </>
      )}
      {(FILLABLE.has(drawing.type) ||
        extraSupportsFill(drawing.type) ||
        drawing.pathKind === 'polyline' ||
        (drawing.type === 'path' &&
          builtinToolOptions(drawing)?.read(drawing).fill === true) ||
        !!pathPattern(drawing)?.fills) && (
        <FillControls
          drawing={drawing}
          patch={patch}
        />
      )}
    </>
  );
}

const FILLABLE = new Set(['rectangle', 'ellipse', 'triangle', 'channel']);
