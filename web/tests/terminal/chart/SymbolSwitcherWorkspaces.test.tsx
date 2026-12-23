import { act, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '../../hero-interactions.ts';
import { describe, expect, it, vi } from 'vitest';

import { SymbolSwitcher } from '../../../src/features/chart/components/symbol-switcher/SymbolSwitcher.tsx';
import {
  resetShortcut,
  setShortcutBinding,
} from '../../../src/features/keyboard-shortcuts/index.ts';
import type { MarketSymbol } from '../../../src/features/market-data/api.ts';
import { Input } from '../../../src/shared/ui/index.ts';
import type { WorkspaceRecord } from '../../../src/features/workspaces/types.ts';

function workspace(id: string, name: string, symbol: string): WorkspaceRecord {
  return {
    id,
    revision: 1,
    updatedAt: '2026-12-03T00:00:00Z',
    document: {
      version: 2,
      name,
      layout: {
        version: 1,
        id: `layout-${id}`,
        name,
        arrangement: '1',
        activePaneId: `${id}-pane`,
        panes: [
          {
            id: `${id}-pane`,
            symbol,
            timeframe: '1h',
            chartType: 'candles',
            showGrid: true,
            indicators: [],
            settings: { showBidLine: true, showAskLine: true },
            drawings: [],
            viewport: null,
          },
        ],
      },
    },
  } as WorkspaceRecord;
}

const symbols = [
  { id: 'EURUSD', name: 'EURUSD', source: 'mt5' },
  { id: 'XAUUSD', name: 'XAUUSD', displayName: 'Gold', source: 'mt5' },
] as MarketSymbol[];

Element.prototype.scrollIntoView ??= vi.fn();

describe('symbol switcher workspaces', () => {
  it('opens with the bound shortcut, crosses groups by keyboard and switches workspace', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onSelect = vi.fn();
    render(
      <SymbolSwitcher
        search
        symbol="EURUSD"
        symbols={symbols}
        onChange={onChange}
        workspaces={{
          items: [workspace('a', 'Main', 'EURUSD'), workspace('b', 'Phiên Á', 'XAUUSD')],
          openIds: ['a'],
          activeId: 'a',
          onSelect,
        }}
      />,
    );
    expect(screen.getByRole('button', { name: 'Search symbols' })).toHaveTextContent(
      'Ctrl K',
    );
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'KeyK',
          key: 'k',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const search = await screen.findByRole('textbox', { name: 'Search symbols' });
    await user.type(search, 'phien');
    expect(screen.getByRole('group', { name: 'Workspaces' })).toHaveTextContent(
      'Phiên Á',
    );
    expect(screen.getByRole('group', { name: 'Workspaces' })).toHaveTextContent(
      'XAUUSD · 1h',
    );
    // Diacritic-insensitive: "phien" matches "Phiên Á" and no instrument.
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith('b');
    expect(onChange).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen.queryByRole('textbox', { name: 'Search symbols' }),
      ).not.toBeInTheDocument(),
    );
  });

  it('moves from the workspace group into instruments with the arrow keys', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onSelect = vi.fn();
    render(
      <SymbolSwitcher
        search
        symbol="EURUSD"
        symbols={symbols}
        onChange={onChange}
        workspaces={{
          items: [workspace('a', 'Main', 'EURUSD'), workspace('b', 'Gold', 'XAUUSD')],
          openIds: ['a', 'b'],
          activeId: 'a',
          onSelect,
        }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Search symbols' }));
    const search = await screen.findByRole('textbox', { name: 'Search symbols' });
    await user.type(search, 'gold');
    // Gold (workspace name match) leads, then the XAUUSD instrument (Gold).
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenCalledWith('XAUUSD');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('keeps Enter on a typed symbol choosing the instrument over pane matches', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onSelect = vi.fn();
    render(
      <SymbolSwitcher
        search
        symbol="EURUSD"
        symbols={symbols}
        onChange={onChange}
        workspaces={{
          items: [workspace('a', 'Main', 'EURUSD'), workspace('b', 'Swing', 'XAUUSD')],
          openIds: ['a', 'b'],
          activeId: 'a',
          onSelect,
        }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Search symbols' }));
    const search = await screen.findByRole('textbox', { name: 'Search symbols' });
    await user.type(search, 'xau');
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledWith('XAUUSD');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('never opens search from a field when rebound to a bare key', async () => {
    setShortcutBinding('app.symbolSearch', [{ code: 'KeyQ' }]);
    try {
      render(
        <>
          <Input
            label="Note"
            value=""
            onChange={() => undefined}
          />
          <SymbolSwitcher
            search
            symbol="EURUSD"
            symbols={symbols}
            onChange={vi.fn()}
          />
        </>,
      );
      const field = screen.getByRole('textbox', { name: 'Note' });
      act(() => {
        field.dispatchEvent(
          new KeyboardEvent('keydown', {
            code: 'KeyQ',
            key: 'q',
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(
        screen.queryByRole('textbox', { name: 'Search symbols' }),
      ).not.toBeInTheDocument();
    } finally {
      resetShortcut('app.symbolSearch');
    }
  });
});
