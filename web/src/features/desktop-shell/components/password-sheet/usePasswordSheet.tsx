import { useCallback, useRef, useState, type ReactNode } from 'react';

import { Button, Input } from '../../../../shared/ui/index.ts';
import { useHostText } from '../../host/hostText.ts';
import { PanelSheet } from '../panel-sheet/PanelSheet.tsx';

type Target = { name: string; login: number | null };

/** Asks for an MT5 password (never stored by the panel). */
export function usePasswordSheet(): [
  ReactNode,
  (target: Target) => Promise<string | null>,
] {
  const { ht } = useHostText();
  const [target, setTarget] = useState<Target | null>(null);
  const [password, setPassword] = useState('');
  const resolver = useRef<((value: string | null) => void) | null>(null);
  const finish = (value: string | null) => {
    resolver.current?.(value);
    resolver.current = null;
    setTarget(null);
    setPassword('');
  };
  const ask = useCallback(
    (next: Target) =>
      new Promise<string | null>((resolve) => {
        resolver.current?.(null);
        resolver.current = resolve;
        setPassword('');
        setTarget(next);
      }),
    [],
  );
  const element = target ? (
    <PanelSheet
      title={ht('mt5.password.title')}
      closeLabel={ht('button.cancel')}
      onClose={() => finish(null)}
      footer={
        <>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => finish(null)}
          >
            {ht('button.cancel')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            isDisabled={!password}
            onPress={() => finish(password)}
          >
            {ht('host.ok')}
          </Button>
        </>
      }
    >
      <p className="app-panel__text">
        {ht('mt5.password.prompt', { name: target.name, login: target.login ?? '' })}
      </p>
      <Input
        label={ht('mt5.field.password')}
        type="password"
        value={password}
        onChange={setPassword}
        autoComplete="off"
        inputProps={{
          autoFocus: true,
          onKeyDown: (event) => {
            if (event.key === 'Enter' && password) {
              finish(password);
            }
          },
        }}
      />
    </PanelSheet>
  ) : null;

  return [element, ask];
}
