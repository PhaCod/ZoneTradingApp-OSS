import { useState } from 'react';

import { Button, Checkbox, Input, Select } from '../../../../shared/ui/index.ts';
import { errorMessage, hostCall } from '../../host/hostClient.ts';
import { useHostText } from '../../host/hostText.ts';
import { PanelSheet } from '../panel-sheet/PanelSheet.tsx';

export type UserChoice = { id: string; name: string; role: string };

export type UserRow = {
  id: string;
  email: string;
  displayName: string;
  enabled: boolean;
  live: boolean;
  /** May run MT5 indicators (Core-heavy; granted per account). */
  mt5Indicators?: boolean;
  trade: string[];
  dataSource: string;
  sources: string[];
};

/** Create/edit an account, or reset its password. */
export function UserSheet({
  mode,
  user,
  choices,
  passwordMin,
  label,
  onClose,
  onSaved,
}: {
  mode: 'edit' | 'password';
  user: UserRow | null;
  choices: { trade: UserChoice[]; data: UserChoice[] };
  passwordMin: number;
  label: (id: string) => string;
  onClose: () => void;
  onSaved: (status: string) => void;
}) {
  const { ht } = useHostText();
  const [email, setEmail] = useState(user?.email ?? '');
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [enabled, setEnabled] = useState(user?.enabled ?? true);
  const [live, setLive] = useState(user?.live ?? false);
  const [mt5Indicators, setMt5Indicators] = useState(user?.mt5Indicators ?? false);
  const [trade, setTrade] = useState<string[]>(user?.trade ?? []);
  const [sources, setSources] = useState<string[]>(user?.sources ?? ['default']);
  const [dataSource, setDataSource] = useState(user?.dataSource ?? 'default');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const toggle = (list: string[], id: string, on: boolean) =>
    on ? [...list.filter((item) => item !== id), id] : list.filter((item) => item !== id);

  const save = async () => {
    try {
      if (mode === 'password' && user) {
        await hostCall('user_password', { id: user.id, password, confirm });
        onSaved(ht('users.password_changed'));

        return;
      }
      const form = {
        email,
        displayName,
        enabled,
        live,
        mt5Indicators,
        trade,
        dataSource,
        sources,
        password,
        confirm,
      };
      await hostCall(
        user ? 'user_update' : 'user_create',
        user ? { ...form, id: user.id } : form,
      );
      onSaved('');
    } catch (failure) {
      setError(ht.message(errorMessage(failure)));
    }
  };

  const title =
    mode === 'password'
      ? ht('users.dialog.reset')
      : ht(user ? 'users.dialog.edit' : 'users.dialog.create');
  const passwords = (
    <>
      <Input
        label={ht('users.field.password')}
        type="password"
        value={password}
        onChange={setPassword}
        autoComplete="new-password"
      />
      <Input
        label={ht('users.field.confirm')}
        type="password"
        value={confirm}
        onChange={setConfirm}
        autoComplete="new-password"
        description={ht('users.password_rule', { n: passwordMin })}
      />
    </>
  );
  // Grants of instances removed from the config stay listed until unticked.
  const tradeChoices = [
    ...choices.trade.map((choice) => choice.id),
    ...trade.filter((id) => !choices.trade.some((choice) => choice.id === id)),
  ];
  const dataChoices = [
    ...choices.data.map((choice) => choice.id),
    ...sources.filter((id) => !choices.data.some((choice) => choice.id === id)),
  ];

  return (
    <PanelSheet
      title={title}
      closeLabel={ht('button.cancel')}
      onClose={onClose}
      footer={
        <>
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
            onPress={() => void save()}
          >
            {ht('button.save')}
          </Button>
        </>
      }
    >
      {mode === 'password' ? (
        passwords
      ) : (
        <>
          <Input
            label={ht('users.field.email')}
            value={email}
            onChange={setEmail}
            isDisabled={Boolean(user)}
            type="email"
          />
          <Input
            label={ht('users.field.display_name')}
            value={displayName}
            onChange={setDisplayName}
          />
          {!user && passwords}
          <Checkbox
            label={ht('users.field.enabled')}
            checked={enabled}
            onChange={setEnabled}
          />
          <Checkbox
            label={ht('users.field.live')}
            checked={live}
            onChange={setLive}
          />
          <Checkbox
            label={ht('users.field.mt5_indicators')}
            checked={mt5Indicators}
            onChange={setMt5Indicators}
          />
          <p className="app-panel__label">{ht('users.field.trade')}</p>
          <div className="app-panel__checks">
            {tradeChoices.map((id) => (
              <Checkbox
                key={id}
                label={label(id)}
                checked={trade.includes(id)}
                onChange={(on) => setTrade(toggle(trade, id, on))}
              />
            ))}
          </div>
          {choices.trade.length === 1 && (
            <p className="app-panel__muted">{ht('users.no_trade_instances')}</p>
          )}
          <p className="app-panel__label">{ht('users.field.data_sources')}</p>
          <div className="app-panel__checks">
            {dataChoices.map((id) => (
              <Checkbox
                key={id}
                label={label(id)}
                checked={sources.includes(id)}
                onChange={(on) => setSources(toggle(sources, id, on))}
              />
            ))}
          </div>
          <Select
            label={ht('users.field.data')}
            value={dataSource}
            options={dataChoices.map((id) => ({ value: id, label: label(id) }))}
            onChange={setDataSource}
          />
          <p className="app-panel__muted">{ht('users.data_default_hint')}</p>
        </>
      )}
      {error && <p className="app-panel__error">{error}</p>}
    </PanelSheet>
  );
}
