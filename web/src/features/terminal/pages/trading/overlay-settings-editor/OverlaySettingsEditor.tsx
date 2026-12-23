import { Search } from 'lucide-react';
import { useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { IndicatorSettingsFrame } from '../../../components/indicator-settings-frame/IndicatorSettingsFrame.tsx';
import { PanelState } from '../../../components/panel-state/PanelState.tsx';
import { useOverlayIndicatorSettings } from '../../../hooks/useOverlayIndicatorSettings.ts';
import {
  OVERLAY_NAMES,
  overlayFields,
  type OverlayKind,
  type Values,
} from '../../../lib/overlay-indicators/settings.ts';
import { Select } from '../../../../../shared/ui/select/Select.tsx';
import { OverlaySettingsControl } from '../overlay-settings-control/OverlaySettingsControl.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import './overlay-settings-editor.css';
import { Tooltip } from '../../../../../shared/ui/tooltip/Tooltip.tsx';

export function OverlaySettingsEditor({
  kind,
  scope,
  onClose,
}: {
  kind: OverlayKind;
  scope: string;
  onClose: () => void;
}) {
  const text = useTerminalText();
  const { values, update } = useOverlayIndicatorSettings(kind, scope);
  const fields = overlayFields(kind);
  const groups = [...new Set(fields.map((item) => item.group))];
  const [group, setGroup] = useState(groups[0]!);
  const [search, setSearch] = useState('');
  const visible = fields.filter((item) =>
    search
      ? `${item.label} ${item.group}`.toLowerCase().includes(search.toLowerCase())
      : item.group === group,
  );

  return (
    <IndicatorSettingsFrame
      title={OVERLAY_NAMES[kind]}
      onClose={onClose}
      onReset={() =>
        update(
          Object.fromEntries(visible.map((item) => [item.key, item.default])) as Values,
        )
      }
      resetLabel="Reset group"
      description={
        kind === 'SMC_FUSION'
          ? 'SL / TP appearance follows your Position tool style. Projection length uses this indicator\u2019s own settings.'
          : undefined
      }
      className="overlay-settings-dialog"
    >
      <div className="overlay-settings__layout">
        <aside
          className="overlay-settings__groups"
          aria-label={text('Settings groups')}
        >
          {groups.map((name) => (
            <ControlButton
              type="button"
              key={name}
              onClick={() => {
                setGroup(name);
                setSearch('');
              }}
              aria-pressed={group === name && !search}
              className="overlay-settings__group"
            >
              {text(name)}
            </ControlButton>
          ))}
        </aside>
        <div className="overlay-settings__main">
          <div className="overlay-settings__search">
            <div className="overlay-settings__search-field">
              <Search
                size={13}
                aria-hidden="true"
              />
              <ControlInput
                aria-label={text('Search {name} settings').replace(
                  '{name}',
                  OVERLAY_NAMES[kind],
                )}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={text('Search settings…')}
                className="overlay-settings__search-input"
              />
            </div>
            <div className="overlay-settings__mobile-groups">
              <Select
                label={text('Settings group')}
                value={group}
                options={groups.map((value) => ({ value, label: text(value) }))}
                onChange={(value) => {
                  setGroup(value);
                  setSearch('');
                }}
                className="overlay-settings__select"
                popoverClassName="overlay-settings__select-popover"
                labelHidden
                restoreFocus
              />
            </div>
          </div>
          <div className="overlay-settings__fields">
            {!visible.length && (
              <PanelState
                compact
                icon={Search}
                title={text('No matching settings')}
                description={text('Try another setting name or clear the search.')}
                action={{ label: text('Clear search'), onPress: () => setSearch('') }}
              />
            )}
            {visible.map((item) => (
              <Tooltip
                content={item.tooltip ? text(item.tooltip) : ''}
                wrapTrigger
                triggerClassName="zt-tooltip-block"
                isDisabled={!item.tooltip}
              >
                <div
                  key={item.key}
                  className="overlay-settings__field"
                >
                  <span className="overlay-settings__label">{text(item.label)}</span>
                  <div className="overlay-settings__control">
                    <OverlaySettingsControl
                      item={item}
                      value={values[item.key]!}
                      update={(value) => update({ [item.key]: value })}
                    />
                  </div>
                </div>
              </Tooltip>
            ))}
          </div>
        </div>
      </div>
    </IndicatorSettingsFrame>
  );
}
