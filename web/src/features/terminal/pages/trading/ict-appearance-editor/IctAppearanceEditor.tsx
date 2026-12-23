import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import {
  ICT_DEFAULT_STYLE,
  ictStyleFor,
  type IctAppearance,
  type IctStyle,
  type IctStyleGroup,
} from '../../../lib/ict/appearance.ts';
import { mergeIctBoxStyles } from '../../../lib/ict/boxAppearance.ts';
import { ictLineDefaults } from '../../../lib/ict/lineDefaults.ts';
import { ICT_DEFAULT_INPUTS, type IctValue } from '../../../lib/ict/settings.ts';
import { CHART_CONTROL } from '../chartControlStyles.ts';
import { IctFvgAppearanceEditor } from '../ict-fvg-appearance-editor/IctFvgAppearanceEditor.tsx';
import { IctNumberField } from '../ict-number-field/IctNumberField.tsx';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
export { IctNumberField } from '../ict-number-field/IctNumberField.tsx';

export function IctAppearanceEditor({
  appearance,
  onChange,
  target,
  sharedTextDistance = 5,
  inputs = ICT_DEFAULT_INPUTS,
  detailsOnly = false,
}: {
  appearance: IctAppearance;
  onChange: (appearance: IctAppearance) => void;
  target: string;
  sharedTextDistance?: number;
  inputs?: Record<string, IctValue>;
  detailsOnly?: boolean;
}) {
  const group = target;
  const lineKey = group.startsWith('line:') ? group.slice(5) : null;
  const smt = lineKey === 'smtHigh' || lineKey === 'smtLow' || group === 'SMT';
  const ema = group === 'EMAs' || !!lineKey?.startsWith('ema');
  const source = lineKey ? ictLineDefaults(lineKey, inputs) : undefined;
  const groupStyle =
    group === 'All' ? undefined : appearance.groups[group as IctStyleGroup];
  const current: IctStyle = lineKey
    ? ictStyleFor(appearance, lineKey)
    : {
        ...appearance.base,
        ...groupStyle,
        box: mergeIctBoxStyles(appearance.base.box, groupStyle?.box),
      };
  const patch = (patch: Partial<IctStyle>) => {
    const own = lineKey
      ? appearance.lines[lineKey]
      : group === 'All'
        ? appearance.base
        : groupStyle;
    const values = patch.box
      ? { ...patch, box: mergeIctBoxStyles(own?.box, patch.box) }
      : patch;
    onChange(
      lineKey
        ? {
            ...appearance,
            lines: {
              ...appearance.lines,
              [lineKey]: { ...appearance.lines[lineKey], ...values },
            },
          }
        : group === 'All'
          ? { ...appearance, base: { ...appearance.base, ...values } }
          : {
              ...appearance,
              groups: {
                ...appearance.groups,
                [group]: {
                  ...appearance.groups[group as IctStyleGroup],
                  ...values,
                },
              },
            },
    );
  };
  const resetTarget = () => {
    if (lineKey) {
      const lines = { ...appearance.lines };
      delete lines[lineKey];
      onChange({ ...appearance, lines });
    } else {
      const groups = { ...appearance.groups };
      delete groups[group as IctStyleGroup];
      onChange({ ...appearance, groups });
    }
  };
  const numeric = (
    label: string,
    key: 'lineScale' | 'lineWidth' | 'textScale' | 'fontSize' | 'offsetX' | 'offsetY',
    min: number,
    max: number,
    step: number,
    hint?: string,
  ) => (
    <div
      className="flex min-h-10 items-center justify-between gap-3 border-b border-border/40 py-1.5"
      key={key}
    >
      <div>
        <div className="text-[11px] text-muted-foreground">{label}</div>
        {hint && <div className="text-[10px] text-muted-foreground/70">{hint}</div>}
      </div>
      <IctNumberField
        label={label}
        value={current[key]}
        min={min}
        max={max}
        step={step}
        onChange={(value) => patch({ [key]: value })}
      />
    </div>
  );
  const select = (
    label: string,
    key: 'textAnchor' | 'textAlign' | 'textPosition' | 'linePattern',
    values: string[],
  ) => (
    <div
      key={key}
      className="flex min-h-10 items-center justify-between gap-3 border-b border-border/40 py-1.5"
    >
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <ReplayDropdown
        label={label}
        value={current[key]}
        options={values.map((value) => ({
          value,
          label:
            smt && key === 'textPosition' && value === 'auto'
              ? lineKey === 'smtHigh'
                ? 'Auto (above)'
                : lineKey === 'smtLow'
                  ? 'Auto (below)'
                  : 'Auto (high / low)'
              : value === 'auto'
                ? 'Pine default'
                : value[0]!.toUpperCase() + value.slice(1),
        }))}
        onChange={(value) => patch({ [key]: value })}
        className={smt && key === 'textPosition' ? 'w-40' : 'w-32'}
        restoreFocus
      />
    </div>
  );
  const color = (label: string, key: 'lineColor' | 'textColor') => (
    <div
      key={key}
      className="flex min-h-10 items-center justify-between gap-3 border-b border-border/40 py-1.5"
    >
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <ControlButton
          type="button"
          className="text-[10px] text-muted-foreground hover:text-foreground"
          onClick={() => patch({ [key]: '' })}
        >
          <TerminalText label={'Pine color'} />
        </ControlButton>
        <ControlInput
          type="color"
          aria-label={label}
          value={(
            current[key] ||
            (key === 'textColor' ? source?.textColor : source?.color) ||
            '#000000'
          ).slice(0, 7)}
          onChange={(e) => patch({ [key]: e.target.value })}
          className="h-7 w-9 rounded-sm border border-border bg-background p-0.5"
        />
      </div>
    </div>
  );
  if (group === 'FVG / IFVG' || /^(?:fvg|ifvg)(?:Bull|Bear)$/.test(lineKey ?? '')) {
    return (
      <section className="mb-4 border-b border-border pb-4">
        <h3 className="pb-2 pt-3 text-xs font-medium">
          <TerminalText label={'FVG / IFVG rectangle controls'} />
        </h3>
        <ControlButton
          type="button"
          className={CHART_CONTROL}
          onClick={resetTarget}
        >
          <TerminalText label={'Inherit parent'} />
        </ControlButton>
        <IctFvgAppearanceEditor
          style={current}
          inputs={inputs}
          styleKey={lineKey ?? undefined}
          onChange={patch}
          detailsOnly={detailsOnly}
        />
      </section>
    );
  }

  return (
    <section className="mb-4 border-b border-border pb-4">
      <h3 className="pb-2 pt-3 text-xs font-medium">
        {detailsOnly ? 'Label & positioning' : 'Shared line & text defaults'}
      </h3>
      <div className="mb-2 flex gap-2">
        {!detailsOnly && (
          <>
            <ControlButton
              type="button"
              className={CHART_CONTROL}
              onClick={() => patch(ICT_DEFAULT_STYLE)}
            >
              <TerminalText label={'Compact preset'} />
            </ControlButton>
            <ControlButton
              type="button"
              className={CHART_CONTROL}
              onClick={() => patch({ ...ICT_DEFAULT_STYLE, lineScale: 1, textScale: 1 })}
            >
              <TerminalText label={'Pine sizes'} />
            </ControlButton>
          </>
        )}
        {group !== 'All' && (
          <ControlButton
            type="button"
            className={CHART_CONTROL}
            onClick={resetTarget}
          >
            <TerminalText label={'Inherit parent'} />
          </ControlButton>
        )}
      </div>
      {smt && (
        <div className="mb-2 rounded-sm border border-border px-3 py-2">
          <p className="mb-1 text-[11px] text-muted-foreground">
            {lineKey === 'smtHigh'
              ? 'High-pivot SMT labels appear above the line by default.'
              : lineKey === 'smtLow'
                ? 'Low-pivot SMT labels appear below the line by default.'
                : 'Automatic placement: high-pivot labels above, low-pivot labels below.'}
          </p>
          {select('Text position', 'textPosition', ['auto', 'above', 'on', 'below'])}
          {lineKey && (
            <>
              <div className="flex min-h-10 items-center justify-between gap-3 py-1.5">
                <div className="text-[11px] text-muted-foreground">
                  <TerminalText label={'Text distance from line (px)'} />
                  <span className="block text-[10px] text-muted-foreground/70">
                    <TerminalText label={'Measured outward from the selected side'} />
                  </span>
                </div>
                <IctNumberField
                  label="Text distance from line (px)"
                  value={Math.abs(current.offsetPx ?? sharedTextDistance)}
                  min={0}
                  max={500}
                  step={0.5}
                  onChange={(offsetPx) => patch({ offsetPx })}
                />
              </div>
              <ControlButton
                type="button"
                className="text-[10px] text-muted-foreground hover:text-foreground"
                onClick={() => patch({ offsetPx: null })}
              >
                <TerminalText label={'Use shared text distance'} />
              </ControlButton>
            </>
          )}
          {!lineKey && (
            <p className="text-[10px] text-muted-foreground">
              <TerminalText label={'Set the shared text distance in Inputs → SMT.'} />
            </p>
          )}
        </div>
      )}
      {!detailsOnly && (
        <>
          {numeric(
            'Line width (px)',
            'lineWidth',
            0,
            10,
            0.05,
            '0 inherits the Pine width and multiplier',
          )}
          {select('Line pattern', 'linePattern', [
            'auto',
            'solid',
            'dashed',
            'dotted',
            'dash-dot',
          ])}
          {color('Override line color', 'lineColor')}
          {numeric(
            'Line width multiplier',
            'lineScale',
            0.01,
            4,
            0.01,
            'Used when line width is 0',
          )}
          {!ema && (
            <>
              {numeric('Text size multiplier', 'textScale', 0.25, 3, 0.05)}
              {numeric(
                'Text size (px)',
                'fontSize',
                0,
                64,
                0.5,
                'Absolute pixels; 0 inherits the input size',
              )}
            </>
          )}
        </>
      )}
      {!ema && (
        <>
          {color('Override text color', 'textColor')}
          {lineKey && (
            <div className="flex min-h-10 items-center justify-between gap-3 border-b border-border/40 py-1.5">
              <span className="text-[11px] text-muted-foreground">
                <TerminalText label={'Custom label'} />
              </span>
              <div className="flex items-center gap-2">
                <ControlButton
                  type="button"
                  className="text-[10px] text-muted-foreground"
                  onClick={() => patch({ labelText: null })}
                >
                  <TerminalText label={'Pine text'} />
                </ControlButton>
                <ControlInput
                  type="text"
                  aria-label="Custom line label"
                  value={current.labelText ?? ''}
                  placeholder={source?.text || 'Pine text'}
                  onChange={(e) => patch({ labelText: e.target.value })}
                  className="h-7 w-28 rounded-sm border border-border bg-background px-2 text-xs"
                />
              </div>
            </div>
          )}
          {select('Label anchor', 'textAnchor', ['auto', 'start', 'middle', 'end'])}
          {select('Text alignment', 'textAlign', ['auto', 'left', 'center', 'right'])}
          {!smt &&
            select('Text position', 'textPosition', ['auto', 'above', 'on', 'below'])}
          <label className="flex min-h-10 items-center justify-between text-[11px] text-muted-foreground">
            <TerminalText label={'Rotate text along line'} />
            <ControlInput
              type="checkbox"
              aria-label="Rotate text along line"
              checked={current.textAlongLine}
              onChange={(e) => patch({ textAlongLine: e.target.checked })}
              className="h-3.5 w-3.5 accent-primary"
            />
          </label>
          {numeric('Text horizontal offset (px)', 'offsetX', -500, 500, 1)}
          {numeric('Text vertical offset (px)', 'offsetY', -500, 500, 1)}
          {lineKey && !smt && (
            <>
              <label className="flex min-h-10 items-center justify-between gap-3 text-[11px] text-muted-foreground">
                <TerminalText label={'Override shared text distance'} />
                <ControlInput
                  type="checkbox"
                  aria-label="Override text distance"
                  checked={current.offsetPx !== null}
                  onChange={(e) => patch({ offsetPx: e.target.checked ? 0 : null })}
                  className="h-3.5 w-3.5 accent-primary"
                />
              </label>
              {current.offsetPx !== null && (
                <div className="flex min-h-10 items-center justify-between text-[11px] text-muted-foreground">
                  <span>
                    <TerminalText label={'Text distance (px)'} />
                    <span className="block text-[10px]">
                      <TerminalText label={'Positive up · negative down'} />
                    </span>
                  </span>
                  <IctNumberField
                    label="Text distance (px)"
                    value={current.offsetPx}
                    min={-500}
                    max={500}
                    step={0.5}
                    onChange={(offsetPx) => patch({ offsetPx })}
                  />
                </div>
              )}
            </>
          )}
          <label className="flex min-h-10 items-center justify-between text-[11px] text-muted-foreground">
            <TerminalText label={'Show text labels'} />
            <ControlInput
              type="checkbox"
              aria-label="Show text labels"
              checked={current.showText}
              onChange={(e) => patch({ showText: e.target.checked })}
              className="h-3.5 w-3.5 accent-primary"
            />
          </label>
        </>
      )}
    </section>
  );
}
