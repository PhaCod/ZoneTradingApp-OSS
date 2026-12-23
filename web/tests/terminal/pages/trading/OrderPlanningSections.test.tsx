import { fireEvent } from '../../../hero-interactions.ts';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClusterActions } from '../../../../src/features/terminal/pages/trading/cluster-actions/ClusterActions.tsx';
import { GridOrderSection } from '../../../../src/features/terminal/pages/trading/grid-order-section/GridOrderSection.tsx';
import { RiskSizingField } from '../../../../src/features/terminal/pages/trading/risk-sizing-field/RiskSizingField.tsx';
import type {
  ClusterPosition,
  ExecutionPort,
} from '../../../../src/features/terminal/services/orderBatch.ts';
import type { ReplayInstrument } from '../../../../src/features/terminal/services/replayBroker.ts';

const instrument: ReplayInstrument = {
  symbol: 'XAUUSD',
  tickSize: 0.01,
  valuePerPrice: 100,
  minLot: 0.01,
  lotStep: 0.01,
  maxLot: 50,
};
const quote = {
  symbol: 'XAUUSD',
  bid: 2000,
  ask: 2000.2,
  timeMs: 1,
  sequence: 0,
  last: 0,
  volume: 0,
};

afterEach(cleanup);

describe('order planning sections', () => {
  it('sizes lots and stop loss from risk money', () => {
    const onLots = vi.fn();
    const onStopLoss = vi.fn();
    render(
      <form>
        <RiskSizingField
          side="BUY"
          entryPrice={2000}
          stopLoss={1995}
          lots={0.2}
          instrument={instrument}
          currency="USD"
          onLots={onLots}
          onStopLoss={onStopLoss}
        />
      </form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'SL from risk money' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Risk money' }), {
      target: { value: '100' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lots from SL' }));
    expect(onLots).toHaveBeenCalledWith(0.2);
    fireEvent.click(screen.getByRole('button', { name: 'SL from lots' }));
    expect(onStopLoss).toHaveBeenCalledWith(1995);
  });

  it('previews a smart grid and places every leg with one group tag', async () => {
    const onPlace = vi.fn(async (inputs: unknown[]) => ({
      steps: [],
      completed: inputs.length,
      failedAt: null,
      error: null,
    }));
    const submit = vi.fn((event: Event) => event.preventDefault());
    const { container } = render(
      <form onSubmit={(event) => submit(event.nativeEvent)}>
        <GridOrderSection
          side="BUY"
          instrument={instrument}
          quote={quote}
          baseLots={0.1}
          digits={2}
          priceOffset={0}
          onPlace={onPlace}
        />
      </form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Grid orders' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Grid first price' }), {
      target: { value: '1999' },
    });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Grid step' }), {
      target: { value: '1' },
    });
    fireEvent.keyDown(screen.getByRole('spinbutton', { name: 'Grid step' }), {
      key: 'Enter',
    });
    expect(submit).not.toHaveBeenCalled();
    expect(container.querySelectorAll('[aria-label="Grid preview"] li')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Place buy grid' }));
    await waitFor(() => expect(onPlace).toHaveBeenCalledTimes(1));
    const inputs = onPlace.mock.calls[0]![0] as {
      kind: string;
      price: number;
      group: string;
    }[];
    expect(inputs.map((input) => [input.kind, input.price])).toEqual([
      ['LIMIT', 1999],
      ['LIMIT', 1998],
      ['LIMIT', 1997],
    ]);
    expect(new Set(inputs.map((input) => input.group)).size).toBe(1);
    expect(inputs[0]!.group).toMatch(/^[A-Z0-9]{6}$/);
  });

  it('needs a second click before moving every buy leg to the basket BE', async () => {
    const execute = vi.fn(async () => 'ok');
    const port: ExecutionPort = { place: vi.fn(), execute };
    const positions: ClusterPosition[] = [
      {
        id: '1',
        side: 'BUY',
        quantity: 0.1,
        entryPrice: 1990,
        stopLoss: null,
        takeProfit: null,
        instrument,
      },
      {
        id: '2',
        side: 'BUY',
        quantity: 0.3,
        entryPrice: 1994,
        stopLoss: null,
        takeProfit: null,
        instrument,
      },
    ];
    render(
      <div className="terminal-order-ticket">
        <ClusterActions
          symbol="XAUUSD"
          positions={positions}
          quote={quote}
          currency="USD"
          digits={2}
          priceOffset={0}
          port={port}
        />
      </div>,
    );
    const button = screen.getByRole('button', { name: 'Buy cluster break-even' });
    fireEvent.click(button);
    expect(execute).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    expect(execute).toHaveBeenNthCalledWith(1, {
      type: 'modify',
      id: '1',
      changes: { stopLoss: 1993 },
    });
  });
});
