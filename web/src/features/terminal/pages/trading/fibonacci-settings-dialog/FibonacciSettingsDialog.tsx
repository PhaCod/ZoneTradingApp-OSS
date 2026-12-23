import '../drawing-settings-controls/drawing-settings-controls.css';
import { Download, RotateCcw, Save, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import {
  ControlButton,
  ControlInput,
  ControlTextArea,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import { useDragOffset } from '../../../hooks/useDragOffset.ts';
import {
  exportFibConfig,
  FIB_PRESETS,
  fibPreset,
  getFibSettings,
  importFibConfig,
  MAX_FIB_LEVELS,
} from '../../../lib/chart-plugins/drawing-tools/fibonacci.ts';
import type {
  FibLevel,
  FibSettings,
} from '../../../lib/chart-plugins/drawing-tools/fibonacci.ts';
import { createUuid } from '../../../lib/createUuid.ts';
import { cn } from '../../../lib/utils.ts';
import {
  DRAWING_CONTROL as CHART_CONTROL,
  DRAWING_ICON_CONTROL as CHART_ICON_CONTROL,
} from '../drawing-settings-controls/styles.ts';
import { TF_INTERVAL_MS } from '../constants.ts';
import type { DrawingLine, Timeframe } from '../constants.ts';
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
import { inputClass, tabs } from './styles.ts';
import type { Tab } from './styles.ts';
import { FibonacciLevelsTab } from './fibonacci-levels-tab/FibonacciLevelsTab.tsx';
import { FibonacciStyleTab } from './fibonacci-style-tab/FibonacciStyleTab.tsx';
import { FibonacciLabelsTab } from './fibonacci-labels-tab/FibonacciLabelsTab.tsx';

export function FibonacciSettingsDialog({
  drawing,
  currentTf,
  onUpdate,
  onRemove,
  onClose,
}: {
  drawing: DrawingLine;
  currentTf: string;
  onUpdate: (d: DrawingLine) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const text = useTerminalText();
  const [tab, setTab] = useState<Tab>('Levels');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [bulk, setBulk] = useState('');
  const [json, setJson] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [templates, setTemplates] = useState(() => getTemplates(drawing.type));
  const drag = useDragOffset();
  const settings = getFibSettings(drawing);
  const patch = (p: Partial<DrawingLine>) => onUpdate({ ...drawing, ...p });
  const config = (p: Partial<FibSettings>) => {
    const next = { ...settings, ...p };
    patch({ fibSettings: next, fibLevels: next.levels.map((l) => l.value) });
  };
  const levelPatch = (id: string, p: Partial<FibLevel>) =>
    config({
      levels: settings.levels.map((l) => (l.id === id ? { ...l, ...p } : l)),
    });
  const price = (value: number) =>
    settings.pricePrecision < 0
      ? Number(value.toPrecision(10)).toString()
      : value.toFixed(settings.pricePrecision);
  const status = (message: string) => {
    setMessage(text(message));
    setError('');
  };
  const attempt = (fn: () => void) => {
    try {
      fn();
    } catch (e) {
      setError(text(e instanceof Error ? e.message : 'Invalid configuration.'));
      setMessage('');
    }
  };
  const reset = () => {
    const defaults = getFibSettings({
      ...drawing,
      fibSettings: undefined,
      fibLevels: undefined,
    });
    patch({
      width: 1,
      lineStyle: 'solid',
      opacity: 1,
      fibSettings: defaults,
      fibLevels: defaults.levels.map((l) => l.value),
    });
    setExpanded(null);
    status('Configuration reset. Anchors are unchanged.');
  };
  const add = () => {
    if (settings.levels.length >= MAX_FIB_LEVELS) {
      return;
    }
    const last = settings.levels.at(-1)?.value ?? 0;
    config({
      levels: [
        ...settings.levels,
        {
          id: createUuid(),
          value: Number((last + 0.1).toFixed(6)),
          enabled: true,
          colorMode: 'inherit',
        },
      ],
    });
  };
  const dateText = (time?: number) => {
    if (time === undefined || !Number.isFinite(time)) {
      return '';
    }
    const date = new Date(time * 1000);

    return Number.isFinite(date.getTime())
      ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
          .toISOString()
          .slice(0, 19)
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
            className="drawing-settings-dialog drawing-settings-dialog--fibonacci"
          >
            <header
              onPointerDown={drag.onPointerDown}
              className="drawing-settings__header"
            >
              <div>
                <Dialog.Title className="drawing-settings__title">
                  {text(
                    drawing.type === 'fibextension' ? 'Fib Extension' : 'Fib Retracement',
                  )}
                </Dialog.Title>
                <Dialog.Description className="drawing-settings__subtitle">
                  {settings.levels.filter((l) => l.enabled).length} /{' '}
                  {settings.levels.length}{' '}
                  {text('levels · Changes apply to the chart as you edit')}
                </Dialog.Description>
              </div>
              <Dialog.Close
                aria-label={text('Close Fibonacci settings')}
                className={CHART_ICON_CONTROL}
              >
                <X className="h-4 w-4" />
              </Dialog.Close>
            </header>
            <DrawingSettingsTabList
              label="Fibonacci settings sections"
              tabs={tabs}
              value={tab}
              onChange={setTab}
            />
            <div
              role="tabpanel"
              aria-label={text(tab)}
              className="drawing-settings__body"
            >
              <DrawingSettingsTabHeading tab={tab} />
              {settings.scale === 'log' &&
                (drawing.price <= 0 ||
                  (drawing.price2 ?? 0) <= 0 ||
                  (drawing.type === 'fibextension' &&
                    drawing.price3 != null &&
                    drawing.price3 <= 0)) && (
                  <p
                    role="alert"
                    className="mb-3 rounded border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-500"
                  >
                    {text(
                      'Logarithmic levels need positive anchor prices. Edit Coordinates or use linear calculation.',
                    )}
                  </p>
                )}
              {tab === 'Levels' && (
                <FibonacciLevelsTab
                  text={text}
                  search={search}
                  setSearch={setSearch}
                  config={config}
                  settings={settings}
                  add={add}
                  drawing={drawing}
                  price={price}
                  expanded={expanded}
                  setExpanded={setExpanded}
                  levelPatch={levelPatch}
                  bulk={bulk}
                  setBulk={setBulk}
                  attempt={attempt}
                  status={status}
                />
              )}
              {tab === 'Style' && (
                <FibonacciStyleTab
                  settings={settings}
                  config={config}
                  drawing={drawing}
                  patch={patch}
                />
              )}
              {tab === 'Labels' && (
                <FibonacciLabelsTab
                  settings={settings}
                  config={config}
                  text={text}
                  drawing={drawing}
                  patch={patch}
                />
              )}
              {tab === 'Coordinates' && (
                <>
                  {drawing.type === 'fibextension' && (
                    <p className="mb-3 text-[11px] text-muted-foreground">
                      <TerminalText
                        label={
                          'Anchors 1–2 measure the swing. Anchor 3 sets the origin of the projected levels.'
                        }
                      />
                    </p>
                  )}
                  {(drawing.type === 'fibextension' && drawing.price3 != null
                    ? ([1, 2, 3] as const)
                    : ([1, 2] as const)
                  ).map((anchor) => {
                    const priceKey =
                      anchor === 1 ? 'price' : anchor === 2 ? 'price2' : 'price3';
                    const timeKey =
                      anchor === 1 ? 'time' : anchor === 2 ? 'time2' : 'time3';

                    return (
                      <Section
                        key={anchor}
                        title={`Anchor ${anchor}`}
                      >
                        <Row label="Price">
                          <NumberField
                            label={`Anchor ${anchor} price`}
                            value={drawing[priceKey] ?? drawing.price}
                            onChange={(value) => patch({ [priceKey]: value })}
                            className="w-40"
                          />
                        </Row>
                        <Row label="Time (your local time)">
                          <ControlInput
                            type="datetime-local"
                            step={1}
                            aria-label={text(`Anchor ${anchor} date and time`)}
                            value={dateText(drawing[timeKey])}
                            onChange={(e) => {
                              const value = new Date(e.target.value).getTime() / 1000;
                              if (Number.isFinite(value)) {
                                patch({ [timeKey]: value });
                              }
                            }}
                            className={cn(inputClass, 'w-52')}
                          />
                        </Row>
                        <Row label="Unix time (seconds)">
                          <NumberField
                            label={`Anchor ${anchor} Unix time`}
                            value={drawing[timeKey] ?? 0}
                            onChange={(value) => patch({ [timeKey]: value })}
                            className="w-40"
                          />
                        </Row>
                      </Section>
                    );
                  })}
                  {drawing.type === 'fibextension' && drawing.price3 == null && (
                    <div className="mb-4 rounded border border-border p-3">
                      <p className="mb-2 text-[11px] text-muted-foreground">
                        <TerminalText
                          label={
                            'This drawing uses the older two-anchor calculation. Add a third anchor to switch to swing projection.'
                          }
                        />
                      </p>
                      <ControlButton
                        type="button"
                        className={CHART_CONTROL}
                        onClick={() =>
                          patch({
                            price3: drawing.price2 ?? drawing.price,
                            time3:
                              (drawing.time2 ?? drawing.time ?? Date.now() / 1000) +
                              (15 * (TF_INTERVAL_MS[currentTf as Timeframe] ?? 60_000)) /
                                1000,
                          })
                        }
                      >
                        <TerminalText label={'Enable 3-point extension'} />
                      </ControlButton>
                    </div>
                  )}
                  <ControlButton
                    type="button"
                    className={cn(CHART_CONTROL, 'border border-border')}
                    onClick={() =>
                      patch({
                        price: drawing.price2 ?? drawing.price,
                        price2: drawing.price,
                        time: drawing.time2,
                        time2: drawing.time,
                      })
                    }
                  >
                    <TerminalText label={'Swap anchors'} />
                  </ControlButton>
                </>
              )}
              {tab === 'Visibility' && (
                <DrawingVisibilitySettings
                  drawing={drawing}
                  currentTf={currentTf}
                  onChange={patch}
                />
              )}
              {tab === 'Presets' && (
                <>
                  <Section title="Built-in styles">
                    <div className="grid grid-cols-1 gap-2 py-2 sm:grid-cols-2">
                      {FIB_PRESETS.map((preset) => (
                        <ControlButton
                          type="button"
                          key={preset.id}
                          aria-label={`${text('Apply')} ${text(preset.name)} ${text('preset')}`}
                          onClick={() => {
                            patch(fibPreset(preset.id, drawing));
                            setExpanded(null);
                            setMessage(`${text('Applied')} ${text(preset.name)}.`);
                          }}
                          className="rounded border border-border p-3 text-left hover:border-primary/50 hover:bg-secondary flex h-auto min-h-0 w-full min-w-0 flex-col items-stretch justify-start gap-0 whitespace-normal"
                        >
                          <span className="flex items-center justify-between gap-3 text-[11px] font-medium">
                            {text(preset.name)}
                            <span className="flex gap-0.5">
                              {preset.palette.map((color, i) => (
                                <span
                                  key={i}
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: color }}
                                />
                              ))}
                            </span>
                          </span>
                          <span className="mt-1 block text-[11px] text-muted-foreground">
                            {text(preset.description)}
                          </span>
                        </ControlButton>
                      ))}
                    </div>
                  </Section>
                  <Section title="Your style templates">
                    <div className="flex gap-2 py-2">
                      <ControlInput
                        aria-label={text('Fibonacci template name')}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder={text('Name this style…')}
                        className={cn(inputClass, 'flex-1')}
                      />
                      <ControlButton
                        type="button"
                        disabled={!name.trim()}
                        className={cn(CHART_CONTROL, 'disabled:opacity-40')}
                        onClick={() => {
                          saveTemplate(name.trim(), drawing);
                          setTemplates(getTemplates(drawing.type));
                          setMessage(`${text('Saved')} ${name.trim()}.`);
                          setName('');
                        }}
                      >
                        <Save className="h-3.5 w-3.5" />
                        {text('Save style')}
                      </ControlButton>
                    </div>
                    {templates
                      .filter((t) => t.style.fibSettings || t.style.fibLevels)
                      .map((t) => (
                        <div
                          key={t.name}
                          className="flex items-center justify-between border-b border-border/40 py-1.5 text-[11px]"
                        >
                          <span>{t.name}</span>
                          <div className="flex gap-1">
                            <ControlButton
                              type="button"
                              className={CHART_CONTROL}
                              onClick={() => {
                                patch(drawingTemplatePatch(drawing, t.style));
                                setMessage(`${text('Applied')} ${t.name}.`);
                              }}
                            >
                              {text('Apply')}
                            </ControlButton>
                            <ControlButton
                              type="button"
                              aria-label={`${text('Delete')} ${t.name} ${text('template')}`}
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
                  <Section title="Import & export">
                    <p className="py-2 text-[11px] text-muted-foreground">
                      {text(
                        "Share the complete style, including every level and band. Importing keeps this drawing's anchors.",
                      )}
                    </p>
                    <ControlTextArea
                      aria-label={text('Fibonacci configuration JSON')}
                      value={json}
                      onChange={(e) => setJson(e.target.value)}
                      rows={5}
                      placeholder={text('Paste an exported Fibonacci configuration…')}
                      className={cn(
                        inputClass,
                        'h-auto w-full resize-y py-2 font-mono text-[11px]',
                      )}
                    />
                    <div className="mt-2 flex flex-wrap gap-2">
                      <ControlButton
                        type="button"
                        className={CHART_CONTROL}
                        onClick={() => {
                          setJson(exportFibConfig(drawing));
                          status('Configuration ready to copy or download.');
                        }}
                      >
                        {text('Export JSON')}
                      </ControlButton>
                      <ControlButton
                        type="button"
                        className={CHART_CONTROL}
                        onClick={() =>
                          attempt(() => {
                            patch(importFibConfig(json, drawing));
                            setExpanded(null);
                            status('Configuration imported.');
                          })
                        }
                      >
                        {text('Import JSON')}
                      </ControlButton>
                      <ControlButton
                        type="button"
                        className={CHART_CONTROL}
                        onClick={() => {
                          const url = URL.createObjectURL(
                            new Blob([exportFibConfig(drawing)], {
                              type: 'application/json',
                            }),
                          );
                          const link = document.createElement('a');
                          link.href = url;
                          link.download = 'fibonacci-style.json';
                          link.click();
                          setTimeout(() => URL.revokeObjectURL(url), 1000);
                        }}
                      >
                        <Download className="h-3.5 w-3.5" />
                        {text('Download')}
                      </ControlButton>
                    </div>
                  </Section>
                </>
              )}
              {error && (
                <p
                  role="alert"
                  className="mt-3 rounded border border-destructive/40 p-2 text-[11px] text-destructive"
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
            <footer className="drawing-settings__footer">
              <div className="drawing-settings__footer-group">
                <ControlButton
                  type="button"
                  aria-label={text('Reset Fibonacci configuration')}
                  className={CHART_CONTROL}
                  onClick={reset}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{text('Reset configuration')}</span>
                </ControlButton>
                <ControlButton
                  type="button"
                  className={CHART_CONTROL}
                  onClick={() => {
                    setTypeDefault(drawing.type, drawing);
                    status('Saved as the default for new Fibonacci drawings.');
                  }}
                >
                  <Save className="h-3.5 w-3.5" />
                  {text('Set as default')}
                </ControlButton>
              </div>
              <div className="drawing-settings__footer-group">
                <ControlButton
                  type="button"
                  aria-label={text('Delete Fibonacci drawing')}
                  className={cn(CHART_ICON_CONTROL, 'drawing-settings__danger')}
                  onClick={() => {
                    onRemove();
                    onClose();
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </ControlButton>
                <Dialog.Close className="drawing-settings__done">
                  {text('Done')}
                </Dialog.Close>
              </div>
            </footer>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
