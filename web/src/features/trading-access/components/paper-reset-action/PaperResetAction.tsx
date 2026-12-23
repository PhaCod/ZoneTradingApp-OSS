import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button, ConfirmationDialog, Input } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { tradingRequest } from '../../../terminal/services/tradingSession.ts';
import { parsePaperBalance, PAPER_DEFAULT_BALANCE } from './balance.ts';
import './paper-reset-action.css';

/** Paper account only: start over with a chosen balance after confirmation. */
export function PaperResetAction() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(String(PAPER_DEFAULT_BALANCE));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const balance = parsePaperBalance(value);
  const close = () => {
    setOpen(false);
    setError('');
  };
  const reset = async () => {
    if (balance == null) {
      setError(t('paperResetInvalid'));

      return;
    }
    setBusy(true);
    setError('');
    try {
      await tradingRequest('/paper/reset', {
        method: 'POST',
        body: JSON.stringify({ balance }),
      });
      const { refreshLiveTrading, useLiveTradingStore } =
        await import('../../../terminal/services/liveTrading.ts');
      // Positions, orders and history were cleared: redraw tables and charts.
      useLiveTradingStore.setState((state) => ({
        historyVersion: state.historyVersion + 1,
      }));
      await refreshLiveTrading();
      setOpen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        variant="ghost"
        className="profile-setting-action"
        onPress={() => setOpen(true)}
      >
        <RotateCcw
          size={14}
          strokeWidth={1.7}
          aria-hidden="true"
        />
        <span className="profile-setting-label">{t('paperReset')}</span>
      </Button>
      <ConfirmationDialog
        isOpen={open}
        title={t('paperReset')}
        description={t('paperResetDescription')}
        confirmLabel={t('paperResetConfirm')}
        cancelLabel={t('cancel')}
        closeLabel={t('close')}
        busy={busy}
        onConfirm={() => void reset()}
        onCancel={close}
      >
        <Input
          label={t('paperResetBalance')}
          value={value}
          onChange={setValue}
          inputProps={{ inputMode: 'decimal' }}
          error={error || (balance == null ? t('paperResetInvalid') : undefined)}
          className="paper-reset-action__balance"
        />
      </ConfirmationDialog>
    </>
  );
}
