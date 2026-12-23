import { useCallback, useEffect, useState } from 'react';

import { Button, Checkbox, Select } from '../../../../shared/ui/index.ts';
import { errorMessage, hostCall } from '../../host/hostClient.ts';
import { signInHostAccount } from '../../host/hostSignIn.ts';
import { useHostText } from '../../host/hostText.ts';
import { PanelList } from '../panel-list/PanelList.tsx';
import { useConfirmSheet } from '../panel-sheet/useConfirmSheet.tsx';
import { UserSheet, type UserChoice, type UserRow } from '../user-sheet/UserSheet.tsx';

export type UsersData = {
  available: boolean;
  passwordMin: number;
  users: UserRow[];
  host: string | null;
  choices: { trade: UserChoice[]; data: UserChoice[]; guest: UserChoice[] };
  policy: { registration: boolean; guest: boolean; guestSource: string };
};

type Sheet = { kind: 'edit'; user: UserRow | null } | { kind: 'password'; user: UserRow };

/** Accounts, the host account and the web access policy (launcher's Users tab). */
export function UsersTab() {
  const { ht } = useHostText();
  const [confirm, ask] = useConfirmSheet();
  const [data, setData] = useState<UsersData | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [policy, setPolicy] = useState<UsersData['policy'] | null>(null);
  const [status, setStatus] = useState('');

  const refresh = useCallback(
    () =>
      void hostCall<UsersData>('users').then(
        (value) => {
          setData(value);
          setPolicy((current) => current ?? value.policy);
        },
        (error: unknown) => setStatus(ht.message(errorMessage(error))),
      ),
    [ht],
  );

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once
  }, []);

  if (data && !data.available) {
    return <p className="app-panel__section">{ht('users.unavailable')}</p>;
  }

  const label = (id: string) => {
    if (id === 'default') {
      return ht('users.default_terminal');
    }
    if (id === 'none') {
      return ht('users.no_mt5');
    }
    const choice = [...(data?.choices.data ?? []), ...(data?.choices.trade ?? [])].find(
      (item) => item.id === id,
    );

    return choice ? `${choice.name} (${id})` : id;
  };
  const current = data?.users.find((user) => user.id === selected) ?? null;
  const need = () => {
    if (!current) {
      setStatus(ht('users.select_first'));
    }

    return current;
  };
  const run = async (method: string, params: Record<string, unknown>, done?: string) => {
    try {
      await hostCall(method, params);
      setStatus(done ?? '');
      refresh();

      return true;
    } catch (error) {
      setStatus(ht.message(errorMessage(error)));

      return false;
    }
  };

  const lock = async (locked: boolean) => {
    const user = need();
    if (
      user &&
      (!locked ||
        (await ask({
          title: ht('tab.users'),
          text: ht('users.confirm.lock', { email: user.email }),
        })))
    ) {
      await run('user_lock', { id: user.id, locked });
    }
  };
  const remove = async () => {
    const user = need();
    if (
      user &&
      (await ask({
        title: ht('tab.users'),
        text: ht('users.confirm.delete', { email: user.email }),
        danger: true,
      }))
    ) {
      await run('user_delete', { id: user.id });
    }
  };

  const yes = ht('users.yes');

  return (
    <div className="app-panel__section">
      {data && !data.users.length && (
        <p className="app-panel__warning">{ht('users.hint.empty')}</p>
      )}
      <PanelList
        label={ht('tab.users')}
        rows={data?.users ?? []}
        rowKey={(user) => user.id}
        selected={selected}
        onSelect={setSelected}
        onOpen={(id) => {
          const user = data?.users.find((item) => item.id === id);
          if (user) {
            setSheet({ kind: 'edit', user });
          }
        }}
        columns={[
          {
            key: 'email',
            label: ht('users.col.email'),
            width: '1.6fr',
            render: (u) => u.email,
          },
          {
            key: 'name',
            label: ht('users.col.display_name'),
            width: '1fr',
            render: (u) => u.displayName,
          },
          {
            key: 'enabled',
            label: ht('users.col.enabled'),
            width: '70px',
            render: (u) => (u.enabled ? yes : ht('users.locked')),
          },
          {
            key: 'live',
            label: ht('users.col.live'),
            width: '60px',
            render: (u) => (u.live ? yes : ht('users.no')),
          },
          {
            key: 'mt5Indicators',
            label: ht('users.col.mt5_indicators'),
            width: '70px',
            render: (u) => (u.mt5Indicators ? yes : ht('users.no')),
          },
          {
            key: 'trade',
            label: ht('users.col.trade'),
            width: '1fr',
            render: (u) => u.trade.map(label).join(', ') || '—',
          },
          {
            key: 'data',
            label: ht('users.col.data'),
            width: '1fr',
            render: (u) =>
              u.sources
                .map(
                  (id, index) =>
                    label(id) + (index === 0 && u.sources.length > 1 ? ' *' : ''),
                )
                .join(', '),
          },
        ]}
      />
      <div className="app-panel__actions">
        <Button
          size="sm"
          variant="secondary"
          onPress={() => setSheet({ kind: 'edit', user: null })}
        >
          {ht('users.button.create')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => {
            const user = need();
            if (user) {
              setSheet({ kind: 'edit', user });
            }
          }}
        >
          {ht('users.button.edit')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => {
            const user = need();
            if (user) {
              setSheet({ kind: 'password', user });
            }
          }}
        >
          {ht('users.button.reset_password')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void lock(true)}
        >
          {ht('users.button.lock')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void lock(false)}
        >
          {ht('users.button.unlock')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void remove()}
        >
          {ht('users.button.delete')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={refresh}
        >
          {ht('users.button.refresh')}
        </Button>
      </div>
      {data && data.users.length > 0 && (
        <div
          className="app-panel__group"
          data-tour="host.account"
        >
          <p className="app-panel__label">{ht('host.account.title')}</p>
          <Select
            label={ht('host.account.label')}
            value={data.host ?? ''}
            options={data.users
              .filter((user) => user.enabled)
              .map((user) => ({ value: user.id, label: user.email }))}
            onChange={(id) =>
              void run('host_account', { id }).then(
                (ok) => ok && void signInHostAccount(true).catch(() => undefined),
              )
            }
          />
          <p className="app-panel__muted">{ht('host.account.hint')}</p>
        </div>
      )}
      {policy && data && (
        <div className="app-panel__group">
          <p className="app-panel__label">{ht('users.policy.title')}</p>
          <Checkbox
            label={ht('users.policy.registration')}
            checked={policy.registration}
            onChange={(registration) => setPolicy({ ...policy, registration })}
          />
          <Checkbox
            label={ht('users.policy.guest')}
            checked={policy.guest}
            onChange={(guest) => setPolicy({ ...policy, guest })}
          />
          <Select
            label={ht('users.policy.guest_source')}
            value={policy.guestSource}
            options={data.choices.guest.map((choice) => ({
              value: choice.id,
              label: label(choice.id),
            }))}
            onChange={(guestSource) => setPolicy({ ...policy, guestSource })}
          />
          <div className="app-panel__actions">
            <Button
              size="sm"
              variant="primary"
              onPress={() => void run('users_policy', policy, ht('users.policy.saved'))}
            >
              {ht('users.button.save_policy')}
            </Button>
          </div>
        </div>
      )}
      <p className="app-panel__muted">{ht('users.help')}</p>
      {status && <p className="app-panel__text">{status}</p>}
      {sheet && data && (
        <UserSheet
          mode={sheet.kind}
          user={sheet.user}
          choices={data.choices}
          passwordMin={data.passwordMin}
          label={label}
          onClose={() => setSheet(null)}
          onSaved={(text) => {
            setSheet(null);
            setStatus(text);
            refresh();
          }}
        />
      )}
      {confirm}
    </div>
  );
}
