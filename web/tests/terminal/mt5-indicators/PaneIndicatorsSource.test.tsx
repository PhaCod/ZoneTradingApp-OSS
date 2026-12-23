import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { TerminalIndicatorContext } from '../../../src/features/terminal/integration/IndicatorContext.tsx';
import { PaneIndicators } from '../../../src/features/terminal/components/pane-indicators/PaneIndicators.tsx';
import { createMt5Instance } from '../../../src/features/mt5-indicators/model/instances.ts';
import type { IndicatorInstance } from '../../../src/features/indicators/registry/types.ts';
import { createLayout } from '../../../src/features/workspaces/model.ts';
import { userEvent } from '../../hero-interactions.ts';

vi.mock('../../../src/features/mt5-indicators/model/access.ts', () => ({
  useMt5IndicatorAccess: () => true,
}));
vi.mock('../../../src/features/mt5-indicators/model/library.ts', () => ({
  useMt5Library: () => [
    {
      id: 'aaaaaaaaaaaaaaaa',
      name: 'Glee.ex5',
      size: 1,
      uploadedAt: 0,
      discovered: true,
    },
  ],
  addToMt5Library: () => undefined,
  refreshMt5Library: () => Promise.resolve(),
}));

const mt5 = createMt5Instance({ id: 'aaaaaaaaaaaaaaaa', name: 'Glee.ex5' });

function Harness({ symbol, seen }: { symbol: string; seen: IndicatorInstance[][] }) {
  const [layout, setLayout] = useState(() => {
    const base = createLayout();

    return {
      ...base,
      panes: base.panes.map((pane) => ({ ...pane, symbol, indicators: [mt5] })),
    };
  });

  return (
    <TerminalIndicatorContext.Provider
      value={{
        layout,
        onChange: (paneId, indicators) => {
          seen.push(indicators);
          setLayout((current) => ({
            ...current,
            panes: current.panes.map((pane) =>
              pane.id === paneId ? { ...pane, indicators } : pane,
            ),
          }));
        },
      }}
    >
      <PaneIndicators />
    </TerminalIndicatorContext.Provider>
  );
}

async function openManager() {
  const user = userEvent.setup();
  await user.click(screen.getAllByRole('button', { name: /indicators/i })[0]!);

  return screen.getByRole('dialog');
}

describe('MT5 indicators by data source', () => {
  it('offers import and the imported indicators on MT5 charts', async () => {
    render(
      <Harness
        symbol="XAUUSD"
        seen={[]}
      />,
    );
    const menu = await openManager();
    expect(
      within(menu).getByRole('button', { name: 'Import MT5 indicator (.ex5 / .set)' }),
    ).toBeInTheDocument();
    expect(within(menu).getAllByText('MT5 · Glee').length).toBeGreaterThan(0);
  });

  it('hides them on other sources but keeps them saved on the pane', async () => {
    const seen: IndicatorInstance[][] = [];
    render(
      <Harness
        symbol="binance-futures:XAUUSDT"
        seen={seen}
      />,
    );
    const menu = await openManager();
    expect(
      within(menu).queryByRole('button', { name: 'Import MT5 indicator (.ex5 / .set)' }),
    ).not.toBeInTheDocument();
    expect(within(menu).queryByText('MT5 · Glee')).not.toBeInTheDocument();
    // Adding another indicator must not drop the hidden MT5 instance.
    const user = userEvent.setup();
    await user.click(within(menu).getByRole('button', { name: 'ICT HTF Candles' }));
    expect(seen.at(-1)?.some((instance) => instance.id === mt5.id)).toBe(true);
  });

  it('opens an import dialog that explains .ex5/.set and previews pairing', async () => {
    render(
      <Harness
        symbol="XAUUSD"
        seen={[]}
      />,
    );
    const menu = await openManager();
    const user = userEvent.setup();
    await user.click(
      within(menu).getByRole('button', { name: 'Import MT5 indicator (.ex5 / .set)' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Import MT5 indicator' });
    expect(within(dialog).getByText('.ex5')).toBeInTheDocument();
    expect(within(dialog).getByText('.set')).toBeInTheDocument();
    const drop = within(dialog).getByTestId('mt5-import-drop');
    const files = [
      new File(['x'], 'Glee.ex5'),
      new File(['x'], 'glee.set'),
      new File(['x'], 'notes.txt'),
    ];
    fireEvent.drop(drop, { dataTransfer: { files, types: ['Files'] } });
    expect(
      within(
        await within(dialog).findByRole('list', { name: 'Ready to import' }),
      ).getByText('Glee.ex5'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('Preset of the indicator above')).toBeInTheDocument();
    expect(within(dialog).getByText('Not supported')).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: 'Import to this chart' }),
    ).toBeEnabled();
    // The account's library is listed to add again.
    expect(
      within(within(dialog).getByRole('list', { name: 'Your MT5 indicators' })).getByText(
        'Glee.ex5',
      ),
    ).toBeInTheDocument();
  });
});
