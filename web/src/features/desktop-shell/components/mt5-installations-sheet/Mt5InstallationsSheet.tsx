import { useEffect, useState } from 'react';

import { Button, Checkbox, Input } from '../../../../shared/ui/index.ts';
import { errorMessage, hostCall, runJob } from '../../host/hostClient.ts';
import { useHostText } from '../../host/hostText.ts';
import { PanelList } from '../panel-list/PanelList.tsx';
import { PanelSheet } from '../panel-sheet/PanelSheet.tsx';
import { useConfirmSheet } from '../panel-sheet/useConfirmSheet.tsx';

type Installation = {
  index: number;
  name: string;
  path: string;
  size: string;
  missing: boolean;
  configured: string[];
  running: boolean;
  stale: boolean;
  registryKey: string;
  uninstaller: boolean;
  portableData: boolean;
  data: { name: string; contents: string[]; size: string }[];
};

type Plan = { name: string; lines: string[]; total: string; empty: boolean };

type Pending = {
  kind: 'delete' | 'uninstall';
  item: Installation;
  plan: Plan;
  params: Record<string, unknown>;
};

/** Detected MT5 installations with remove/uninstall/delete actions. */
export function Mt5InstallationsSheet({
  onClose,
  onChanged,
}: {
  onClose: () => void;
  onChanged: () => void;
}) {
  const { ht } = useHostText();
  const [confirm, ask] = useConfirmSheet();
  const [items, setItems] = useState<Installation[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState(() => ht('mt5.manage.scanning'));
  const [deleteData, setDeleteData] = useState(false);
  const [backup, setBackup] = useState(true);
  const [silent, setSilent] = useState(false);
  const [showStale, setShowStale] = useState(true);
  const [pending, setPending] = useState<Pending | null>(null);
  const [typed, setTyped] = useState('');

  const refresh = () => {
    setStatus(ht('mt5.manage.scanning'));
    void scan();
  };

  const scan = async () => {
    try {
      const found = await runJob<Installation[]>('installations');
      setItems(found);
      const stale = found.filter((item) => item.stale).length;
      setStatus(
        stale
          ? ht('mt5.manage.found_stale', { count: found.length - stale, stale })
          : ht('mt5.manage.found', { count: found.length }),
      );
    } catch (error) {
      setStatus(ht.message(errorMessage(error)));
    }
  };

  useEffect(() => {
    void scan();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- scan once on open
  }, []);

  const visible = showStale ? items : items.filter((item) => !item.stale);
  const current = items.find((item) => String(item.index) === selected) ?? null;
  const title = ht('mt5.manage.title');

  const need = (): Installation | null => {
    if (!current) {
      setStatus(ht('mt5.manage.select'));
    }

    return current;
  };

  const after = (text: string) => {
    onChanged();
    setStatus(text);
    void refresh();
  };

  const fail = (error: unknown) => setStatus(ht.message(errorMessage(error)));

  const removeFromApp = async () => {
    const item = need();
    if (
      item &&
      item.configured.length &&
      (await ask({
        title,
        text: ht('mt5.manage.remove_app_confirm', { name: item.name }),
      }))
    ) {
      await hostCall('installation_remove_app', { index: item.index }).catch(fail);
      after('');
    }
  };

  const closeTerminal = async () => {
    const item = need();
    if (item?.running) {
      await hostCall('installation_close', { index: item.index }).catch(fail);
      setStatus(ht('mt5.manage.closing'));
      window.setTimeout(() => void refresh(), 3000);
    }
  };

  const guardRunning = async (item: Installation) => {
    if (!item.running) {
      return true;
    }
    if (await ask({ title, text: ht('mt5.manage.running_close') })) {
      await closeTerminal();
    }

    return false;
  };

  const planDelete = async (deleteFolder: boolean, data: boolean) => {
    const item = need();
    if (!item || !(await guardRunning(item))) {
      return;
    }
    const params = { index: item.index, deleteFolder, deleteData: data, backup };
    try {
      const plan = await hostCall<Plan>('installation_plan', params);
      if (!plan.empty) {
        setTyped('');
        setPending({ kind: 'delete', item, plan, params });
      }
    } catch (error) {
      fail(error);
    }
  };

  const uninstall = async () => {
    const item = need();
    if (!item) {
      return;
    }
    if (item.stale) {
      setStatus(ht('mt5.manage.stale_use_clean'));

      return;
    }
    if (!item.uninstaller) {
      setStatus(ht('mt5.manage.no_uninstaller'));

      return;
    }
    if (!(await guardRunning(item))) {
      return;
    }
    setTyped('');
    setPending({
      kind: 'uninstall',
      item,
      plan: { name: item.name, lines: [item.path], total: item.size, empty: false },
      params: { index: item.index, silent },
    });
  };

  const runPending = async () => {
    if (!pending) {
      return;
    }
    const { kind, item, params } = pending;
    setPending(null);
    try {
      const done = await runJob<{ key: string; values?: Record<string, unknown> }>(
        kind === 'delete' ? 'installation_delete' : 'installation_uninstall',
        { ...params, confirmName: typed.trim() },
        (job) => job.status && setStatus(ht.message(job.status)),
      );
      after(ht.message(done));
      if (kind === 'uninstall' && deleteData && item.data.length) {
        await planDelete(false, true);
      }
    } catch (error) {
      fail(error);
      void refresh();
    }
  };

  const cleanRegistry = async () => {
    const item = need();
    if (!item) {
      return;
    }
    if (!item.stale || !item.registryKey) {
      setStatus(ht('mt5.manage.clean_not_stale'));

      return;
    }
    const text = ht('mt5.registry.confirm', {
      key: item.registryKey,
      path: item.path || '—',
    });
    if (!(await ask({ title: ht('mt5.manage.clean_registry'), text, danger: true }))) {
      return;
    }
    try {
      const done = await runJob<{ key: string; values?: Record<string, unknown> }>(
        'installation_clean_registry',
        { index: item.index },
        (job) => job.status && setStatus(ht.message(job.status)),
      );
      after(ht.message(done));
    } catch (error) {
      fail(error);
    }
  };

  const yes = ht('mt5.yes');
  const no = ht('mt5.no');

  return (
    <PanelSheet
      title={title}
      closeLabel={ht('button.close')}
      onClose={onClose}
      wide
      footer={
        <Button
          size="sm"
          variant="ghost"
          onPress={onClose}
        >
          {ht('button.close')}
        </Button>
      }
    >
      <p className="app-panel__muted">{ht('mt5.manage.warning')}</p>
      <PanelList
        label={title}
        rows={visible}
        rowKey={(item) => String(item.index)}
        selected={selected}
        onSelect={setSelected}
        muted={(item) => item.stale}
        columns={[
          {
            key: 'name',
            label: ht('mt5.manage.col.name'),
            width: '1.2fr',
            render: (item) =>
              item.stale ? `${item.name} — ${ht('mt5.manage.stale')}` : item.name,
          },
          {
            key: 'path',
            label: ht('mt5.manage.col.path'),
            width: '2fr',
            render: (item) => item.path,
          },
          {
            key: 'size',
            label: ht('mt5.manage.col.size'),
            width: '70px',
            render: (item) => (item.missing ? ht('mt5.manage.missing') : item.size),
          },
          {
            key: 'configured',
            label: ht('mt5.manage.col.configured'),
            width: '80px',
            render: (item) => item.configured.join(', ') || no,
          },
          {
            key: 'running',
            label: ht('mt5.manage.col.running'),
            width: '60px',
            render: (item) => (item.running ? yes : no),
          },
          {
            key: 'data',
            label: ht('mt5.manage.col.data'),
            width: '1.5fr',
            render: (item) =>
              item.stale
                ? item.registryKey
                : `${item.portableData ? `${ht('mt5.manage.portable_data')} ` : ''}${item.data
                    .map(
                      (folder) =>
                        `${folder.name} [${folder.contents.join(', ')}] ${folder.size}`,
                    )
                    .join('; ')}`,
          },
        ]}
      />
      <div className="app-panel__checks">
        <Checkbox
          label={ht('mt5.manage.delete_data')}
          checked={deleteData}
          onChange={setDeleteData}
        />
        <Checkbox
          label={ht('mt5.manage.backup')}
          checked={backup}
          onChange={setBackup}
        />
        <Checkbox
          label={ht('mt5.manage.silent')}
          checked={silent}
          onChange={setSilent}
        />
        <Checkbox
          label={ht('mt5.manage.show_stale')}
          checked={showStale}
          onChange={setShowStale}
        />
      </div>
      <div className="app-panel__actions">
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void refresh()}
        >
          {ht('mt5.manage.refresh')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void removeFromApp()}
        >
          {ht('mt5.manage.remove_app')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void closeTerminal()}
        >
          {ht('mt5.manage.close_terminal')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void uninstall()}
        >
          {ht('mt5.manage.uninstall')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void planDelete(Boolean(current?.path), deleteData)}
        >
          {ht('mt5.manage.delete_folder')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          isDisabled={!current?.data.length}
          onPress={() => void planDelete(false, true)}
        >
          {ht('mt5.manage.delete_data_only')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void cleanRegistry()}
        >
          {ht('mt5.manage.clean_registry')}
        </Button>
      </div>
      {status && <p className="app-panel__text">{status}</p>}
      {pending && (
        <PanelSheet
          title={
            pending.kind === 'delete'
              ? ht('mt5.manage.delete_folder')
              : ht('mt5.manage.uninstall')
          }
          closeLabel={ht('button.cancel')}
          onClose={() => setPending(null)}
          footer={
            <>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => setPending(null)}
              >
                {ht('button.cancel')}
              </Button>
              <Button
                size="sm"
                variant="danger"
                isDisabled={typed.trim() !== pending.item.name.trim()}
                onPress={() => void runPending()}
              >
                {ht('mt5.delete.confirm')}
              </Button>
            </>
          }
        >
          <p className="app-panel__label">{ht('mt5.delete.paths')}</p>
          <pre className="app-panel__code">{pending.plan.lines.join('\n')}</pre>
          <p className="app-panel__text">
            {ht('mt5.delete.total', { size: pending.plan.total })}
          </p>
          <Input
            label={ht('mt5.delete.type_name', { name: pending.item.name })}
            value={typed}
            onChange={setTyped}
          />
        </PanelSheet>
      )}
      {confirm}
    </PanelSheet>
  );
}
