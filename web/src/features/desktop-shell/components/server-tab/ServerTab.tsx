import { useEffect, useRef, useState } from 'react';

import { Button, Input, ScrollArea } from '../../../../shared/ui/index.ts';
import {
  errorMessage,
  hostCall,
  pickPath,
  type HostMessage,
} from '../../host/hostClient.ts';
import { useHostText } from '../../host/hostText.ts';
import type { HostSnapshot } from '../../host/types.ts';
import { useConfirmSheet } from '../panel-sheet/useConfirmSheet.tsx';

const LOG_LIMIT = 600;

/** Status, address, start/stop, update and the recent log (launcher's Server tab). */
export function ServerTab({
  snapshot,
  updateRequest,
}: {
  snapshot: HostSnapshot | null;
  updateRequest: number;
}) {
  const { ht } = useHostText();
  const [confirm, ask] = useConfirmSheet();
  const [note, setNote] = useState<HostMessage | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const sequence = useRef(0);
  const handledUpdate = useRef(updateRequest);

  useEffect(() => {
    let alive = true;
    const read = () =>
      void hostCall<{ sequence: number; lines: string[] }>('log_tail', {
        sequence: sequence.current,
      }).then(
        (reply) => {
          if (!alive || !reply.lines.length) {
            return;
          }
          sequence.current = reply.sequence;
          setLog((lines) => [...lines, ...reply.lines].slice(-LOG_LIMIT));
        },
        () => undefined,
      );
    read();
    const timer = window.setInterval(read, 1000);

    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const call = (method: string, params: Record<string, unknown> = {}) => {
    setNote(null);
    void hostCall(method, params).catch((error: unknown) => setNote(errorMessage(error)));
  };

  const update = async () => {
    setNote(null);
    const path = await pickPath('open', { types: [`${ht('update.filetype')} (*.exe)`] });
    if (!path) {
      return;
    }
    try {
      const { sharing } = await hostCall<{ sharing: boolean }>('update_check', { path });
      const text =
        ht('update.confirm') + (sharing ? `\n\n${ht('update.confirm.share')}` : '');
      if (await ask({ title: ht('update.title'), text })) {
        await hostCall('update_apply', { path });
      }
    } catch (error) {
      setNote(errorMessage(error));
    }
  };

  useEffect(() => {
    if (updateRequest !== handledUpdate.current) {
      handledUpdate.current = updateRequest;
      void update();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per request
  }, [updateRequest]);

  const server = snapshot?.server;
  const busy = server?.state === 'starting' || server?.state === 'stopping';
  const running = server?.state === 'running';
  let reason = '';
  if (server?.state === 'error') {
    reason =
      server.reason.startsWith('port ') && server.reason.endsWith('in use')
        ? ht('port.in_use', { port: server.port })
        : server.reason;
    if (server.suggestedPort) {
      reason += `  ${ht('port.suggest', { port: server.suggestedPort })}`;
    }
  }

  return (
    <div className="app-panel__section">
      <div className="app-panel__group">
        <Input
          label={ht('url.label')}
          value={server?.url ?? ''}
          onChange={() => undefined}
          inputProps={{ readOnly: true }}
        />
        <p className="app-panel__muted">
          {ht('data.folder')}: {snapshot?.dataDir}
        </p>
        <div className="app-panel__actions">
          <Button
            size="sm"
            variant="primary"
            isDisabled={busy || running}
            onPress={() => call('server_start')}
          >
            {ht('button.start')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            isDisabled={!running && !busy}
            onPress={() => call('server_stop')}
          >
            {ht('button.stop')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onPress={() => call('open_folder', { kind: 'data' })}
          >
            {ht('button.open_data')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onPress={() => void update()}
          >
            {ht('update.button')}
          </Button>
          {server?.suggestedPort ? (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => call('server_use_port', { port: server.suggestedPort })}
            >
              {ht('button.use_port', { port: server.suggestedPort })}
            </Button>
          ) : null}
        </div>
        {reason && <p className="app-panel__error">{reason}</p>}
        {note && <p className="app-panel__error">{ht.message(note)}</p>}
      </div>
      <div className="app-panel__group">
        <p className="app-panel__label">{ht('log.recent')}</p>
        <ScrollArea
          label={ht('log.recent')}
          className="app-panel__log"
        >
          <pre>{log.join('\n')}</pre>
        </ScrollArea>
      </div>
      {confirm}
    </div>
  );
}
