import { useEffect, useRef } from 'react';
import { notifications } from '../../shared/lib/notifications.ts';
import { useI18n } from '../../shared/i18n/useI18n.ts';

/** One retryable notice per source, cleared on recovery or a symbol/TF change. */
export function useMarketDataNotice({
  error,
  scope,
  symbol,
  timeframe,
  history,
  retry,
}: {
  error: string | null | undefined;
  scope: string;
  symbol: string;
  timeframe: string;
  history?: boolean;
  retry: () => void;
}) {
  const { t } = useI18n();
  const title = history ? t('chartHistoryUnavailable') : t('chartDataUnavailable');
  const reason = /unsupported timeframe/i.test(error ?? '')
    ? t('timeframeUnavailable')
    : t('chartDataRetryHint');
  const retryLabel = t('retry');
  const current = useRef(retry);
  useEffect(() => {
    current.current = retry;
  }, [retry]);
  useEffect(() => {
    if (!error) {
      notifications.dismissScope(scope);

      return;
    }
    notifications.error(title, `${symbol} · ${timeframe}. ${reason}`, {
      scope,
      action: { label: retryLabel, onPress: () => current.current() },
    });

    return () => notifications.dismissScope(scope);
  }, [error, scope, symbol, timeframe, title, reason, retryLabel]);
}
