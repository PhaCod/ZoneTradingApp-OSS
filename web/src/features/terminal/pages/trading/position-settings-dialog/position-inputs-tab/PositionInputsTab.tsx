import { ControlButton } from '../../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn } from '../../../../lib/utils.ts';
import { DRAWING_CONTROL as CHART_CONTROL } from '../../drawing-settings-controls/styles.ts';
import type { DrawingLine } from '../../constants.ts';
import { ReplayDropdown } from '../../replay-dropdown/ReplayDropdown.tsx';
import { TerminalText } from '../../../../i18n/TerminalText.tsx';
import { NumberField } from '../number-field/NumberField.tsx';
import { Toggle } from '../toggle/Toggle.tsx';
import { Row } from '../row/Row.tsx';
import { Section } from '../section/Section.tsx';
import { cash } from '../helpers.ts';
import type { Props } from './types.ts';

export function PositionInputsTab({
  text,
  drawing,
  patch,
  isLong,
  priceDecimals,
  rangeField,
  m,
  ratio,
}: Props) {
  return (
    <>
      <Section title="Trade setup">
        <Row label="Direction">
          <div
            role="radiogroup"
            aria-label={text('Position direction')}
            className="flex rounded border border-border p-0.5"
          >
            {(['long', 'short'] as const).map((side) => (
              <ControlButton
                key={side}
                type="button"
                role="radio"
                aria-label={text(side === 'long' ? 'Long' : 'Short')}
                aria-checked={drawing.side === side || (side === 'long' && !drawing.side)}
                onClick={() => patch({ side })}
                className={cn(
                  CHART_CONTROL,
                  'capitalize',
                  (isLong ? side === 'long' : side === 'short') &&
                    'bg-primary/10 text-primary',
                )}
              >
                {text(side)}
              </ControlButton>
            ))}
          </div>
        </Row>
        <Row
          label="Entry price"
          hint="Moving entry keeps the stop and target distances"
        >
          <NumberField
            label="Entry price"
            value={drawing.price}
            decimals={priceDecimals}
            onChange={(price) => patch({ price })}
            className="w-40"
          />
        </Row>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {rangeField('target')}
          {rangeField('stop')}
        </div>
        <Row label="Price risk/reward">
          <div className="flex flex-wrap gap-1">
            {[1, 1.5, 2, 3, 5].map((r) => (
              <ControlButton
                key={r}
                type="button"
                aria-label={`${text('Set')} ${r}R ${text('target')}`}
                className={cn(
                  CHART_CONTROL,
                  'px-2',
                  Math.abs(m.rewardRisk - r) < 0.001 && 'bg-primary/10 text-primary',
                )}
                onClick={() => ratio(r)}
              >
                {r}R
              </ControlButton>
            ))}
          </div>
        </Row>
        <Row
          label="Lock price R/R"
          hint="Changing either distance keeps the selected ratio"
        >
          <NumberField
            label="Locked risk reward ratio"
            value={drawing.rewardRiskRatio ?? (m.rewardRisk || 2)}
            min={0.01}
            max={100}
            step={0.1}
            onChange={(rewardRiskRatio) => patch({ rewardRiskRatio })}
          />
          <Toggle
            label="Lock R/R"
            checked={drawing.lockRiskReward ?? false}
            onChange={(lockRiskReward) =>
              patch({
                lockRiskReward,
                rewardRiskRatio: m.rewardRisk > 0 ? m.rewardRisk : 2,
              })
            }
          />
        </Row>
      </Section>
      <Section title="Position sizing">
        <Row label="Account size">
          <NumberField
            label="Account size"
            value={m.account}
            min={0}
            onChange={(accountSize) => patch({ accountSize })}
            className="w-36"
          />
        </Row>
        <Row label="Follow current account">
          <Toggle
            label="Use account equity"
            checked={drawing.accountSize == null}
            onChange={(follow) =>
              patch({
                accountSize: follow ? undefined : m.account,
              })
            }
          />
        </Row>
        <Row label="Sizing mode">
          <ReplayDropdown
            label="Position sizing mode"
            value={drawing.riskMode ?? 'percent'}
            options={[
              { value: 'percent', label: 'Risk %' },
              { value: 'cash', label: 'Risk amount' },
              { value: 'quantity', label: 'Fixed quantity' },
            ]}
            onChange={(riskMode) => {
              const amount = drawing.riskMode === 'quantity' ? m.risk : m.riskBudget;
              patch({
                riskMode: riskMode as DrawingLine['riskMode'],
                ...(riskMode === 'cash'
                  ? { riskAmount: amount }
                  : riskMode === 'quantity'
                    ? { quantity: m.quantity }
                    : {
                        riskPct:
                          m.account > 0
                            ? (amount / m.account) * 100
                            : (drawing.riskPct ?? 1),
                      }),
              });
            }}
            restoreFocus
          />
        </Row>
        {drawing.riskMode === 'cash' ? (
          <Row label="Risk amount">
            <NumberField
              label="Risk amount"
              value={drawing.riskAmount ?? 100}
              min={0}
              onChange={(riskAmount) => patch({ riskAmount })}
            />
          </Row>
        ) : drawing.riskMode === 'quantity' ? (
          <Row label="Quantity (lots)">
            <NumberField
              label="Fixed quantity"
              value={drawing.quantity ?? 1}
              min={0}
              onChange={(quantity) => patch({ quantity })}
            />
          </Row>
        ) : (
          <Row label="Risk per trade (%)">
            <NumberField
              label="Risk percent"
              value={drawing.riskPct ?? 1}
              min={0}
              max={100}
              step={0.1}
              onChange={(riskPct) => patch({ riskPct })}
            />
          </Row>
        )}
        <Row label="Leverage">
          <NumberField
            label="Leverage"
            value={drawing.leverage ?? 1}
            min={1}
            max={10000}
            onChange={(leverage) => patch({ leverage })}
          />
        </Row>
        {m.marginLimited && (
          <p
            role="status"
            className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-600"
          >
            <TerminalText
              label={
                'Quantity is limited by account size and leverage. Actual stop risk is'
              }
            />{' '}
            {cash(m.risk)}.
          </p>
        )}
      </Section>
      <Section title="Contract & execution">
        <Row label="Units per lot">
          <NumberField
            label="Contract units per lot"
            value={drawing.lotSize ?? 1}
            min={0.00000001}
            onChange={(lotSize) => patch({ lotSize })}
          />
        </Row>
        <Row
          label="Point value per unit"
          hint="Account-currency value of a 1.0 price move for one unit"
        >
          <NumberField
            label="Point value"
            value={drawing.pointValue ?? 1}
            min={0.00000001}
            onChange={(pointValue) => patch({ pointValue })}
          />
        </Row>
        <Row label="Minimum price increment">
          <NumberField
            label="Tick size"
            value={drawing.tickSize ?? 0.01}
            min={0.00000001}
            onChange={(tickSize) => patch({ tickSize })}
          />
        </Row>
        <Row label="Quantity step / decimals">
          <NumberField
            label="Quantity step"
            value={drawing.quantityStep ?? 0.01}
            min={0.00000001}
            onChange={(quantityStep) => patch({ quantityStep })}
          />
          <NumberField
            label="Quantity precision"
            value={drawing.quantityPrecision ?? 2}
            min={0}
            max={8}
            step={1}
            onChange={(quantityPrecision) =>
              patch({
                quantityPrecision: Math.round(quantityPrecision),
              })
            }
            className="w-16"
          />
        </Row>
        <Row label="Round-trip commission / lot">
          <NumberField
            label="Commission per lot"
            value={drawing.commissionPerLot ?? 0}
            min={0}
            onChange={(commissionPerLot) => patch({ commissionPerLot })}
          />
        </Row>
        <Row label="Slippage per side (ticks)">
          <NumberField
            label="Slippage ticks"
            value={drawing.slippageTicks ?? 0}
            min={0}
            onChange={(slippageTicks) => patch({ slippageTicks })}
          />
        </Row>
      </Section>
    </>
  );
}
