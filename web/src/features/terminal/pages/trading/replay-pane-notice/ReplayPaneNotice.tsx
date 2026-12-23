import { History, LoaderCircle } from 'lucide-react';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { TF_INTERVAL_MS, type Timeframe } from '../constants.ts';
import './replay-pane-notice.css';

/** Explains an empty replay pane instead of leaving it blank. */
export function ReplayPaneNotice({
  visible,
  loading,
  timeframe,
}: {
  /** The pane is replaying and has no candle up to the cursor. */
  visible: boolean;
  loading: boolean;
  timeframe: Timeframe;
}) {
  const text = useTerminalText();
  if (!visible) {
    return null;
  }
  const secondTimeframe = (TF_INTERVAL_MS[timeframe] ?? 60_000) < 60_000;
  const Icon = loading ? LoaderCircle : History;

  return (
    <div
      className="replay-pane-notice"
      role="status"
    >
      <Icon
        className="replay-pane-notice__icon"
        data-loading={loading || undefined}
        aria-hidden="true"
      />
      <p className="replay-pane-notice__title">
        {text(loading ? 'Loading replay candles…' : 'No candles at this replay time')}
      </p>
      {!loading && (
        <p className="replay-pane-notice__hint">
          {text(
            secondTimeframe
              ? 'Second candles are built from broker ticks, which are only kept for recent months. Pick a later start or a minute timeframe.'
              : 'The data source has no history this far back. Pick a later start.',
          )}
        </p>
      )}
    </div>
  );
}
