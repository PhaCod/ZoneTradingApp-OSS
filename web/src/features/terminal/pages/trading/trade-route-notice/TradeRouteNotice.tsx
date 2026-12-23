import { Alert } from '../../../../../shared/ui/index.ts';
import { useI18n } from '../../../../../shared/i18n/useI18n.ts';
import type { ResolveResponse } from '../../../../copy-trading/types.ts';
import type { Mt5Account } from '../../../services/liveTrading.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';

/** The chart's feed and the account receiving orders are independent identities. */
export function TradeRouteNotice({
  symbol,
  account,
  mapping,
  error,
  onRetry,
}: {
  symbol: string;
  account: Mt5Account;
  mapping?: ResolveResponse;
  error?: string;
  onRetry?: () => void;
}) {
  const { t } = useI18n();
  const text = useTerminalText();

  return (
    <Alert
      status={error ? 'danger' : mapping?.price?.warning ? 'warning' : 'accent'}
      title={`${t('copyOrderTarget')}: #${account.login} · ${account.server}`}
      action={
        onRetry
          ? { label: error ? t('retry') : t('copyRefresh'), onPress: onRetry }
          : undefined
      }
    >
      <span className="block">
        {t('copyDataSymbol')}: {symbol} → {t('copyTradeSymbol')}:{' '}
        {mapping?.tradeSymbol ?? t('copyLoading')}
      </span>
      <span className="block">{error ? text(error) : t('copySeparateFeedHint')}</span>
      {mapping?.price?.warning && (
        <span className="block">
          {t('copyPriceOffsetTitle')}: {mapping.price.offset}
        </span>
      )}
    </Alert>
  );
}
