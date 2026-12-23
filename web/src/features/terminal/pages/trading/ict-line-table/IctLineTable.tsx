import { Settings2 } from 'lucide-react';
import { Fragment, useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import {
  ICT_LINE_TARGETS,
  ictFontSize,
  ictStyleFor,
  type IctAppearance,
  type IctStyle,
} from '../../../lib/ict/appearance.ts';
import { isIctZone } from '../../../lib/ict/boxAppearance.ts';
import { ictLineDefaults } from '../../../lib/ict/lineDefaults.ts';
import type { IctValue } from '../../../lib/ict/settings.ts';
import { CHART_ICON_CONTROL } from '../chartControlStyles.ts';
import {
  IctAppearanceEditor,
  IctNumberField,
} from '../ict-appearance-editor/IctAppearanceEditor.tsx';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';
import './ict-line-table.css';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

const targets = [...ICT_LINE_TARGETS].sort(
  (a, b) => Number(/^p[dwm][hl]$/.test(b[0])) - Number(/^p[dwm][hl]$/.test(a[0])),
);
export function IctLineTable({
  inputs,
  appearance,
  onChange,
  lineKeys,
}: {
  inputs: Record<string, IctValue>;
  appearance: IctAppearance;
  onChange: (appearance: IctAppearance) => void;
  lineKeys?: readonly string[];
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const patch = (key: string, value: Partial<IctStyle>) =>
    onChange({
      ...appearance,
      lines: {
        ...appearance.lines,
        [key]: { ...appearance.lines[key], ...value },
      },
    });

  return (
    <div
      role="tabpanel"
      className="min-h-0 flex-1 overflow-auto"
    >
      <div className="border-b border-border px-4 py-3 text-[11px] text-muted-foreground">
        <p>
          <TerminalText
            label={
              'Each row has independent line and text settings. Open its settings for labels and positioning.'
            }
          />
        </p>
        <label className="mt-2 flex items-center gap-2">
          <ControlInput
            type="checkbox"
            aria-label="Merge overlapping lines"
            checked={appearance.mergeLiquidity}
            onChange={(e) =>
              onChange({ ...appearance, mergeLiquidity: e.target.checked })
            }
            className="accent-primary"
          />
          <TerminalText label={'Merge overlapping liquidity levels'} />
        </label>
        <p className="mt-1 text-[10px]">
          <TerminalText
            label={
              'Merged levels share one member’s line style and combine their labels with /.'
            }
          />
        </p>
      </div>
      <table
        aria-label="Individual ICT line settings"
        className="ict-line-table w-full text-left text-xs"
      >
        <thead className="z-10 bg-card text-muted-foreground">
          <tr className="h-9 border-b border-border">
            {['Line', 'Color', 'Width (px)', 'Pattern', 'Text (px)', ''].map(
              (text, i) => (
                <th
                  key={i}
                  className="px-3 font-medium"
                >
                  <TerminalText label={text} />
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {targets
            .filter(([key]) => !lineKeys || lineKeys.includes(key))
            .map(([key, label]) => {
              const style = ictStyleFor(appearance, key);
              const source = ictLineDefaults(key, inputs);
              const zone = isIctZone(key);

              return (
                <Fragment key={key}>
                  <tr className="ict-line-table__row border-b border-border/50 hover:bg-secondary/30">
                    <th
                      scope="row"
                      className="whitespace-nowrap px-3 font-medium"
                    >
                      {label}
                    </th>
                    <td
                      className="px-3"
                      data-label="Color"
                    >
                      <ControlInput
                        type="color"
                        aria-label={`${label} ${zone ? 'border' : 'line'} color`}
                        value={(
                          (zone && style.box?.borderColor) ||
                          style.lineColor ||
                          source.color
                        ).slice(0, 7)}
                        onChange={(e) =>
                          patch(
                            key,
                            zone
                              ? {
                                  box: {
                                    ...appearance.lines[key]?.box,
                                    borderColor: e.target.value,
                                  },
                                }
                              : { lineColor: e.target.value },
                          )
                        }
                        className="h-7 w-9 rounded-sm border border-border bg-background p-0.5"
                      />
                    </td>
                    <td
                      className="px-3"
                      data-label="Width (px)"
                    >
                      <IctNumberField
                        label={`${label} line width`}
                        value={Number(
                          (style.lineWidth || source.width * style.lineScale).toFixed(3),
                        )}
                        min={0.01}
                        max={10}
                        step={0.05}
                        onChange={(lineWidth) => patch(key, { lineWidth })}
                      />
                    </td>
                    <td
                      className="px-3"
                      data-label="Pattern"
                    >
                      <ReplayDropdown
                        label={`${label} line pattern`}
                        value={
                          style.linePattern === 'auto'
                            ? source.pattern
                            : style.linePattern
                        }
                        options={['solid', 'dashed', 'dotted', 'dash-dot'].map(
                          (value) => ({
                            value,
                            label: value,
                          }),
                        )}
                        onChange={(linePattern) =>
                          patch(key, {
                            linePattern: linePattern as IctStyle['linePattern'],
                          })
                        }
                        restoreFocus
                      />
                    </td>
                    <td
                      className="px-3"
                      data-label="Text (px)"
                    >
                      {key.startsWith('ema') ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <IctNumberField
                          label={`${label} text size`}
                          value={ictFontSize(source.size, style)}
                          min={zone ? 6 : 1}
                          max={64}
                          step={0.5}
                          onChange={(fontSize) => patch(key, { fontSize })}
                        />
                      )}
                    </td>
                    <td
                      className="pr-3"
                      data-label="Text & position"
                    >
                      {!key.startsWith('ema') && (
                        <ControlButton
                          type="button"
                          aria-label={`Edit ${label} text and position`}
                          aria-expanded={expanded === key}
                          onClick={() => setExpanded(expanded === key ? null : key)}
                          className={CHART_ICON_CONTROL}
                        >
                          <Settings2 className="h-3.5 w-3.5" />
                        </ControlButton>
                      )}
                    </td>
                  </tr>
                  {expanded === key && (
                    <tr className="ict-line-table__details">
                      <td
                        colSpan={6}
                        className="border-b border-border bg-secondary/20 px-5 py-2"
                      >
                        <h3 className="text-xs font-medium">
                          {label} <TerminalText label={'· text & position'} />
                        </h3>
                        <IctAppearanceEditor
                          detailsOnly
                          inputs={inputs}
                          target={`line:${key}`}
                          appearance={appearance}
                          onChange={onChange}
                          sharedTextDistance={Number(inputs.smtOffsetTicks)}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
        </tbody>
      </table>
    </div>
  );
}
