import { useEffect, useState } from 'react';

import { Button, Checkbox, Input, Select } from '../../../../shared/ui/index.ts';
import { errorMessage, hostCall, pickPath } from '../../host/hostClient.ts';
import { setHostLanguage, useHostText } from '../../host/hostText.ts';
import type { Mt5Instance } from '../../host/types.ts';
import { Mt5InstallSheet } from '../mt5-install-sheet/Mt5InstallSheet.tsx';
import { Mt5InstanceSheet } from '../mt5-instance-sheet/Mt5InstanceSheet.tsx';
import { PanelSheet } from '../panel-sheet/PanelSheet.tsx';

type WizardState = {
  dataDir: string;
  mt5Count: number;
  userCount: number;
  autostartSupported: boolean;
  openChart: boolean;
  passwordMin: number;
};

const STEPS = 4;

/** First-run setup: language/folder, MT5, first account, finish. */
export function SetupWizard({ onDone }: { onDone: () => void }) {
  const { ht, language, languages } = useHostText();
  const [step, setStep] = useState(0);
  const [state, setState] = useState<WizardState | null>(null);
  const [dataDir, setDataDir] = useState('');
  const [user, setUser] = useState({
    email: '',
    displayName: '',
    password: '',
    confirm: '',
    live: false,
  });
  const [autostart, setAutostart] = useState(true);
  const [openChart, setOpenChart] = useState(true);
  const [note, setNote] = useState('');
  const [sheet, setSheet] = useState<
    { kind: 'install' } | { kind: 'instance'; instance: Mt5Instance } | null
  >(null);

  const reload = () =>
    void hostCall<WizardState>('wizard').then(
      (value) => {
        setState(value);
        setDataDir((current) => current || value.dataDir);
      },
      () => undefined,
    );

  useEffect(() => {
    reload();
  }, []);

  const createUser = async () => {
    if (!user.email.trim() && state?.userCount) {
      return true; // optional once accounts exist
    }
    try {
      setNote(ht.message(await hostCall('wizard_user', user)));
      setUser({ ...user, password: '', confirm: '' });
      reload();

      return true;
    } catch (error) {
      setNote(ht.message(errorMessage(error)));

      return false;
    }
  };

  const next = async () => {
    if (step === 2 && !(await createUser())) {
      return;
    }
    setNote('');
    setStep(Math.min(STEPS - 1, step + 1));
  };

  const skip = () => {
    if (step === 2 && !state?.userCount) {
      setNote(ht('wizard.s3.required'));

      return;
    }
    setNote('');
    setStep(step + 1);
  };

  const finish = async () => {
    try {
      const result = await hostCall<{ restart: boolean }>('wizard_finish', {
        dataDir,
        autostart,
        openChart,
      });
      if (result.restart) {
        await hostCall('restart_app');
      }
      onDone();
    } catch (error) {
      setNote(ht.message(errorMessage(error)));
    }
  };

  const later = () => void hostCall('wizard_later').finally(onDone);

  const titles = [
    'wizard.s1.title',
    'wizard.s2.title',
    'wizard.s3.title',
    'wizard.s4.title',
  ];

  return (
    <PanelSheet
      title={ht('wizard.title')}
      closeLabel={ht('wizard.later')}
      onClose={later}
      wide
      footer={
        <>
          <Button
            size="sm"
            variant="ghost"
            onPress={later}
          >
            {ht('wizard.later')}
          </Button>
          {step > 0 && (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => setStep(step - 1)}
            >
              {ht('wizard.back')}
            </Button>
          )}
          {step > 0 && step < STEPS - 1 && (
            <Button
              size="sm"
              variant="secondary"
              onPress={skip}
            >
              {ht('wizard.skip')}
            </Button>
          )}
          {step < STEPS - 1 ? (
            <Button
              size="sm"
              variant="primary"
              onPress={() => void next()}
            >
              {ht('wizard.next')}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              onPress={() => void finish()}
            >
              {ht('wizard.finish')}
            </Button>
          )}
        </>
      }
    >
      <p className="app-panel__muted">{ht('wizard.step', { n: step + 1 })}</p>
      <p className="app-panel__label">{ht(titles[step] ?? '')}</p>
      {step === 0 && (
        <>
          <Select
            label={ht('language.label')}
            value={language}
            options={Object.entries(languages).map(([value, label]) => ({
              value,
              label,
            }))}
            onChange={(value) => void setHostLanguage(value)}
          />
          <div className="app-panel__inline">
            <Input
              label={ht('wizard.s1.folder')}
              value={dataDir}
              onChange={setDataDir}
              className="app-panel__grow"
            />
            <Button
              size="sm"
              variant="secondary"
              onPress={() =>
                void pickPath('folder', { directory: dataDir }).then(
                  (path) => path && setDataDir(path),
                )
              }
            >
              {ht('data.schedule.browse')}
            </Button>
          </div>
          <p className="app-panel__muted">{ht('wizard.s1.folder_note')}</p>
        </>
      )}
      {step === 1 && (
        <>
          <p className="app-panel__text">{ht('wizard.s2.body')}</p>
          <div className="app-panel__actions">
            <Button
              size="sm"
              variant="secondary"
              onPress={() =>
                void hostCall<Mt5Instance>('mt5_new').then(
                  (instance) => setSheet({ kind: 'instance', instance }),
                  () => undefined,
                )
              }
            >
              {ht('wizard.s2.add')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => setSheet({ kind: 'install' })}
            >
              {ht('wizard.s2.install')}
            </Button>
          </div>
          <p className="app-panel__text">
            {ht('wizard.s2.count', { count: state?.mt5Count ?? 0 })}
          </p>
        </>
      )}
      {step === 2 && (
        <>
          <p className="app-panel__text">{ht('wizard.s3.body')}</p>
          {state?.userCount ? (
            <p className="app-panel__success">
              {ht('wizard.s3.exists', { count: state.userCount })}
            </p>
          ) : null}
          <div className="app-panel__grid">
            <Input
              label={ht('users.field.email')}
              type="email"
              value={user.email}
              onChange={(email) => setUser({ ...user, email })}
            />
            <Input
              label={ht('users.field.display_name')}
              value={user.displayName}
              onChange={(displayName) => setUser({ ...user, displayName })}
            />
            <Input
              label={ht('users.field.password')}
              type="password"
              value={user.password}
              onChange={(password) => setUser({ ...user, password })}
              autoComplete="new-password"
            />
            <Input
              label={ht('users.field.confirm')}
              type="password"
              value={user.confirm}
              onChange={(confirm) => setUser({ ...user, confirm })}
              autoComplete="new-password"
              description={ht('users.password_rule', { n: state?.passwordMin ?? 8 })}
            />
          </div>
          <Checkbox
            label={ht('wizard.s3.live')}
            checked={user.live}
            onChange={(live) => setUser({ ...user, live })}
          />
          {state?.autostartSupported && (
            <Checkbox
              label={ht('settings.autostart')}
              checked={autostart}
              onChange={setAutostart}
            />
          )}
          <Checkbox
            label={ht('settings.open_chart')}
            checked={openChart}
            onChange={setOpenChart}
          />
        </>
      )}
      {step === 3 && <p className="app-panel__text">{ht('wizard.s4.body')}</p>}
      {note && <p className="app-panel__text">{note}</p>}
      {sheet?.kind === 'install' && (
        <Mt5InstallSheet
          onClose={() => {
            setSheet(null);
            reload();
          }}
          onAdd={(instance) => setSheet({ kind: 'instance', instance })}
        />
      )}
      {sheet?.kind === 'instance' && (
        <Mt5InstanceSheet
          initial={sheet.instance}
          onClose={() => setSheet(null)}
          onSaved={() => {
            setSheet(null);
            reload();
          }}
        />
      )}
    </PanelSheet>
  );
}
