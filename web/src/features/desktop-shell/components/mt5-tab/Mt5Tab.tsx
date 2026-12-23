import { useCallback, useEffect, useState } from 'react';

import { Button } from '../../../../shared/ui/index.ts';
import {
  errorMessage,
  hostCall,
  runJob,
  type HostMessage,
} from '../../host/hostClient.ts';
import { useHostText } from '../../host/hostText.ts';
import type { Mt5Instance, Mt5Row, TestResult } from '../../host/types.ts';
import { Mt5InstallSheet } from '../mt5-install-sheet/Mt5InstallSheet.tsx';
import { Mt5InstallationsSheet } from '../mt5-installations-sheet/Mt5InstallationsSheet.tsx';
import { Mt5InstanceSheet } from '../mt5-instance-sheet/Mt5InstanceSheet.tsx';
import { PanelList } from '../panel-list/PanelList.tsx';
import { PythonJournalSheet } from '../python-journal-sheet/PythonJournalSheet.tsx';
import { useConfirmSheet } from '../panel-sheet/useConfirmSheet.tsx';
import { usePasswordSheet } from '../password-sheet/usePasswordSheet.tsx';
import { SymbolMappingSheet } from '../symbol-mapping-sheet/SymbolMappingSheet.tsx';
import './mt5-tab.css';

type Sheet =
  | { kind: 'instance'; instance: Mt5Instance }
  | { kind: 'install' }
  | { kind: 'installations' }
  | { kind: 'mapping'; instance: Mt5Instance }
  | { kind: 'journal'; instance: Mt5Instance };

const REFRESH_MS = 2000;

/** MT5 instances and their actions (the launcher's MT5 accounts tab). */
export function Mt5Tab() {
  const { ht } = useHostText();
  const [confirm, ask] = useConfirmSheet();
  const [passwordSheet, askPassword] = usePasswordSheet();
  const [rows, setRows] = useState<Mt5Row[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState('');
  const [sheet, setSheet] = useState<Sheet | null>(null);

  const refresh = useCallback(
    () =>
      void hostCall<{ available: boolean; items: Mt5Row[] }>('mt5_list').then(
        (value) => {
          setAvailable(value.available);
          setRows(value.items);
        },
        () => undefined,
      ),
    [],
  );

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, REFRESH_MS);

    return () => window.clearInterval(timer);
  }, [refresh]);

  if (!available) {
    return <p className="app-panel__section">{ht('mt5.unavailable')}</p>;
  }

  const current = rows?.find((row) => row.instance.id === selected) ?? null;
  const say = (message: HostMessage) => setDetail(ht.message(message));
  const fail = (error: unknown) => say(errorMessage(error));

  const need = (): Mt5Row | null => {
    if (!current) {
      setDetail(ht('mt5.select'));
    }

    return current;
  };

  const passwordFor = async (row: Mt5Row): Promise<string | null | undefined> => {
    const { instance } = row;
    if (instance.askPassword && instance.login !== null) {
      return (
        (await askPassword({ name: instance.name, login: instance.login })) ?? undefined
      );
    }

    return null;
  };

  const add = async () => {
    try {
      setSheet({ kind: 'instance', instance: await hostCall<Mt5Instance>('mt5_new') });
    } catch (error) {
      fail(error);
    }
  };

  const remove = async () => {
    const row = need();
    if (
      row &&
      (await ask({
        title: ht('tab.mt5'),
        text: ht('mt5.manage.remove_app_confirm', { name: row.instance.name }),
        danger: true,
      }))
    ) {
      await hostCall('mt5_remove', { id: row.instance.id }).catch(fail);
      window.setTimeout(refresh, 300);
    }
  };

  const start = async () => {
    const row = need();
    if (!row) {
      return;
    }
    const password = await passwordFor(row);
    if (password === undefined) {
      return;
    }
    await hostCall('mt5_start', { id: row.instance.id, password }).catch(fail);
  };

  const test = async () => {
    const row = need();
    if (!row) {
      return;
    }
    const password = await passwordFor(row);
    if (password === undefined) {
      return;
    }
    setDetail(ht('mt5.test.running'));
    try {
      setDetail(
        (await runJob<TestResult>('mt5_test', { id: row.instance.id, password })).text,
      );
    } catch (error) {
      fail(error);
    }
  };

  const job = async (method: string, params: Record<string, unknown>) => {
    try {
      say(
        await runJob<HostMessage>(
          method,
          params,
          (state) => state.status && say(state.status),
        ),
      );
      refresh();
    } catch (error) {
      fail(error);
    }
  };

  const algoStartup = async (enable: boolean) => {
    const row = need();
    if (!row) {
      return;
    }
    try {
      const result = await hostCall<{ message: HostMessage; running: boolean }>(
        'mt5_algo_startup',
        { id: row.instance.id, enable },
      );
      setDetail(
        ht.message(result.message) +
          (result.running ? `\n${ht('mt5.algo.startup_running')}` : ''),
      );
    } catch (error) {
      fail(error);
    }
  };

  const pythonTrading = async (allow: boolean) => {
    const row = need();
    if (
      !row ||
      !(await ask({
        title: ht(allow ? 'mt5.python.button.on' : 'mt5.python.button.off'),
        text: ht(allow ? 'mt5.python.confirm_on' : 'mt5.python.confirm_off', {
          name: row.instance.name,
        }),
        danger: !allow,
      }))
    ) {
      return;
    }
    await job('mt5_python_trading', { id: row.instance.id, allow });
  };

  const withRow = (action: (row: Mt5Row) => void) => () => {
    const row = need();
    if (row) {
      action(row);
    }
  };

  const accountText = (row: Mt5Row) => {
    const account = row.account;
    if (account) {
      return `${String(account.company ?? '')} · ${String(account.login)}@${String(account.server)}`;
    }

    return row.instance.login ? `${row.instance.login}@${row.instance.server}` : '—';
  };
  const statusText = (row: Mt5Row) => {
    if (!row.status) {
      return '—';
    }
    const text = ht(`mt5.status.${row.status}`);

    return row.ping ? `${text} · ${Math.round(Number(row.ping) / 1000)} ms` : text;
  };
  const algoText = (row: Mt5Row) =>
    row.connected && row.algo !== null
      ? ht(row.algo ? 'mt5.algo.on' : 'mt5.algo.off')
      : '—';

  const pythonText = (row: Mt5Row) =>
    row.python === null ? '—' : ht(row.python ? 'mt5.python.yes' : 'mt5.python.no');

  // Columns in the order a user works: set the account up, run it, then automate.
  const groups: { title: string; actions: { key: string; press: () => void }[] }[] = [
    {
      title: 'mt5.group.setup',
      actions: [
        { key: 'mt5.button.install', press: () => setSheet({ kind: 'install' }) },
        { key: 'mt5.button.add', press: () => void add() },
        {
          key: 'mt5.button.edit',
          press: withRow((row) => setSheet({ kind: 'instance', instance: row.instance })),
        },
        { key: 'mt5.button.test', press: () => void test() },
        {
          key: 'mt5.mapping.button',
          press: withRow((row) => setSheet({ kind: 'mapping', instance: row.instance })),
        },
        { key: 'mt5.button.manage', press: () => setSheet({ kind: 'installations' }) },
        { key: 'mt5.button.remove', press: () => void remove() },
      ],
    },
    {
      title: 'mt5.group.run',
      actions: [
        { key: 'mt5.button.start', press: () => void start() },
        {
          key: 'mt5.button.stop',
          press: withRow(
            (row) => void hostCall('mt5_stop', { id: row.instance.id }).catch(fail),
          ),
        },
        {
          key: 'mt5.button.open_terminal',
          press: withRow(
            (row) => void job('mt5_window', { id: row.instance.id, show: true }),
          ),
        },
        {
          key: 'mt5.button.hide_terminal',
          press: withRow(
            (row) => void job('mt5_window', { id: row.instance.id, show: false }),
          ),
        },
      ],
    },
    {
      title: 'mt5.group.auto',
      actions: [
        { key: 'mt5.python.button.on', press: () => void pythonTrading(true) },
        { key: 'mt5.python.button.off', press: () => void pythonTrading(false) },
        {
          key: 'mt5.algo.button.toggle',
          press: withRow((row) => void job('mt5_algo_toggle', { id: row.instance.id })),
        },
        { key: 'mt5.algo.button.startup_on', press: () => void algoStartup(true) },
        { key: 'mt5.algo.button.startup_off', press: () => void algoStartup(false) },
        {
          key: 'mt5.python.button.journal',
          press: withRow((row) => setSheet({ kind: 'journal', instance: row.instance })),
        },
      ],
    },
  ];

  return (
    <div className="app-panel__section">
      <PanelList
        label={ht('tab.mt5')}
        rows={rows ?? []}
        rowKey={(row) => row.instance.id}
        selected={selected}
        onSelect={(id) => {
          setSelected(id);
          const row = rows?.find((item) => item.instance.id === id);
          if (row) {
            setDetail(
              row.instance.terminalPath + (row.errorText ? `\n${row.errorText}` : ''),
            );
          }
        }}
        onOpen={(id) => {
          const row = rows?.find((item) => item.instance.id === id);
          if (row) {
            setSheet({ kind: 'instance', instance: row.instance });
          }
        }}
        empty={rows ? ht('host.mt5_empty') : '…'}
        columns={[
          {
            key: 'name',
            label: ht('mt5.col.name'),
            width: '1fr',
            render: (row) => row.instance.name,
          },
          {
            key: 'role',
            label: ht('mt5.col.role'),
            width: '70px',
            render: (row) => ht(`mt5.role.${row.instance.role}`),
          },
          {
            key: 'account',
            label: ht('mt5.col.account'),
            width: '1.6fr',
            render: accountText,
          },
          {
            key: 'status',
            label: ht('mt5.col.status'),
            width: '1fr',
            render: statusText,
          },
          { key: 'algo', label: ht('mt5.col.algo'), width: '60px', render: algoText },
          {
            key: 'python',
            label: ht('mt5.col.python'),
            width: '70px',
            render: pythonText,
          },
        ]}
      />
      <div className="mt5-tab__groups">
        {groups.map((group) => (
          <section
            key={group.title}
            className="mt5-tab__group"
            aria-label={ht(group.title)}
          >
            <h4 className="mt5-tab__group-title">{ht(group.title)}</h4>
            {group.actions.map((action) => (
              <Button
                key={action.key}
                size="sm"
                variant="secondary"
                className="mt5-tab__action"
                data-tour={action.key}
                data-danger={action.key === 'mt5.button.remove' || undefined}
                onPress={action.press}
              >
                {ht(action.key)}
              </Button>
            ))}
          </section>
        ))}
      </div>
      <p className="app-panel__text">{detail || ht('mt5.help')}</p>
      {sheet?.kind === 'instance' && (
        <Mt5InstanceSheet
          initial={sheet.instance}
          onClose={() => setSheet(null)}
          onSaved={() => {
            setSheet(null);
            refresh();
          }}
        />
      )}
      {sheet?.kind === 'install' && (
        <Mt5InstallSheet
          onClose={() => setSheet(null)}
          onAdd={(instance) => setSheet({ kind: 'instance', instance })}
        />
      )}
      {sheet?.kind === 'installations' && (
        <Mt5InstallationsSheet
          onClose={() => setSheet(null)}
          onChanged={refresh}
        />
      )}
      {sheet?.kind === 'mapping' && (
        <SymbolMappingSheet
          instance={sheet.instance}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === 'journal' && (
        <PythonJournalSheet
          instance={sheet.instance}
          onClose={() => setSheet(null)}
        />
      )}
      {passwordSheet}
      {confirm}
    </div>
  );
}
