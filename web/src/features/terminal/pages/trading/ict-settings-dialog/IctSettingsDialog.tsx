import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { IndicatorSettingsFrame } from '../../../components/indicator-settings-frame/IndicatorSettingsFrame.tsx';
import {
  ICT_STYLE_GROUPS,
  normalizeIctAppearance,
  type IctStyleGroup,
} from '../../../lib/ict/appearance.ts';
import { ICT_INPUTS } from '../../../lib/ict/inputs.ts';
import { IctInputControl } from '../ict-input-control/IctInputControl.tsx';
import './ict-settings-dialog.css';
import {
  ICT_DEFAULT_INPUTS,
  ICT_GROUPS,
  expandedIctInput,
  type IctInput,
  type IctSettings,
  type IctValue,
} from '../../../lib/ict/settings.ts';
import {
  isIctInputAppearance,
  isIctUniqueStyleInput,
} from '../../../lib/ict/settingsSections.ts';
import { cn } from '../../../lib/utils.ts';
import { IndicatorVisibility } from '../../../../indicators/components/indicator-visibility/IndicatorVisibility.tsx';
import { IctAppearanceEditor } from '../ict-appearance-editor/IctAppearanceEditor.tsx';
import { IctLineTable } from '../ict-line-table/IctLineTable.tsx';
import { ReplayDropdown } from '../replay-dropdown/ReplayDropdown.tsx';
import type { SearchableSymbol } from '../symbol-search-dialog/SymbolSearchDialog.tsx';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import { Tooltip } from '../../../../../shared/ui/tooltip/Tooltip.tsx';

export function IctSettingsDialog({
  open,
  onClose,
  settings,
  update,
  symbols,
  initialTab = 'lines',
  title = 'ICT',
  inputGroups = ICT_GROUPS,
  lineKeys,
  styleGroups = ICT_STYLE_GROUPS,
  inputAllowed,
  timeframe,
}: {
  open: boolean;
  onClose: () => void;
  settings: IctSettings;
  update: (patch: Partial<IctSettings>) => void;
  symbols: readonly (string | SearchableSymbol)[];
  initialTab?: 'lines' | 'inputs' | 'style' | 'visibility';
  title?: string;
  inputGroups?: readonly string[];
  lineKeys?: readonly string[];
  styleGroups?: readonly IctStyleGroup[];
  inputAllowed?: (key: string) => boolean;
  timeframe?: string;
}) {
  const [tab, setTab] = useState<string>(initialTab);
  const [group, setGroup] = useState<string>(inputGroups[0] ?? ICT_GROUPS[0]!);
  const [search, setSearch] = useState('');
  const [styleGroup, setStyleGroup] = useState<IctStyleGroup>('All');
  const brokerSymbols = useMemo(
    () =>
      symbols.map((symbol) => (typeof symbol === 'string' ? { name: symbol } : symbol)),
    [symbols],
  );
  const fields = (ICT_INPUTS as readonly IctInput[])
    .map(expandedIctInput)
    .filter(
      (item) =>
        inputGroups.includes(item.group) && (!inputAllowed || inputAllowed(item.key)),
    )
    .filter((item) =>
      tab === 'style'
        ? isIctUniqueStyleInput(item) &&
          (styleGroup === 'All' || styleGroup === 'Sessions')
        : !isIctInputAppearance(item) &&
          (search
            ? `${item.label} ${item.key} ${item.group}`
                .toLowerCase()
                .includes(search.toLowerCase())
            : item.group === group),
    );
  const setInput = (item: IctInput, value: IctValue) =>
    update({ inputs: { ...settings.inputs, [item.key]: value } });
  const reset = () => {
    if (tab === 'lines') {
      update({ appearance: { ...settings.appearance, lines: {} } });
    } else if (tab === 'visibility') {
      update({ visible: true, timeframes: [] });
    } else {
      const inputs = { ...settings.inputs };
      const resetFields =
        tab === 'style'
          ? (ICT_INPUTS as readonly IctInput[])
              .map(expandedIctInput)
              .filter(isIctInputAppearance)
          : fields;
      for (const item of resetFields) {
        inputs[item.key] = ICT_DEFAULT_INPUTS[item.key];
      }
      update({
        inputs,
        ...(tab === 'style'
          ? {
              appearance: {
                ...normalizeIctAppearance(null),
                lines: settings.appearance.lines,
                mergeLiquidity: settings.appearance.mergeLiquidity,
              },
            }
          : {}),
      });
    }
  };

  return (
    <IndicatorSettingsFrame
      open={open}
      title={title}
      closeLabel="Close ICT settings"
      onClose={onClose}
      onReset={reset}
      resetLabel={tab === 'inputs' ? 'Reset group' : 'Reset tab'}
      className={cn('ict-settings-dialog', lineKeys && 'ict-settings-dialog--module')}
    >
      <div
        role="tablist"
        aria-label="ICT settings tabs"
        className="ict-settings-dialog__tabs"
      >
        {['lines', 'inputs', 'style', 'visibility']
          .filter(
            (name) =>
              (name !== 'lines' || !lineKeys || lineKeys.length > 0) &&
              (name !== 'style' || styleGroups.length > 0),
          )
          .map((name) => (
            <ControlButton
              type="button"
              key={name}
              role="tab"
              aria-selected={tab === name}
              onClick={() => {
                setTab(name);
                setSearch('');
              }}
              className={cn(
                'indicator-settings__tab capitalize outline-none',
                tab === name
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
              )}
            >
              {name}
            </ControlButton>
          ))}
      </div>
      {tab === 'lines' ? (
        <IctLineTable
          lineKeys={lineKeys}
          inputs={settings.inputs}
          appearance={settings.appearance}
          onChange={(appearance) => update({ appearance })}
        />
      ) : tab !== 'visibility' ? (
        <div className="flex min-h-0 flex-1">
          {tab === 'inputs' && inputGroups.length > 1 && (
            <aside className="hidden w-48 shrink-0 overflow-y-auto border-r border-border p-2 sm:block">
              {inputGroups.map((name) => (
                <ControlButton
                  key={name}
                  type="button"
                  onClick={() => {
                    setGroup(name);
                    setSearch('');
                  }}
                  className={cn(
                    'mb-1 w-full justify-start rounded-sm px-2 py-2 text-left text-[11px] leading-4',
                    group === name && !search
                      ? 'bg-primary/10 text-primary'
                      : 'text-muted-foreground hover:bg-secondary',
                  )}
                >
                  {name}
                </ControlButton>
              ))}
            </aside>
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            {tab === 'inputs' && (
              <div className="border-b border-border p-3">
                <div className="relative">
                  <Search className="absolute left-2 top-2 h-3 w-3 text-muted-foreground" />
                  <ControlInput
                    aria-label="Search ICT inputs"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search inputs…"
                    className="h-7 w-full rounded-sm border border-border bg-background pl-7 pr-2 text-xs outline-none focus:border-primary"
                  />
                </div>
                {inputGroups.length > 1 && (
                  <div className="mt-2 sm:hidden">
                    <ReplayDropdown
                      label="ICT input group"
                      value={group}
                      options={inputGroups.map((value) => ({
                        value,
                        label: value,
                      }))}
                      onChange={(value) => {
                        setGroup(value);
                        setSearch('');
                      }}
                      className="w-full"
                    />
                  </div>
                )}
              </div>
            )}
            <div
              role="tabpanel"
              className="min-h-0 flex-1 overflow-y-auto px-4 py-2"
            >
              <p className="border-b border-border py-3 text-[11px] text-muted-foreground">
                {tab === 'style'
                  ? 'Shared defaults for all lines or a group. Use Lines for individual overrides.'
                  : 'Signal detection, sessions and shared text distances. Change appearance in Lines or Style.'}
              </p>
              {tab === 'style' && (
                <>
                  <div className="flex items-center justify-between gap-2 py-3">
                    <span className="text-[11px] text-muted-foreground">
                      <TerminalText label={'Apply to'} />
                    </span>
                    <ReplayDropdown
                      label="ICT style group"
                      value={styleGroup}
                      options={[...new Set(['All' as const, ...styleGroups])].map(
                        (value) => ({
                          value,
                          label: value,
                        }),
                      )}
                      onChange={(value) => setStyleGroup(value as IctStyleGroup)}
                      className="w-44"
                      restoreFocus
                    />
                  </div>
                  <IctAppearanceEditor
                    target={styleGroup}
                    inputs={settings.inputs}
                    appearance={settings.appearance}
                    onChange={(appearance) => update({ appearance })}
                    sharedTextDistance={Number(settings.inputs.smtOffsetTicks)}
                  />
                </>
              )}
              {fields.map((item, index) => (
                <div key={item.key}>
                  {(index === 0 || fields[index - 1]!.group !== item.group) && (
                    <h3 className="pb-2 pt-3 text-xs font-medium">{item.group}</h3>
                  )}
                  <Tooltip
                    content={item.tooltip ?? ''}
                    wrapTrigger
                    triggerClassName="zt-tooltip-block"
                    isDisabled={!item.tooltip}
                  >
                    <div className="ict-settings-dialog__field">
                      <span className="ict-settings-dialog__label">
                        {item.label}
                        {['htfHighOffsetTicks', 'htfLowOffsetTicks'].includes(
                          item.key,
                        ) && (
                          <span className="mt-1 block text-[10px] text-muted-foreground/70">
                            <TerminalText label={'Shared default for'} />{' '}
                            {item.key === 'htfHighOffsetTicks' ? 'high' : 'low'}{' '}
                            <TerminalText
                              label={'labels. Override each line in Lines.'}
                            />
                          </span>
                        )}
                      </span>
                      <IctInputControl
                        item={item}
                        value={settings.inputs[item.key]}
                        onChange={(value) => setInput(item, value)}
                        symbols={brokerSymbols}
                      />
                    </div>
                  </Tooltip>
                </div>
              ))}
              {!fields.length && tab === 'inputs' && (
                <p className="py-4 text-xs text-muted-foreground">
                  <TerminalText label={'No matching inputs.'} />
                </p>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div
          role="tabpanel"
          className="min-h-0 flex-1 overflow-y-auto"
        >
          <IndicatorVisibility
            visible={settings.visible}
            timeframes={settings.timeframes}
            currentTimeframe={timeframe}
            onChange={(visibility) =>
              update({
                visible: visibility.visible,
                timeframes: [...visibility.timeframes],
              })
            }
          />
        </div>
      )}
    </IndicatorSettingsFrame>
  );
}
