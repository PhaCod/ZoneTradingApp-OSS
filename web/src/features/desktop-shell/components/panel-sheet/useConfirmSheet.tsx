import { useCallback, useRef, useState, type ReactNode } from 'react';

import { Button } from '../../../../shared/ui/index.ts';
import { useHostText } from '../../host/hostText.ts';
import { PanelSheet } from './PanelSheet.tsx';

type Request = {
  title: string;
  text: string;
  confirm?: string;
  danger?: boolean;
  notice?: boolean;
};

/** Yes/no and notice questions shown as sheets inside the panel. */
export function useConfirmSheet(): [ReactNode, (request: Request) => Promise<boolean>] {
  const { ht } = useHostText();
  const [request, setRequest] = useState<Request | null>(null);
  const resolver = useRef<((value: boolean) => void) | null>(null);
  const finish = (value: boolean) => {
    resolver.current?.(value);
    resolver.current = null;
    setRequest(null);
  };
  const ask = useCallback(
    (next: Request) =>
      new Promise<boolean>((resolve) => {
        resolver.current?.(false);
        resolver.current = resolve;
        setRequest(next);
      }),
    [],
  );
  const element = request ? (
    <PanelSheet
      title={request.title}
      closeLabel={ht('button.cancel')}
      onClose={() => finish(false)}
      footer={
        <>
          {!request.notice && (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => finish(false)}
            >
              {ht('button.cancel')}
            </Button>
          )}
          <Button
            size="sm"
            variant={request.danger ? 'danger' : 'primary'}
            onPress={() => finish(true)}
          >
            {request.confirm ?? (request.notice ? ht('host.ok') : ht('host.yes'))}
          </Button>
        </>
      }
    >
      <p className="app-panel__text">{request.text}</p>
    </PanelSheet>
  ) : null;

  return [element, ask];
}
