import { type BacktestSession } from '../../../services/replayTradingStore.ts';
export function exportBacktestCsv(session: BacktestSession) {
  const rows: (string | number)[][] = [
    [
      'Session',
      'Position ID',
      'Deal ID',
      'Symbol',
      'Side',
      'Lots',
      'Entry time UTC',
      'Exit time UTC',
      'Entry',
      'Exit',
      'Entry Bid',
      'Entry Ask',
      'Exit Bid',
      'Exit Ask',
      'Entry spread',
      'Exit spread',
      'Gross P&L',
      'Fees',
      'Net P&L',
      'Currency',
      'Exit reason',
    ],
    ...session.book.deals.map((d) => [
      session.id,
      d.id,
      d.dealId,
      d.symbol,
      d.side,
      d.quantity,
      new Date(d.openedAt).toISOString(),
      new Date(d.closedAt).toISOString(),
      d.entryPrice,
      d.exitPrice,
      d.entryBid,
      d.entryAsk,
      d.exitBid,
      d.exitAsk,
      d.entryAsk - d.entryBid,
      d.exitAsk - d.exitBid,
      d.grossPnl,
      d.fees,
      d.netPnl,
      session.settings.currency,
      d.reason,
    ]),
  ];
  const csv = rows
    .map((row) =>
      row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(','),
    )
    .join('\r\n');
  const url = URL.createObjectURL(
    new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = `backtest-${session.id.slice(0, 8)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
