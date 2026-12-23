import { useCallback, useEffect, useState } from 'react';

import {
  Button,
  Checkbox,
  Input,
  NumberField,
  RadioGroup,
  Select,
} from '../../../../shared/ui/index.ts';
import {
  errorMessage,
  hostCall,
  pickPath,
  runJob,
  type HostMessage,
} from '../../host/hostClient.ts';
import { useHostText } from '../../host/hostText.ts';
import { useConfirmSheet } from '../panel-sheet/useConfirmSheet.tsx';

type DataState = {
  schedule: {
    enabled: boolean;
    mode: 'daily' | 'startup';
    time: string;
    retention: number;
    folder: string;
    lastRun: string;
  };
  folder: string;
  defaultFolder: string;
  users: string[];
};

const EXPORTS = [
  ['documents', 'data.export.documents', 'JSON (*.json)'],
  ['journal', 'data.export.journal', 'CSV (*.csv)'],
  ['history', 'data.export.history', 'CSV (*.csv)'],
  ['news_csv', 'data.export.news_csv', 'CSV (*.csv)'],
  ['news_json', 'data.export.news_json', 'JSON (*.json)'],
] as const;

/** Backups, schedule, restore, export and import (launcher's Data tab). */
export function DataTab() {
  const { ht } = useHostText();
  const [confirm, ask] = useConfirmSheet();
  const [data, setData] = useState<DataState | null>(null);
  const [schedule, setSchedule] = useState<DataState['schedule'] | null>(null);
  const [folder, setFolder] = useState('');
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(
    () =>
      void hostCall<DataState>('data').then(
        (value) => {
          setData(value);
          setSchedule((current) => current ?? value.schedule);
          setFolder((current) => current || value.folder);
        },
        (error: unknown) => setStatus(ht.message(errorMessage(error))),
      ),
    [ht],
  );

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once
  }, []);

  const job = async (method: string, params: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const done = await runJob<HostMessage>(method, params, (state) => {
        if (state.status) {
          setStatus(ht.message(state.status));
        }
      });
      setStatus(ht.message(done));

      return true;
    } catch (error) {
      setStatus(ht.message(errorMessage(error)));

      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveSchedule = async () => {
    if (!schedule) {
      return;
    }
    try {
      await hostCall('backup_schedule', { ...schedule, folder });
      setStatus(ht('data.schedule.saved'));
      refresh();
    } catch (error) {
      setStatus(ht.message(errorMessage(error)));
    }
  };

  const restore = async () => {
    const path = await pickPath('open', {
      directory: data?.folder,
      types: ['ZoneTrading backup (*.zip)'],
    });
    if (!path) {
      return;
    }
    try {
      const preview = await hostCall<HostMessage>('restore_preview', { path });
      if (
        await ask({
          title: ht('data.restore.title'),
          text: ht.message(preview),
          danger: true,
        })
      ) {
        if (await job('restore_apply', { path })) {
          refresh();
        }
      }
    } catch (error) {
      setStatus(ht.message(errorMessage(error)));
    }
  };

  const exportData = async (kind: string, type: string) => {
    const name = await hostCall<string>('export_name', { kind });
    const path = await pickPath('save', { name, types: [type] });
    if (path) {
      await job('export', { kind, path, email });
    }
  };

  const importData = async () => {
    const path = await pickPath('open', { types: ['ZoneTrading export (*.json)'] });
    if (!path) {
      return;
    }
    try {
      const preview = await hostCall<{ importable: boolean; text: string }>(
        'import_preview',
        { path },
      );
      const title = ht('data.import.title');
      if (!preview.importable) {
        await ask({ title, text: preview.text, notice: true });

        return;
      }
      if (await ask({ title, text: preview.text })) {
        await job('import_apply', { path });
      }
    } catch (error) {
      setStatus(ht.message(errorMessage(error)));
    }
  };

  return (
    <div className="app-panel__section">
      <div className="app-panel__group">
        <p className="app-panel__label">{ht('data.backup.title')}</p>
        <p className="app-panel__muted">{ht('data.backup.note')}</p>
        <div className="app-panel__actions">
          <Button
            size="sm"
            variant="primary"
            isDisabled={busy}
            onPress={() => void job('backup_now').then(refresh)}
          >
            {ht('data.backup.now')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onPress={() => void hostCall('open_folder', { kind: 'backups' })}
          >
            {ht('data.backup.open_folder')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            isDisabled={busy}
            onPress={() => void restore()}
          >
            {ht('data.restore.choose')}
          </Button>
        </div>
      </div>
      {schedule && (
        <div className="app-panel__group">
          <p className="app-panel__label">{ht('data.schedule.title')}</p>
          <Checkbox
            label={ht('data.schedule.enabled')}
            checked={schedule.enabled}
            onChange={(enabled) => setSchedule({ ...schedule, enabled })}
          />
          <RadioGroup
            label={ht('data.schedule.title')}
            value={schedule.mode}
            onChange={(mode) =>
              setSchedule({ ...schedule, mode: mode as 'daily' | 'startup' })
            }
            options={[
              { value: 'daily', label: ht('data.schedule.daily') },
              { value: 'startup', label: ht('data.schedule.startup') },
            ]}
          />
          <div className="app-panel__grid">
            <Input
              label={ht('host.backup_time')}
              value={schedule.time}
              onChange={(time) => setSchedule({ ...schedule, time })}
              isDisabled={schedule.mode !== 'daily'}
            />
            <NumberField
              label={ht('data.schedule.retention')}
              value={schedule.retention}
              min={1}
              max={365}
              onChange={(retention) => setSchedule({ ...schedule, retention })}
            />
          </div>
          <div className="app-panel__inline">
            <Input
              label={ht('data.schedule.folder')}
              value={folder}
              onChange={setFolder}
              className="app-panel__grow"
            />
            <Button
              size="sm"
              variant="secondary"
              onPress={() =>
                void pickPath('folder', { directory: folder }).then(
                  (path) => path && setFolder(path),
                )
              }
            >
              {ht('data.schedule.browse')}
            </Button>
          </div>
          <div className="app-panel__actions">
            <Button
              size="sm"
              variant="primary"
              onPress={() => void saveSchedule()}
            >
              {ht('data.schedule.save')}
            </Button>
            <span className="app-panel__muted">
              {ht('data.schedule.last', {
                when: data?.schedule.lastRun || ht('data.schedule.never'),
              })}
            </span>
          </div>
        </div>
      )}
      <div className="app-panel__group">
        <p className="app-panel__label">{ht('data.export.title')}</p>
        <Select
          label={ht('data.export.user')}
          value={email}
          options={[
            { value: '', label: ht('data.export.all') },
            ...(data?.users ?? []).map((value) => ({ value, label: value })),
          ]}
          onChange={setEmail}
        />
        <div className="app-panel__actions">
          {EXPORTS.map(([kind, key, type]) => (
            <Button
              key={kind}
              size="sm"
              variant="secondary"
              isDisabled={busy}
              onPress={() => void exportData(kind, type)}
            >
              {ht(key)}
            </Button>
          ))}
          <Button
            size="sm"
            variant="secondary"
            isDisabled={busy}
            onPress={() => void importData()}
          >
            {ht('data.import.choose')}
          </Button>
        </div>
        <p className="app-panel__muted">{ht('data.export.history_note')}</p>
      </div>
      {status && <p className="app-panel__text">{status}</p>}
      {confirm}
    </div>
  );
}
