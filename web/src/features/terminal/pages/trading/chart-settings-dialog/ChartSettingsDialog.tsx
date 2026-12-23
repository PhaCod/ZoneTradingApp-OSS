import { CircleHelp, RotateCcw, Settings2, X } from 'lucide-react';
import { useState } from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { Tooltip } from '../../../../../shared/ui/index.ts';
import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import * as Tabs from '../../../../../shared/ui/tabs-parts/TabsParts.tsx';
import { updateChartPreferences } from '../../../hooks/useChartPreferences.ts';
import { useDragOffset } from '../../../hooks/useDragOffset.ts';
import './chart-settings-dialog.css';
import { ChartPreferenceUpdateContext } from './context.ts';
import {
  DESIGN_TAB_ID,
  RESET_BY_TAB,
  SETTINGS_TABS,
  SHORTCUTS_TAB_ID,
  type TabId,
} from './settings.ts';
import { resetAllShortcuts } from '../../../../keyboard-shortcuts/index.ts';
import { useGlobalDesignAccess } from '../../../../application-design/useGlobalDesignAccess.ts';
import { TabBody } from './tab-body/TabBody.tsx';
import { SettingsGuide } from './settings-guide/SettingsGuide.tsx';
import type { ChartSettingsDialogProps } from './types.ts';
import { useI18n } from '../../../../../shared/i18n/useI18n.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
export function ChartSettingsDialog(props: ChartSettingsDialogProps) {
  const { t } = useI18n();
  const text = useTerminalText();
  const [selectedTab, setTab] = useState<TabId>('chart');
  const [dialog, setDialog] = useState<HTMLElement | null>(null);
  const [guideTab, setGuideTab] = useState<TabId | null>(null);
  const designAccess = useGlobalDesignAccess();
  const tabs = SETTINGS_TABS.filter(
    ({ id }) => id !== DESIGN_TAB_ID || designAccess === 'allowed',
  );
  const tab = tabs.some(({ id }) => id === selectedTab) ? selectedTab : 'chart';
  const drag = useDragOffset();
  const update = props.onUpdatePreferences ?? updateChartPreferences;
  const close = () => {
    drag.reset();
    props.onClose();
  };
  const reset = () => {
    const patch = RESET_BY_TAB[tab];
    if (patch) {
      update(patch);
    } else if (tab === SHORTCUTS_TAB_ID) {
      resetAllShortcuts();
    } else if (tab === 'events') {
      update({
        colorSessionBreaks: '',
        sessionBreakWidth: '1',
        sessionBreakStyle: 'dashed',
      });
      for (const id of ['session', 'session-breaks']) {
        if (props.activePlugins.includes(id)) {
          props.onTogglePlugin?.(id);
        }
      }
    }
  };

  return (
    <ChartPreferenceUpdateContext.Provider value={update}>
      <Dialog.Root
        open={props.open}
        onOpenChange={(open) => {
          if (!open) {
            close();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[140] flex items-center justify-center bg-black/40 p-3">
            <Dialog.Content
              style={drag.style}
              className="chart-settings-dialog"
            >
              <div
                ref={(element) =>
                  setDialog(
                    element?.closest<HTMLElement>('.chart-settings-dialog') ?? null,
                  )
                }
                onPointerDown={drag.onPointerDown}
                className="chart-settings-dialog__header"
              >
                <Dialog.Title className="chart-settings-dialog__title">
                  <Settings2
                    strokeWidth={1.7}
                    aria-hidden="true"
                  />
                  {t('chartSettings')}
                </Dialog.Title>
                <Dialog.Close
                  aria-label={t('closeChartSettings')}
                  className="chart-settings-dialog__close"
                >
                  <X
                    size={14}
                    strokeWidth={1.7}
                    aria-hidden="true"
                  />
                </Dialog.Close>
              </div>
              <Dialog.Description className="sr-only">
                {t('chartSettingsDescription')}
              </Dialog.Description>
              <Tabs.Root
                value={tab}
                onValueChange={(value) => setTab(value as TabId)}
                orientation="vertical"
                className="chart-settings-dialog__main"
              >
                <Tabs.List
                  aria-label={t('chartSettingsSections')}
                  className="chart-settings-dialog__sidebar"
                >
                  {tabs.map(({ id, label, icon: Icon }) => (
                    <div key={id}>
                      <Tooltip
                        content={text(label)}
                        placement="right"
                        delay={180}
                        closeDelay={0}
                        offset={6}
                        wrapTrigger
                        triggerClassName="chart-settings-dialog__tab-trigger"
                      >
                        <Tabs.Trigger
                          value={id}
                          aria-label={text(label)}
                          className="chart-settings-dialog__tab"
                        >
                          <Icon
                            strokeWidth={1.7}
                            aria-hidden="true"
                          />
                          <span className="chart-settings-dialog__tab-label">
                            {text(label)}
                          </span>
                        </Tabs.Trigger>
                      </Tooltip>
                    </div>
                  ))}
                </Tabs.List>
                {tabs.map(({ id, label, description }) => (
                  <Tabs.Content
                    key={id}
                    value={id}
                    className="chart-settings-dialog__content"
                  >
                    <div className="chart-settings-dialog__section">
                      <div className="chart-settings-dialog__section-heading">
                        <h2 className="chart-settings-dialog__section-title">
                          {text(label)}
                        </h2>
                        <Tooltip
                          content={t('guideOpen')}
                          placement="left"
                          delay={180}
                          closeDelay={0}
                          offset={6}
                          wrapTrigger
                        >
                          <ControlButton
                            type="button"
                            aria-label={t('guideOpen')}
                            className="chart-settings-dialog__guide"
                            onClick={() => setGuideTab(id)}
                          >
                            <CircleHelp
                              size={14}
                              strokeWidth={1.7}
                              aria-hidden="true"
                            />
                          </ControlButton>
                        </Tooltip>
                      </div>
                      <p className="chart-settings-dialog__description">
                        {text(description)}
                      </p>
                    </div>
                    <TabBody
                      tab={id}
                      props={{ ...props, onClose: close }}
                    />
                  </Tabs.Content>
                ))}
              </Tabs.Root>
              {guideTab === tab && dialog && (
                <SettingsGuide
                  key={tab}
                  tab={tab}
                  label={tabs.find(({ id }) => id === tab)?.label ?? ''}
                  dialog={dialog}
                  onClose={() => setGuideTab(null)}
                />
              )}
              <div className="chart-settings-dialog__footer">
                {tab === DESIGN_TAB_ID ? (
                  <span aria-hidden="true" />
                ) : (
                  <Tooltip
                    content={t('resetTabDefaults')}
                    placement="top"
                    delay={180}
                    closeDelay={0}
                    offset={6}
                    wrapTrigger
                  >
                    <ControlButton
                      type="button"
                      onClick={reset}
                      className="chart-settings-dialog__reset"
                    >
                      <RotateCcw
                        size={13}
                        strokeWidth={1.7}
                        aria-hidden="true"
                      />
                      {t('resetTab')}
                    </ControlButton>
                  </Tooltip>
                )}
                <Dialog.Close className="chart-settings-dialog__done">
                  {t('done')}
                </Dialog.Close>
              </div>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>
    </ChartPreferenceUpdateContext.Provider>
  );
}
