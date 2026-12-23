import { useEffect, useMemo, useState } from 'react';

import {
  Button,
  Checkbox,
  Input,
  Select,
  Separator,
} from '../../../../shared/ui/index.ts';
import {
  errorMessage,
  hostCall,
  pickPath,
  runJob,
  type HostMessage,
} from '../../host/hostClient.ts';
import { useHostText } from '../../host/hostText.ts';
import type { Mt5Instance, TestResult } from '../../host/types.ts';
import { PanelSheet } from '../panel-sheet/PanelSheet.tsx';

type Brokers = {
  names: string[];
  broker: string | null;
  servers: { name: string; local: boolean }[];
  local: string[];
};

const ROLES = ['data', 'trade', 'both'] as const;

/** Add/edit an MT5 instance (the launcher's instance dialog). */
export function Mt5InstanceSheet({
  initial,
  onClose,
  onSaved,
}: {
  initial: Mt5Instance;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { ht } = useHostText();
  const [form, setForm] = useState({ ...initial, login: initial.login ?? null });
  const [login, setLogin] = useState(initial.login ? String(initial.login) : '');
  const [password, setPassword] = useState('');
  const [brokerQuery, setBrokerQuery] = useState('');
  const [brokers, setBrokers] = useState<Brokers | null>(null);
  const [feedback, setFeedback] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<{ broker: string; server: string } | null>(null);
  const update = (patch: Partial<Mt5Instance>) =>
    setForm((value) => ({ ...value, ...patch }));

  const loadBrokers = (query: string, server = '') =>
    hostCall<Brokers>('brokers', { query, server }).then(setBrokers, () => undefined);

  useEffect(() => {
    void hostCall<Brokers>('brokers', { query: '', server: initial.server }).then(
      (value) => {
        setBrokers(value);
        if (value.broker) {
          setBrokerQuery(value.broker);
        }
      },
      () => undefined,
    );
  }, [initial.server]);

  const payload = () => ({ instance: { ...form, login }, password: password || null });
  const show = (message: HostMessage) => setFeedback(ht.message(message));

  const test = async () => {
    setBusy(true);
    setFeedback(ht('mt5.test.running'));
    try {
      const result = await runJob<TestResult>('mt5_test', payload());
      setFeedback(result.text);
    } catch (error) {
      show(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setFeedback(ht('mt5.save.running'));
    try {
      await runJob('mt5_save', payload());
      onSaved();
    } catch (error) {
      show(errorMessage(error));
      setBusy(false);
    }
  };

  const browse = async () => {
    const path = await pickPath('open', {
      types: ['terminal64.exe (terminal64.exe)', '*.exe (*.exe)'],
    });
    if (path) {
      update({ terminalPath: path });
    }
  };

  const findWithMt5 = async () => {
    let path = form.terminalPath;
    if (!path) {
      path =
        (await pickPath('open', { types: ['terminal64.exe (terminal64.exe)'] })) ?? '';
      if (!path) {
        return;
      }
      update({ terminalPath: path });
    }
    try {
      await hostCall('mt5_open_terminal', { path, portable: form.portable });
      setFeedback(ht('mt5.broker.find_started'));
    } catch (error) {
      show(errorMessage(error));
    }
  };

  const refreshServers = async () => {
    const value = await hostCall<Brokers>('brokers', {
      query: brokerQuery,
      server: form.server,
    }).catch(() => null);
    if (!value) {
      return;
    }
    setBrokers(value);
    const local = value.local;
    setFeedback(
      ht('mt5.broker.refreshed', {
        count: local.length,
        servers: local.slice(0, 8).join(', ') + (local.length > 8 ? ' …' : ''),
      }),
    );
  };

  const addServer = async () => {
    if (!adding) {
      return;
    }
    try {
      await hostCall('broker_add_server', adding);
      setFeedback(
        ht('mt5.broker.added', { server: adding.server, broker: adding.broker }),
      );
      update({ server: adding.server });
      setBrokerQuery(adding.broker);
      void loadBrokers(adding.broker);
      setAdding(null);
    } catch (error) {
      show(errorMessage(error));
    }
  };

  const brokerOptions = useMemo(
    () => (brokers?.names ?? []).map((name) => ({ value: name, label: name })),
    [brokers],
  );
  const serverOptions = useMemo(() => {
    const options = (brokers?.servers ?? []).map((entry) => ({
      value: entry.name,
      label: entry.local ? `${entry.name}  (${ht('mt5.broker.local_mark')})` : entry.name,
    }));
    if (form.server && !options.some((option) => option.value === form.server)) {
      options.unshift({ value: form.server, label: form.server });
    }

    return options;
  }, [brokers, form.server, ht]);

  return (
    <PanelSheet
      title={ht('mt5.dialog.edit')}
      closeLabel={ht('button.cancel')}
      onClose={onClose}
      wide
      footer={
        <>
          <Button
            size="sm"
            variant="secondary"
            isDisabled={busy}
            onPress={() => void test()}
          >
            {ht('mt5.button.test')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={onClose}
          >
            {ht('button.cancel')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            isDisabled={busy}
            onPress={() => void save()}
          >
            {ht('button.save')}
          </Button>
        </>
      }
    >
      <div className="app-panel__grid">
        <Input
          label={ht('mt5.field.name')}
          value={form.name}
          onChange={(name) => update({ name })}
        />
        <Select
          label={ht('mt5.field.role')}
          value={form.role}
          options={ROLES.map((role) => ({ value: role, label: ht(`mt5.role.${role}`) }))}
          onChange={(role) => update({ role: role as Mt5Instance['role'] })}
        />
      </div>
      <div className="app-panel__inline">
        <Input
          label={ht('mt5.field.path')}
          value={form.terminalPath}
          onChange={(terminalPath) => update({ terminalPath })}
          className="app-panel__grow"
        />
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void browse()}
        >
          {ht('mt5.button.browse')}
        </Button>
      </div>
      <div className="app-panel__checks">
        <Checkbox
          label={ht('mt5.field.portable')}
          checked={form.portable}
          onChange={(portable) => update({ portable })}
        />
        <Checkbox
          label={ht('mt5.field.autostart')}
          checked={form.autostart}
          onChange={(autostart) => update({ autostart })}
        />
        <Checkbox
          label={ht('mt5.field.start_hidden')}
          checked={form.startHidden}
          onChange={(startHidden) => update({ startHidden })}
        />
        <Checkbox
          label={ht('mt5.field.default_data')}
          checked={form.defaultData}
          onChange={(defaultData) => update({ defaultData })}
        />
      </div>
      <Separator />
      <p className="app-panel__muted">{ht('mt5.field.login_optional')}</p>
      <div className="app-panel__grid">
        <Input
          label={ht('mt5.field.login')}
          value={login}
          onChange={setLogin}
        />
        <Input
          label={ht('mt5.field.password')}
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="off"
          description={form.passwordKept ? ht('mt5.field.password_kept') : undefined}
        />
        <Input
          label={ht('host.broker_search')}
          value={brokerQuery}
          onChange={(query) => {
            setBrokerQuery(query);
            void loadBrokers(query);
          }}
        />
        <Select
          label={ht('mt5.broker.label')}
          value={brokers?.broker ?? ''}
          options={brokerOptions}
          onChange={(name) => {
            setBrokerQuery(name);
            void hostCall<Brokers>('brokers', { query: name }).then(
              (value) => {
                setBrokers(value);
                const first = value.servers[0]?.name;
                if (first) {
                  update({ server: first });
                }
              },
              () => undefined,
            );
          }}
        />
        <Select
          label={ht('mt5.field.server')}
          value={form.server}
          options={serverOptions}
          onChange={(server) => update({ server })}
        />
        <Input
          label={ht('host.server_manual')}
          value={form.server}
          onChange={(server) => update({ server })}
        />
      </div>
      <div className="app-panel__actions">
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void findWithMt5()}
        >
          {ht('mt5.broker.find_with_mt5')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void refreshServers()}
        >
          {ht('mt5.broker.refresh_servers')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => setAdding({ broker: brokerQuery, server: form.server })}
        >
          {ht('mt5.broker.add_server')}
        </Button>
      </div>
      {adding && (
        <div className="app-panel__group">
          <Input
            label={ht('mt5.broker.add_broker_prompt')}
            value={adding.broker}
            onChange={(broker) => setAdding({ ...adding, broker })}
          />
          <Input
            label={ht('mt5.broker.add_server_prompt')}
            value={adding.server}
            onChange={(server) => setAdding({ ...adding, server })}
          />
          <div className="app-panel__actions">
            <Button
              size="sm"
              variant="primary"
              isDisabled={!adding.broker.trim() || !adding.server.trim()}
              onPress={() => void addServer()}
            >
              {ht('mt5.broker.add_server')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onPress={() => setAdding(null)}
            >
              {ht('button.cancel')}
            </Button>
          </div>
        </div>
      )}
      <p className="app-panel__muted">{ht('mt5.broker.hint')}</p>
      <div className="app-panel__checks">
        <Checkbox
          label={ht('mt5.field.ask_password')}
          checked={form.askPassword}
          onChange={(askPassword) => update({ askPassword })}
        />
        <Checkbox
          label={ht('mt5.field.investor')}
          checked={form.investorPassword}
          onChange={(investorPassword) => update({ investorPassword })}
        />
      </div>
      {feedback && <p className="app-panel__text">{feedback}</p>}
    </PanelSheet>
  );
}
