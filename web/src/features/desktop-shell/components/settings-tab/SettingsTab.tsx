import { useEffect, useState } from 'react';

import {
  Button,
  Checkbox,
  Input,
  NumberField,
  RadioGroup,
  Select,
  Switch,
  TextArea,
} from '../../../../shared/ui/index.ts';
import {
  errorMessage,
  hostCall,
  runJob,
  type HostMessage,
} from '../../host/hostClient.ts';
import { loadHostText, useHostText } from '../../host/hostText.ts';
import { useConfirmSheet } from '../panel-sheet/useConfirmSheet.tsx';

type Settings = {
  language: string;
  autostartSupported: boolean;
  autostart: boolean;
  wineGuide: string;
  openChart: boolean;
  closeToTray: boolean;
  arrange: boolean;
  port: number;
  host: string;
  groqStored: boolean;
  models: string[];
  providers: string[];
  knownProviders: string[];
  logLevel: string;
  logLevels: string[];
};

/** General, server, AI, data sources and advanced settings (launcher's tab). */
export function SettingsTab() {
  const { ht, languages } = useHostText();
  const [confirm, ask] = useConfirmSheet();
  const [form, setForm] = useState<Settings | null>(null);
  const [models, setModels] = useState('');
  const [groqKey, setGroqKey] = useState('');
  const [keyState, setKeyState] = useState('');
  const [status, setStatus] = useState('');

  const load = () =>
    void hostCall<Settings>('settings').then(
      (value) => {
        setForm(value);
        setModels(value.models.join('\n'));
        setKeyState(ht(value.groqStored ? 'settings.groq_stored' : 'settings.groq_none'));
      },
      (error: unknown) => setStatus(ht.message(errorMessage(error))),
    );

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once
  }, []);

  if (!form) {
    return <p className="app-panel__section">{status || '…'}</p>;
  }
  const update = (patch: Partial<Settings>) => setForm({ ...form, ...patch });

  const restartApp = async () => {
    if (await ask({ title: ht('tab.settings'), text: ht('settings.restart_app') })) {
      await hostCall('restart_app');
    }
  };

  const save = async () => {
    try {
      const result = await hostCall<{ restartApp: boolean; serverChanged: boolean }>(
        'settings_save',
        { ...form, models: models.split('\n'), groqKey },
      );
      setGroqKey('');
      setStatus(ht('settings.saved'));
      await loadHostText(true);
      load();
      if (result.restartApp) {
        await restartApp();
      } else if (
        result.serverChanged &&
        (await ask({ title: ht('tab.settings'), text: ht('settings.restart_server') }))
      ) {
        await hostCall('restart_server');
      }
    } catch (error) {
      setStatus(ht.message(errorMessage(error)));
    }
  };

  const testKey = async () => {
    setKeyState(ht('settings.groq_testing'));
    try {
      setKeyState(ht.message(await runJob<HostMessage>('groq_test', { key: groqKey })));
    } catch (error) {
      setKeyState(ht.message(errorMessage(error)));
    }
  };

  const reset = async () => {
    if (
      await ask({
        title: ht('tab.settings'),
        text: ht('settings.reset_confirm'),
        danger: true,
      })
    ) {
      await hostCall('settings_reset');
      await restartApp();
    }
  };

  return (
    <div className="app-panel__section">
      <div className="app-panel__group">
        <p className="app-panel__label">{ht('settings.general')}</p>
        <Select
          label={ht('language.label')}
          value={form.language}
          options={Object.entries(languages).map(([value, label]) => ({ value, label }))}
          onChange={(language) => update({ language })}
        />
        {form.autostartSupported ? (
          <Checkbox
            label={ht('settings.autostart')}
            checked={form.autostart}
            onChange={(autostart) => update({ autostart })}
          />
        ) : (
          <>
            <p className="app-panel__muted">{ht('settings.autostart_wine')}</p>
            <pre className="app-panel__code">{form.wineGuide}</pre>
          </>
        )}
        <Checkbox
          label={ht('settings.open_chart')}
          checked={form.openChart}
          onChange={(openChart) => update({ openChart })}
        />
        <Checkbox
          label={ht('settings.close_to_tray')}
          checked={form.closeToTray}
          onChange={(closeToTray) => update({ closeToTray })}
        />
        <Switch
          label={ht('host.arrange.label')}
          checked={form.arrange}
          onChange={(arrange) => update({ arrange })}
        />
        <p className="app-panel__muted">{ht('host.arrange.hint')}</p>
      </div>
      <div className="app-panel__group">
        <p className="app-panel__label">{ht('settings.server')}</p>
        <NumberField
          label={ht('settings.port')}
          value={form.port}
          min={1024}
          max={65535}
          onChange={(port) => update({ port })}
        />
        <RadioGroup
          label={ht('settings.access')}
          value={form.host}
          onChange={(host) => update({ host })}
          options={[
            { value: '127.0.0.1', label: ht('settings.local_only') },
            { value: '0.0.0.0', label: ht('settings.lan') },
          ]}
        />
        {form.host === '0.0.0.0' && (
          <p className="app-panel__error">{ht('settings.lan_warning')}</p>
        )}
      </div>
      <div className="app-panel__group">
        <p className="app-panel__label">{ht('settings.ai')}</p>
        <div className="app-panel__inline">
          <Input
            label={ht('settings.groq_key')}
            type="password"
            value={groqKey}
            onChange={setGroqKey}
            autoComplete="off"
            className="app-panel__grow"
          />
          <Button
            size="sm"
            variant="secondary"
            onPress={() => void testKey()}
          >
            {ht('settings.groq_test')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onPress={() =>
              void hostCall('groq_remove').then(
                () => {
                  setGroqKey('');
                  setKeyState(ht('settings.groq_none'));
                },
                () => undefined,
              )
            }
          >
            {ht('settings.groq_remove')}
          </Button>
        </div>
        <p className="app-panel__text">{keyState}</p>
        <p className="app-panel__muted">{ht('settings.groq_saved_note')}</p>
        <TextArea
          label={ht('settings.models')}
          value={models}
          onChange={setModels}
          inputProps={{ rows: 5, spellCheck: false }}
        />
      </div>
      <div className="app-panel__group">
        <p className="app-panel__label">{ht('settings.sources')}</p>
        <Checkbox
          label="MetaTrader 5"
          checked
          onChange={() => undefined}
          isDisabled
        />
        {form.knownProviders.map((name) => (
          <Checkbox
            key={name}
            label={ht(`settings.provider.${name}`)}
            checked={form.providers.includes(name)}
            onChange={(on) =>
              update({
                providers: on
                  ? [...form.providers.filter((item) => item !== name), name]
                  : form.providers.filter((item) => item !== name),
              })
            }
          />
        ))}
        <p className="app-panel__muted">{ht('settings.sources_note')}</p>
      </div>
      <div className="app-panel__group">
        <p className="app-panel__label">{ht('settings.advanced')}</p>
        <Select
          label={ht('settings.log_level')}
          value={form.logLevel}
          options={form.logLevels.map((value) => ({ value, label: value }))}
          onChange={(logLevel) => update({ logLevel })}
        />
        <div className="app-panel__actions">
          <Button
            size="sm"
            variant="secondary"
            onPress={() => void reset()}
          >
            {ht('settings.reset')}
          </Button>
        </div>
      </div>
      <div className="app-panel__actions app-panel__actions--end">
        {status && <span className="app-panel__text">{status}</span>}
        <Button
          size="sm"
          variant="primary"
          onPress={() => void save()}
        >
          {ht('settings.save')}
        </Button>
      </div>
      {confirm}
    </div>
  );
}
