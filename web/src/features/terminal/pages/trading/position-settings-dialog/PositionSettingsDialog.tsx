import '../drawing-settings-controls/drawing-settings-controls.css';
import {
  ArrowDownRight,
  ArrowUpRight,
  Download,
  RotateCcw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { useState } from 'react';
import {
  ControlButton,
  ControlInput,
  ControlTextArea,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import { useDragOffset } from '../../../hooks/useDragOffset.ts';
import {
  positionMetrics,
  updatePosition,
} from '../../../lib/chart-plugins/drawing-tools/position.ts';
import {
  exportPositionStyle,
  getPositionSettings,
  importPositionStyle,
  POSITION_PRESETS,
  positionPreset,
} from '../../../lib/chart-plugins/drawing-tools/positionSettings.ts';
import type { PositionSettings } from '../../../lib/chart-plugins/drawing-tools/positionSettings.ts';
import { cn } from '../../../lib/utils.ts';
import {
  DRAWING_CONTROL as CHART_CONTROL,
  DRAWING_ICON_CONTROL as CHART_ICON_CONTROL,
} from '../drawing-settings-controls/styles.ts';
import type { DrawingLine } from '../constants.ts';
import {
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
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import { NumberField } from './number-field/NumberField.tsx';
import { Row } from './row/Row.tsx';
import { Section } from './section/Section.tsx';
import { Select } from './select/Select.tsx';
import { PositionSummary } from './position-summary/PositionSummary.tsx';
import { input, tabs } from './styles.ts';
import { PositionInputsTab } from './position-inputs-tab/PositionInputsTab.tsx';
import { PositionStyleTab } from './position-style-tab/PositionStyleTab.tsx';
import { PositionLabelsTab } from './position-labels-tab/PositionLabelsTab.tsx';

export function PositionSettingsDialog({
  drawing,
  accountEquity = 0,
  accentColor = '#089981',
  currentTf,
  onUpdate,
  onRemove,
  onClose,
}: {
  drawing: DrawingLine;
  accountEquity?: number;
  accentColor?: string;
  currentTf: string;
  onUpdate: (d: DrawingLine) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const text = useTerminalText();
  const [tab, setTab] = useState<(typeof tabs)[number]>('Inputs');
  const [name, setName] = useState('');
  const [json, setJson] = useState('');
  const [templates, setTemplates] = useState(() => getTemplates(drawing.type));
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const drag = useDragOffset();
  const s = getPositionSettings(drawing, accentColor);
  const m = positionMetrics(drawing, accountEquity);
  const priceDecimals =
    drawing.pricePrecision ??
    Math.min(
      12,
      (drawing.tickSize ?? 0.01).toFixed(12).replace(/0+$/, '').split('.')[1]?.length ??
        0,
    );
  const isLong = drawing.side !== 'short';
  const sign = isLong ? 1 : -1;
  const profit = drawing.profitColor ?? accentColor;
  const loss = drawing.lossColor ?? '#f23645';
  const patch = (p: Partial<DrawingLine>) => onUpdate(updatePosition(drawing, p));
  const config = (p: Partial<PositionSettings>) =>
    patch({
      positionSettings: { ...s, ...p },
      ...(p.statsVisibility ? { showPositionStats: p.statsVisibility !== 'off' } : {}),
    });
  const status = (value: string) => {
    setMessage(text(value));
    setError('');
  };
  const attempt = (fn: () => void) => {
    try {
      fn();
    } catch (e) {
      setError(text(e instanceof Error ? e.message : 'Invalid style.'));
      setMessage('');
    }
  };
  const ratio = (value: number) =>
    patch({
      rewardRiskRatio: value,
      targetPrice: drawing.price + sign * m.stopDistance * value,
    });
  const dateText = (time?: number) => {
    if (time == null || !Number.isFinite(time)) {
      return '';
    }
    const date = new Date(time * 1000);

    return Number.isFinite(date.getTime())
      ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
          .toISOString()
          .slice(0, 19)
      : '';
  };
  const rangeField = (kind: 'stop' | 'target') => {
    const target = kind === 'target';
    const title = target ? 'Take profit' : 'Stop loss';
    const mode = target ? (drawing.targetMode ?? 'price') : (drawing.stopMode ?? 'price');
    const price = target
      ? (drawing.targetPrice ?? drawing.price)
      : (drawing.stopPrice ?? drawing.price);
    const distance = Math.abs(price - drawing.price);
    const tick = Math.max(drawing.tickSize ?? 0.01, Number.EPSILON);
    const value =
      mode === 'ticks'
        ? distance / tick
        : mode === 'percent'
          ? (distance / Math.max(Math.abs(drawing.price), Number.EPSILON)) * 100
          : price;

    return (
      <div
        className="rounded border border-border border-l-2 p-3"
        style={{ borderLeftColor: target ? profit : loss }}
      >
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-medium">{title}</span>
          <Select
            label={`${title} unit`}
            value={mode}
            options={['price', 'ticks', 'percent']}
            onChange={(value) =>
              patch(
                target
                  ? { targetMode: value as DrawingLine['targetMode'] }
                  : { stopMode: value as DrawingLine['stopMode'] },
              )
            }
          />
        </div>
        <NumberField
          label={title}
          value={value}
          decimals={mode === 'price' ? priceDecimals : undefined}
          min={mode === 'price' ? -Number.MAX_VALUE : 0}
          onChange={(n) => {
            const next =
              mode === 'price'
                ? n
                : drawing.price +
                  (target ? sign : -sign) *
                    n *
                    (mode === 'ticks' ? tick : Math.abs(drawing.price) / 100);
            patch(target ? { targetPrice: next } : { stopPrice: next });
          }}
          className="w-full text-[13px]"
        />
        <div className="mt-2 flex justify-between text-[11px] text-muted-foreground">
          <span>
            {distance.toPrecision(4)} <TerminalText label={'price units'} />
          </span>
          <span>
            {mode === 'price'
              ? `${((distance / Math.max(Math.abs(drawing.price), Number.EPSILON)) * 100).toFixed(2)}%`
              : `Price ${Number(price.toPrecision(10))}`}
          </span>
        </div>
      </div>
    );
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
            className="drawing-settings-dialog drawing-settings-dialog--position"
          >
            <header
              onPointerDown={drag.onPointerDown}
              className="drawing-settings__header"
            >
              <div className="drawing-settings__title-row">
                <span
                  className="drawing-settings__title-badge"
                  style={{ color: isLong ? profit : loss }}
                >
                  {isLong ? (
                    <ArrowUpRight aria-hidden="true" />
                  ) : (
                    <ArrowDownRight aria-hidden="true" />
                  )}
                </span>
                <div>
                  <Dialog.Title className="drawing-settings__title">
                    {text(isLong ? 'Long Position' : 'Short Position')}
                  </Dialog.Title>
                  <Dialog.Description className="drawing-settings__subtitle">
                    {text('Risk, reward and appearance · Updates apply as you edit')}
                  </Dialog.Description>
                </div>
              </div>
              <Dialog.Close
                aria-label={text('Close position settings')}
                className={CHART_ICON_CONTROL}
              >
                <X className="h-4 w-4" />
              </Dialog.Close>
            </header>
            <DrawingSettingsTabList
              label="Position settings sections"
              tabs={tabs}
              value={tab}
              onChange={setTab}
            />
            <div className="drawing-settings__main">
              <div
                role="tabpanel"
                aria-label={text(tab)}
                className="drawing-settings__body"
              >
                <DrawingSettingsTabHeading tab={tab} />
                {tab === 'Inputs' && (
                  <PositionInputsTab
                    text={text}
                    drawing={drawing}
                    patch={patch}
                    isLong={isLong}
                    priceDecimals={priceDecimals}
                    rangeField={rangeField}
                    m={m}
                    ratio={ratio}
                  />
                )}
                {tab === 'Style' && (
                  <PositionStyleTab
                    profit={profit}
                    patch={patch}
                    loss={loss}
                    s={s}
                    config={config}
                    drawing={drawing}
                  />
                )}
                {tab === 'Labels' && (
                  <PositionLabelsTab
                    drawing={drawing}
                    patch={patch}
                    s={s}
                    config={config}
                    text={text}
                  />
                )}
                {tab === 'Coordinates' && (
                  <>
                    <Section title="Exact prices">
                      <Row label="Entry">
                        <NumberField
                          label="Position entry price"
                          value={drawing.price}
                          onChange={(price) => patch({ price })}
                          className="w-40"
                        />
                      </Row>
                      <Row label="Target">
                        <NumberField
                          label="Position target price"
                          value={drawing.targetPrice ?? drawing.price}
                          onChange={(targetPrice) => patch({ targetPrice })}
                          className="w-40"
                        />
                      </Row>
                      <Row label="Stop">
                        <NumberField
                          label="Position stop price"
                          value={drawing.stopPrice ?? drawing.price}
                          onChange={(stopPrice) => patch({ stopPrice })}
                          className="w-40"
                        />
                      </Row>
                      <Row label="Price decimal places">
                        <Select
                          label="Position price precision"
                          value={
                            drawing.pricePrecision == null
                              ? 'symbol'
                              : String(drawing.pricePrecision)
                          }
                          options={[
                            'symbol',
                            '0',
                            '1',
                            '2',
                            '3',
                            '4',
                            '5',
                            '6',
                            '8',
                            '10',
                            '12',
                          ]}
                          onChange={(value) =>
                            patch({
                              pricePrecision:
                                value === 'symbol' ? undefined : Number(value),
                            })
                          }
                        />
                      </Row>
                    </Section>
                    <Section title="Time range">
                      {(
                        [
                          ['Start', 'time'],
                          ['End', 'time2'],
                        ] as const
                      ).map(([label, key]) => (
                        <div key={key}>
                          <Row label={`${label} time (local)`}>
                            <ControlInput
                              type="datetime-local"
                              step={1}
                              aria-label={`${text('Position')} ${text(label.toLowerCase())} ${text('time')}`}
                              value={dateText(drawing[key])}
                              onChange={(e) => {
                                const t = new Date(e.target.value).getTime() / 1000;
                                if (Number.isFinite(t)) {
                                  patch({ [key]: t });
                                }
                              }}
                              className={cn(input, 'w-48')}
                            />
                          </Row>
                          <Row label="Unix time (seconds)">
                            <NumberField
                              label={`Position ${label.toLowerCase()} Unix time`}
                              value={drawing[key] ?? 0}
                              onChange={(t) => patch({ [key]: t })}
                              className="w-40"
                            />
                          </Row>
                        </div>
                      ))}
                    </Section>
                  </>
                )}
                {tab === 'Visibility' && (
                  <>
                    <DrawingVisibilitySettings
                      drawing={drawing}
                      currentTf={currentTf}
                      onChange={patch}
                    />
                    <Section title="Price scale">
                      <Row label="Price axis labels">
                        <Select
                          label="Position price axis labels"
                          value={s.axisLabels}
                          options={['off', 'selected', 'always']}
                          onChange={(axisLabels) =>
                            config({
                              axisLabels: axisLabels as PositionSettings['axisLabels'],
                            })
                          }
                        />
                      </Row>
                    </Section>
                  </>
                )}
                {tab === 'Presets' && (
                  <>
                    <Section title="Built-in styles">
                      <div className="grid gap-2 py-2 sm:grid-cols-2">
                        {POSITION_PRESETS.map((p) => (
                          <ControlButton
                            key={p.id}
                            type="button"
                            aria-label={`${text('Apply')} ${text(p.label)} ${text('position preset')}`}
                            onClick={() => {
                              patch(positionPreset(p.id, drawing));
                              setMessage(`${text('Applied')} ${text(p.label)}.`);
                            }}
                            className="rounded border border-border p-3 text-left hover:border-primary/50 hover:bg-secondary flex h-auto min-h-0 w-full min-w-0 flex-col items-stretch justify-start gap-0 whitespace-normal"
                          >
                            <span className="flex items-center justify-between text-[11px] font-medium">
                              {text(p.label)}
                              <span className="flex gap-1">
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: p.profit }}
                                />
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: p.loss }}
                                />
                              </span>
                            </span>
                            <span className="mt-1 block text-[11px] leading-4 text-muted-foreground">
                              {text(p.description)}
                            </span>
                          </ControlButton>
                        ))}
                      </div>
                    </Section>
                    <Section title="Your position styles">
                      <div className="flex gap-2 py-2">
                        <ControlInput
                          aria-label={text('Position style name')}
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          placeholder={text('Name this style…')}
                          className={cn(input, 'flex-1')}
                        />
                        <ControlButton
                          type="button"
                          disabled={!name.trim()}
                          className={CHART_CONTROL}
                          onClick={() => {
                            saveTemplate(name.trim(), drawing);
                            setTemplates(getTemplates(drawing.type));
                            status(`Saved ${name.trim()}.`);
                            setName('');
                          }}
                        >
                          <Save className="h-3.5 w-3.5" />
                          <TerminalText label={'Save'} />
                        </ControlButton>
                      </div>
                      {templates
                        .filter(
                          (t) =>
                            t.style.positionSettings ||
                            t.style.profitColor ||
                            t.style.lossColor,
                        )
                        .map((t) => (
                          <div
                            key={t.name}
                            className="flex items-center justify-between border-b border-border/40 py-1 text-[11px]"
                          >
                            <span>{t.name}</span>
                            <div className="flex gap-1">
                              <ControlButton
                                type="button"
                                aria-label={`${text('Apply')} ${t.name} ${text('position style')}`}
                                className={CHART_CONTROL}
                                onClick={() => {
                                  patch(
                                    drawingTemplatePatch(drawing, t.style, accentColor),
                                  );
                                  status(`Applied ${t.name}.`);
                                }}
                              >
                                <TerminalText label={'Apply'} />
                              </ControlButton>
                              <ControlButton
                                type="button"
                                aria-label={`${text('Delete')} ${t.name} ${text('position style')}`}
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
                    </Section>
                    <Section title="Share a style">
                      <p className="py-2 text-[11px] text-muted-foreground">
                        <TerminalText
                          label={
                            'Style files include appearance only. Account size, risk inputs, prices and time anchors stay with this drawing.'
                          }
                        />
                      </p>
                      <ControlTextArea
                        aria-label={text('Position style JSON')}
                        rows={5}
                        value={json}
                        onChange={(e) => setJson(e.target.value)}
                        placeholder={text('Paste an exported position style…')}
                        className={cn(input, 'h-auto w-full py-2 font-mono text-[11px]')}
                      />
                      <div className="mt-2 flex flex-wrap gap-1">
                        <ControlButton
                          type="button"
                          className={CHART_CONTROL}
                          onClick={() => {
                            setJson(exportPositionStyle(drawing));
                            status('Style ready to copy or download.');
                          }}
                        >
                          <TerminalText label={'Export JSON'} />
                        </ControlButton>
                        <ControlButton
                          type="button"
                          className={CHART_CONTROL}
                          onClick={() =>
                            attempt(() => {
                              patch(importPositionStyle(json, drawing));
                              status('Position style imported.');
                            })
                          }
                        >
                          <TerminalText label={'Import JSON'} />
                        </ControlButton>
                        <ControlButton
                          type="button"
                          className={CHART_CONTROL}
                          onClick={() => {
                            const url = URL.createObjectURL(
                              new Blob([exportPositionStyle(drawing)], {
                                type: 'application/json',
                              }),
                            );
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = 'position-style.json';
                            a.click();
                            setTimeout(() => URL.revokeObjectURL(url), 1000);
                          }}
                        >
                          <Download className="h-3.5 w-3.5" />
                          <TerminalText label={'Download'} />
                        </ControlButton>
                      </div>
                    </Section>
                  </>
                )}
                {error && (
                  <p
                    role="alert"
                    className="mt-3 rounded border border-destructive/30 p-2 text-[11px] text-destructive"
                  >
                    {text(error)}
                  </p>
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
              <PositionSummary
                drawing={drawing}
                metrics={m}
                settings={s}
                profit={profit}
                loss={loss}
              />
            </div>
            <footer className="drawing-settings__footer">
              <div className="drawing-settings__footer-group">
                <ControlButton
                  type="button"
                  aria-label={text('Reset position style')}
                  className={CHART_CONTROL}
                  onClick={() => {
                    const clean = getPositionSettings({
                      type: 'position',
                      side: drawing.side,
                    } as DrawingLine);
                    const reset = positionPreset('classic', {
                      ...drawing,
                      positionSettings: clean,
                    });
                    patch({
                      ...reset,
                      positionSettings: {
                        ...clean,
                        ...reset.positionSettings!,
                        restrictTimeframes: s.restrictTimeframes,
                        timeframes: s.timeframes,
                        statsVisibility: 'selected',
                        statsFormat: 'full',
                        labelPosition: 'center',
                        labelOffsetX: 0,
                        labelOffsetY: 0,
                        fontSize: 11,
                        fontFamily: 'Arial',
                        textColor: '#ffffff',
                        labelBackground: true,
                        bold: false,
                      },
                    });
                    status('Position style reset. Prices and risk inputs are unchanged.');
                  }}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{text('Reset style')}</span>
                </ControlButton>
                <ControlButton
                  type="button"
                  className={CHART_CONTROL}
                  onClick={() => {
                    setTypeDefault('position', drawing);
                    status('Saved as the style for new Long and Short drawings.');
                  }}
                >
                  <Save className="h-3.5 w-3.5" />
                  <TerminalText label={'Set as default'} />
                </ControlButton>
              </div>
              <div className="drawing-settings__footer-group">
                <ControlButton
                  type="button"
                  aria-label={text('Delete position drawing')}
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
