import { RefreshCw } from 'lucide-react';
import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { SkeletonBlock, Tooltip } from '../../../../../../shared/ui/index.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import type { LiveSnapshot } from '../../../../services/liveTrading.ts';

const amountFormat = new Intl.NumberFormat(undefined, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function AccountSummary({
  account,
  connected,
  mode,
  onRefresh,
}: {
  account: LiveSnapshot['account'] | null;
  connected: boolean;
  mode: 'paper' | 'live';
  onRefresh: () => void;
}) {
  const text = useTerminalText();
  const metrics = [
    { label: 'Balance', value: account?.balance },
    { label: 'Equity', value: account?.equity },
    { label: 'Free margin', value: account?.freeMargin },
  ];
  const refreshLabel = `Refresh ${mode === 'paper' ? 'paper' : 'MT5'} account`;

  return (
    <div className="report-account-summary">
      <div className="report-account-metrics">
        {metrics.map(({ label, value }) => (
          <div
            className="report-account-metric"
            key={label}
          >
            <span>{text(label)}</span>
            {value == null ? (
              <SkeletonBlock
                width={75}
                height={13}
              />
            ) : (
              <strong>
                {amountFormat.format(value)}
                {label === 'Balance' && <small>{account?.currency}</small>}
              </strong>
            )}
          </div>
        ))}
      </div>
      <div className="report-account-connection">
        <span
          className="report-connection-dot"
          data-connected={connected}
          aria-hidden="true"
        />
        <span className="report-connection-label">
          {text(connected ? 'Connected' : 'Reconnecting…')}
        </span>
        <Tooltip
          content={refreshLabel}
          placement="top"
          delay={180}
          closeDelay={0}
          offset={6}
          wrapTrigger
          triggerClassName="report-action-trigger"
        >
          <ControlButton
            type="button"
            aria-label={refreshLabel}
            className="report-refresh"
            onClick={onRefresh}
          >
            <RefreshCw
              size={13}
              strokeWidth={1.7}
              aria-hidden="true"
            />
          </ControlButton>
        </Tooltip>
      </div>
    </div>
  );
}
