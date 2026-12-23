import { TerminalText } from '../../../../i18n/TerminalText.tsx';
import type { Props } from './types.ts';

export function ReplayProjectedPnl({
  mode,
  preview,
  height,
  seriesRef,
  displayPrice,
  money,
  projected,
  previewLots,
}: Props) {
  return (
    <div
      aria-label={`Projected ${mode} ${preview.field === 'stopLoss' ? 'SL' : preview.field === 'breakEvenTrigger' ? 'BE trigger' : 'TP'}`}
      className="pointer-events-none absolute right-[78px] -translate-y-1/2 rounded-sm border border-border bg-card px-2 py-1 text-[11px] tabular-nums shadow-sm"
      style={{
        top: Math.max(
          20,
          Math.min(
            height - 20,
            Number(seriesRef.current?.priceToCoordinate(preview.price) ?? 20),
          ),
        ),
        color:
          preview.field === 'stopLoss'
            ? '#f23645'
            : preview.field === 'breakEvenTrigger'
              ? '#8b5cf6'
              : '#089981',
      }}
    >
      {preview.field === 'stopLoss'
        ? 'SL'
        : preview.field === 'breakEvenTrigger'
          ? 'BE trigger'
          : 'TP'}{' '}
      {displayPrice(preview.price)} · {money(projected)} · {previewLots}{' '}
      <TerminalText label={'lots'} />
    </div>
  );
}
