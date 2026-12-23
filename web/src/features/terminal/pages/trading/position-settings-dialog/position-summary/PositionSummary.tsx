import type { PositionMetrics } from '../../../../lib/chart-plugins/drawing-tools/position.ts';
import type { PositionSettings } from '../../../../lib/chart-plugins/drawing-tools/positionSettings.ts';
import type { DrawingLine } from '../../constants.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { TerminalText } from '../../../../i18n/TerminalText.tsx';
import { cash } from '../helpers.ts';

export function PositionSummary({
  drawing,
  metrics: m,
  settings: s,
  profit,
  loss,
}: {
  drawing: DrawingLine;
  metrics: PositionMetrics;
  settings: PositionSettings;
  profit: string;
  loss: string;
}) {
  const text = useTerminalText();
  const long = drawing.side !== 'short';
  const rewardHeight = Math.max(
    14,
    Math.min(110, (124 * m.rewardRisk) / (1 + m.rewardRisk)),
  );
  const entryY = long ? 18 + rewardHeight : 142 - rewardHeight;

  return (
    <aside className="hidden w-[220px] shrink-0 overflow-y-auto border-l border-border bg-background/30 p-4 lg:block">
      <div className="mb-3 flex items-center justify-between">
        <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          {text('Live estimate')}
        </span>
        <span className="text-[10px] text-muted-foreground">
          {text(long ? 'LONG' : 'SHORT')}
        </span>
      </div>
      <svg
        aria-label={text('Position style preview')}
        viewBox="0 0 180 160"
        className="mb-4 w-full"
      >
        <defs>
          <linearGradient
            id={`position-preview-profit-${drawing.id}`}
            x1="0"
            y1="0"
            x2="0"
            y2="1"
          >
            <stop
              offset="0"
              stopColor={profit}
              stopOpacity={s.profitOpacity}
            />
            <stop
              offset="1"
              stopColor={profit}
              stopOpacity={s.profitOpacity * 0.25}
            />
          </linearGradient>
        </defs>
        <rect
          x="14"
          y="18"
          width="152"
          height={entryY - 18}
          fill={
            s.showFills
              ? long
                ? s.fillStyle === 'gradient'
                  ? `url(#position-preview-profit-${drawing.id})`
                  : profit
                : loss
              : 'none'
          }
          fillOpacity={
            s.fillStyle === 'gradient' && long
              ? 1
              : long
                ? s.profitOpacity
                : s.lossOpacity
          }
          stroke={s.showBorders ? (long ? profit : loss) : 'none'}
          strokeOpacity={s.borderOpacity}
        />
        <rect
          x="14"
          y={entryY}
          width="152"
          height={142 - entryY}
          fill={s.showFills ? (long ? loss : profit) : 'none'}
          fillOpacity={long ? s.lossOpacity : s.profitOpacity}
          stroke={s.showBorders ? (long ? loss : profit) : 'none'}
          strokeOpacity={s.borderOpacity}
        />
        <path
          d={`M14 ${entryY}h152`}
          stroke={drawing.color}
          strokeDasharray="4 3"
        />
        <text
          x="90"
          y={(18 + entryY) / 2 + 3}
          textAnchor="middle"
          fill="currentColor"
          fontSize="10"
        >
          {long ? 'TARGET' : 'STOP'}
        </text>
        <text
          x="90"
          y={(142 + entryY) / 2 + 3}
          textAnchor="middle"
          fill="currentColor"
          fontSize="10"
        >
          {long ? 'STOP' : 'TARGET'}
        </text>
      </svg>
      <div className="mb-4 rounded border border-border bg-card p-3">
        <div className="text-[10px] text-muted-foreground">
          {text('Price risk/reward')}
        </div>
        <output
          aria-label={text('Position risk reward')}
          className="mt-1 block text-2xl font-semibold tabular-nums"
        >
          {m.rewardRisk.toFixed(2)}
          <span className="ml-1 text-[11px] font-normal text-muted-foreground">R</span>
        </output>
      </div>
      <dl className="space-y-3 text-[11px]">
        {(
          [
            [
              'Quantity (lots)',
              m.quantity.toFixed(
                Math.max(0, Math.min(8, drawing.quantityPrecision ?? 2)),
              ),
              'Position quantity',
            ],
            ['Risk budget', cash(m.riskBudget), 'Position risk budget'],
            ['Loss at stop', cash(m.risk), 'Position stop loss'],
            ['Profit at target', cash(m.reward), 'Position target profit'],
            ['Net R/R', m.netRewardRisk.toFixed(2), 'Position net risk reward'],
            ['Margin', cash(m.margin), 'Position margin'],
            ['Estimated costs', cash(m.costs), 'Position costs'],
          ] as const
        ).map(([label, value, accessible]) => (
          <div
            key={label}
            className="flex items-center justify-between gap-2"
          >
            <dt className="text-muted-foreground">{label}</dt>
            <dd>
              <output
                aria-label={accessible}
                className="font-medium tabular-nums"
              >
                {value}
              </output>
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 border-t border-border pt-3 text-[10px] leading-4 text-muted-foreground">
        <TerminalText
          label={
            'Quantity rounds down to the configured step. Costs include round-trip commission and slippage on both sides.'
          }
        />
      </p>
    </aside>
  );
}
