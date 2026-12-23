import { ConfirmationDialog } from '../../../../../shared/ui/index.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { orderPriceInput } from '../smartPrice.ts';
import type { GridBatchReviewState as Review } from './useGridBatchReview.ts';
import './grid-batch-review.css';
import { TradeRouteNotice } from '../trade-route-notice/TradeRouteNotice.tsx';

/** Lists every grid leg before paper/live placement. */
export function GridBatchReview({
  review,
  sending,
  paper,
  onCancel,
  onConfirm,
}: {
  review: Review | null;
  sending: boolean;
  paper: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const text = useTerminalText();
  const totalLots = Number(
    (review?.inputs.reduce((sum, input) => sum + input.quantity, 0) ?? 0).toFixed(8),
  );
  const price = (value: number | null | undefined) =>
    orderPriceInput(value, review?.priceOffset ?? 0) || '—';

  return (
    <ConfirmationDialog
      isOpen={!!review}
      title={text(paper ? 'Confirm paper grid' : 'Confirm MT5 grid')}
      description={`${text(review?.account.tradeMode === 2 ? 'Live account' : 'Demo account')} #${review?.account.login ?? ''} · ${review?.account.server ?? ''}`}
      busy={sending}
      onCancel={onCancel}
      onConfirm={onConfirm}
      cancelLabel={text('Cancel')}
      closeLabel={text('Close confirmation')}
      confirmLabel={text(
        sending ? 'Sending…' : paper ? 'Place paper grid' : 'Send grid to MT5',
      )}
      className="grid-batch-review"
    >
      {review?.mapping && (
        <TradeRouteNotice
          symbol={review.mapping.symbol}
          account={review.account}
          mapping={review.mapping}
        />
      )}
      <ol
        aria-label="Grid orders to send"
        className="grid-batch-review-legs text-xs font-mono"
      >
        {review?.inputs.map((input, index) => (
          <li key={index}>
            <span>#{index + 1}</span>
            <span>
              {input.side} {text(input.kind.toLowerCase())}
            </span>
            <span>
              {input.price == null ? text('Current market') : price(input.price)}
            </span>
            <span>{input.quantity}</span>
            <span>
              {price(input.stopLoss)} / {price(input.takeProfit)}
            </span>
          </li>
        ))}
      </ol>
      <p className="text-xs text-muted-foreground">
        {review?.inputs.length} <TerminalText label={'orders'} /> · {totalLots}{' '}
        <TerminalText label={'lots'} />.{' '}
        <TerminalText
          label={'Orders are sent one at a time and stop at the first rejection.'}
        />
      </p>
    </ConfirmationDialog>
  );
}
