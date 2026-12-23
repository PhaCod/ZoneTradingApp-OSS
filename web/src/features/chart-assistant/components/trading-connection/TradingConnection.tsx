import { RefreshCw } from 'lucide-react';
import { Button, SkeletonBlock } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { useTradingStatus } from './useTradingStatus.ts';
import { assistantError } from '../../model/errors.ts';
import './trading-connection.css';

export function TradingConnection({
  status,
  failure,
  retry,
}: ReturnType<typeof useTradingStatus>) {
  const { t } = useI18n();
  if (!status && !failure) {
    return (
      <div className="trading-connection">
        <SkeletonBlock height={30} />
      </div>
    );
  }
  if (!failure && status?.configured) {
    return null;
  }

  return (
    <div
      className="trading-connection"
      role="status"
    >
      <div>
        <p>{failure ? assistantError(failure, t) : t('assistantTradingNotConfigured')}</p>
      </div>
      <Button
        variant="ghost"
        isIconOnly
        aria-label={t('retry')}
        onPress={retry}
      >
        <RefreshCw size={13} />
      </Button>
    </div>
  );
}
