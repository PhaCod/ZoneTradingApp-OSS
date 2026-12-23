import { useEffect, useState } from 'react';
import { FlaskConical, Radio } from 'lucide-react';
import { Button, Select } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { useSession } from '../../../auth/session.ts';
import { tradingRequest } from '../../../terminal/services/tradingSession.ts';
import { setTradingAccess, useTradingAccess } from '../../store.ts';
import type { TradingAccess } from '../../store.ts';
import { PaperResetAction } from '../paper-reset-action/PaperResetAction.tsx';
import './trading-mode-control.css';

export function TradingModeControl() {
  const session = useSession();
  const access = useTradingAccess();
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmLive, setConfirmLive] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setTradingAccess({ mode: 'paper', liveAllowed: false });
    if (!session) {
      return () => controller.abort();
    }
    void tradingRequest<TradingAccess>('/api/trading/session', {
      signal: controller.signal,
    })
      .then(setTradingAccess)
      .catch(() => {});

    return () => controller.abort();
  }, [session?.user.id]);
  const update = async (mode: string, confirmed = false) => {
    if (mode !== 'paper' && mode !== 'live') {
      return;
    }
    if (mode === 'live' && access.mode !== 'live' && !confirmed) {
      setConfirmLive(true);
      setError('');

      return;
    }
    setConfirmLive(false);
    setBusy(true);
    setError('');
    try {
      const { changeTradingMode } =
        await import('../../../terminal/services/liveTrading.ts');
      await changeTradingMode(mode);
      window.dispatchEvent(new Event('zonetrading:trading-mode'));
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      // Core reports a stopped MT5 worker in English; explain it in the UI language.
      setError(
        /instance (is )?offline|not running/i.test(message)
          ? t('tradingAccountOffline')
          : message,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="trading-mode-control">
      <div className="profile-setting-row">
        {access.mode === 'paper' ? <FlaskConical size={16} /> : <Radio size={16} />}
        <span className="profile-setting-label">{t('tradingAccount')}</span>
        {access.liveAllowed ? (
          <Select
            label={t('tradingAccount')}
            labelHidden
            value={access.mode}
            onChange={(mode) => void update(mode)}
            isDisabled={busy}
            className="profile-setting-control"
            // The row already says "Trading account": short mode names fit the
            // shared control width in every language.
            options={[
              { value: 'paper', label: t('paperTradingShort') },
              { value: 'live', label: t('liveTradingShort') },
            ]}
          />
        ) : (
          <span className="rounded-full bg-accent/10 px-2.5 py-1 text-[11px] text-accent">
            {t('paperTrading')}
          </span>
        )}
      </div>
      {confirmLive && (
        <div
          role="alertdialog"
          aria-label="Confirm Live Trading"
          className="mt-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs"
        >
          <p className="mb-2 font-medium text-foreground">
            Switch to Live MT5 trading? Real broker orders will be enabled.
          </p>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="danger"
              isDisabled={busy}
              onPress={() => void update('live', true)}
            >
              Confirm Live
            </Button>
            <Button
              size="sm"
              variant="ghost"
              isDisabled={busy}
              onPress={() => setConfirmLive(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {access.mode === 'paper' && <PaperResetAction />}
      {error && (
        <p
          role="alert"
          className="trading-mode-control__error"
        >
          {error}
        </p>
      )}
    </div>
  );
}
