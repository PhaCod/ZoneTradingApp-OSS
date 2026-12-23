import { ArrowDown, ArrowUp, Server } from 'lucide-react';

import { ConfirmationDialog } from '../../../../../shared/ui/index.ts';
import { useI18n } from '../../../../../shared/i18n/useI18n.ts';
import { marketSymbolCode } from '../../../../market-data/source.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { orderPriceInput } from '../smartPrice.ts';
import { TradeRouteNotice } from '../trade-route-notice/TradeRouteNotice.tsx';
import type { OrderReviewState } from './types.ts';

export function OrderReviewDialog({
  review,
  paper,
  sending,
  accountName,
  onCancel,
  onConfirm,
}: {
  review: OrderReviewState | null;
  paper: boolean;
  sending: boolean;
  accountName: (id: string) => string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const text = useTerminalText();
  const { t } = useI18n();
  if (!review) {
    return null;
  }
  const { input, account, mapping, priceOffset } = review;
  const price = (value: number | null | undefined) =>
    orderPriceInput(value, priceOffset) || '—';
  const accounts = review.targetAccounts.length
    ? review.targetAccounts.map(accountName)
    : account
      ? [
          `${text(account.tradeMode === 2 ? 'Live account' : 'Demo account')} #${account.login} · ${account.server}`,
        ]
      : [];

  return (
    <ConfirmationDialog
      isOpen
      title={text(paper ? 'Confirm paper order' : 'Confirm MT5 order')}
      confirmLabel={text(
        sending ? 'Sending…' : paper ? 'Place paper order' : 'Send to MT5',
      )}
      cancelLabel={text('Cancel')}
      closeLabel={text('Close confirmation')}
      busy={sending}
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      <div
        className="confirmation-dialog__summary"
        data-tone={input.side === 'BUY' ? 'success' : 'danger'}
      >
        <span
          className="confirmation-dialog__summary-icon"
          aria-hidden="true"
        >
          {input.side === 'BUY' ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
        </span>
        <div className="confirmation-dialog__identity">
          <strong>{marketSymbolCode(input.instrument.symbol)}</strong>
          <span>
            {text(input.side === 'BUY' ? 'Buy' : 'Sell')} ·{' '}
            {text(input.kind.toLowerCase())}
          </span>
        </div>
        <strong className="confirmation-dialog__amount">
          {input.quantity}
          <small>{text('lots')}</small>
        </strong>
      </div>
      <div>
        <p className="confirmation-dialog__label">{t('copyOrderTarget')}</p>
        <ul className="confirmation-dialog__accounts">
          {accounts.map((name, index) => (
            <li key={index}>
              <Server
                size={13}
                aria-hidden="true"
              />
              <span>{name}</span>
            </li>
          ))}
        </ul>
      </div>
      {mapping && account && (
        <TradeRouteNotice
          symbol={mapping.symbol}
          account={account}
          mapping={mapping}
        />
      )}
      <dl className="confirmation-dialog__details">
        <dt>{text('Entry')}</dt>
        <dd>{input.price == null ? text('Current market') : price(input.price)}</dd>
        <dt>{text('Stop loss')}</dt>
        <dd>{price(input.stopLoss)}</dd>
        <dt>{text('Take profit')}</dt>
        <dd>{price(input.takeProfit)}</dd>
        {input.partialTakeProfits?.map((target, index) => (
          <div
            key={target.id}
            className="contents"
          >
            <dt>
              {text('TP')} {index + 1}
            </dt>
            <dd>
              {price(target.price)} · {target.quantity} {text('lots')}
            </dd>
          </div>
        ))}
      </dl>
      {!!priceOffset && (
        <p className="confirmation-dialog__note">
          {text('Prices shown match the chart offset')} {priceOffset > 0 ? '+' : ''}
          {priceOffset}
          {text('. Broker prices are converted automatically.')}
        </p>
      )}
    </ConfirmationDialog>
  );
}
