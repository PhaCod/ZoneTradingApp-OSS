import { useCallback, useEffect, useState } from 'react';

import { Button, Checkbox, Chip, Input } from '../../../../shared/ui/index.ts';
import { errorMessage, hostCall, type HostMessage } from '../../host/hostClient.ts';
import { useHostText } from '../../host/hostText.ts';

type ShareState = {
  state: 'stopped' | 'starting' | 'online' | 'error';
  url: string;
  detail: HostMessage | null;
  guest: string | null;
  autoStart: boolean;
  disableGuest: boolean;
  keepRunning: boolean;
  borrowed: boolean;
};

const COLOR = {
  online: 'success',
  starting: 'warning',
  error: 'danger',
  stopped: 'default',
} as const;

/** Cloudflare quick tunnel: URL, QR code and guest safety (launcher's Share tab). */
export function ShareTab() {
  const { ht } = useHostText();
  const [share, setShare] = useState<ShareState | null>(null);
  const [qr, setQr] = useState<{ url: string; image: string } | null>(null);
  const [note, setNote] = useState('');

  const refresh = useCallback(
    () =>
      void hostCall<ShareState>('share').then(setShare, (error: unknown) =>
        setNote(ht.message(errorMessage(error))),
      ),
    [ht],
  );

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 1500);

    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    const url = share?.url ?? '';
    if (!url || qr?.url === url) {
      return;
    }
    void hostCall<string>('share_qr', { url }).then(
      (image) => setQr({ url, image }),
      () => undefined,
    );
  }, [share?.url, qr?.url]);

  const preference = (values: Record<string, boolean>) =>
    void hostCall('share_preferences', values).then(refresh, () => undefined);

  const active = share?.state === 'starting' || share?.state === 'online';

  return (
    <div className="app-panel__section">
      <p className="app-panel__label">{ht('share.title')}</p>
      <p className="app-panel__warning">{ht('share.warning')}</p>
      <div className="app-panel__share">
        <div className="app-panel__section app-panel__section--flat">
          <div className="app-panel__status">
            <span>{ht('share.status')}:</span>
            <Chip color={share ? COLOR[share.state] : 'default'}>
              {share ? ht(`share.state.${share.state}`) : '…'}
            </Chip>
          </div>
          <div className="app-panel__inline">
            <Input
              label={ht('share.url')}
              value={share?.url ?? ''}
              onChange={() => undefined}
              inputProps={{ readOnly: true }}
              className="app-panel__grow"
            />
            <Button
              size="sm"
              variant="secondary"
              isDisabled={!share?.url}
              onPress={() =>
                void navigator.clipboard.writeText(share?.url ?? '').then(
                  () => setNote(ht('share.copied')),
                  () => undefined,
                )
              }
            >
              {ht('share.copy')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              isDisabled={!share?.url}
              onPress={() => void hostCall('open_url', { url: share?.url ?? '' })}
            >
              {ht('share.open')}
            </Button>
          </div>
          <div className="app-panel__actions">
            <Button
              size="sm"
              variant="primary"
              isDisabled={active}
              data-tour="share.enable"
              onPress={() => void hostCall('share_enable').then(refresh, () => undefined)}
            >
              {ht('share.enable')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              isDisabled={!active}
              onPress={() =>
                void hostCall('share_disable').then(refresh, () => undefined)
              }
            >
              {ht('share.disable')}
            </Button>
          </div>
          {share?.detail && (
            <p className="app-panel__error">{ht.message(share.detail)}</p>
          )}
          {share && (
            <>
              <Checkbox
                label={ht('share.auto_start')}
                checked={share.autoStart}
                onChange={(autoStart) => preference({ autoStart })}
              />
              <Checkbox
                label={ht('share.disable_guest')}
                checked={share.disableGuest}
                onChange={(disableGuest) => preference({ disableGuest })}
              />
              <Checkbox
                label={ht('share.keep_running')}
                checked={share.keepRunning}
                onChange={(keepRunning) => preference({ keepRunning })}
              />
              <p className="app-panel__muted">
                {ht(share.borrowed ? 'share.borrowed_hint' : 'share.keep_hint')}
              </p>
              {share.guest && <p className="app-panel__text">{ht(share.guest)}</p>}
            </>
          )}
          <p className="app-panel__muted">{ht('share.live_reminder')}</p>
          <p className="app-panel__muted">{ht('share.limits')}</p>
          {note && <p className="app-panel__text">{note}</p>}
        </div>
        {qr && share?.url === qr.url && (
          <figure className="app-panel__qr">
            <figcaption>{ht('share.qr')}</figcaption>
            <img
              src={qr.image}
              alt={ht('share.qr')}
            />
          </figure>
        )}
      </div>
    </div>
  );
}
