import { act, fireEvent, render, screen } from '@testing-library/react';
import { userEvent } from '../../../hero-interactions.ts';
import { describe, expect, it } from 'vitest';

import { ShortcutsTab } from '../../../../src/features/terminal/pages/trading/chart-settings-dialog/shortcuts-tab/ShortcutsTab.tsx';
import { getResolvedBindings } from '../../../../src/features/keyboard-shortcuts/store.ts';

function pressOnWindow(init: KeyboardEventInit) {
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    );
  });
}

describe('shortcuts settings tab', () => {
  it('records a chord, asks before replacing a conflict and rejects reserved chords', async () => {
    const user = userEvent.setup();
    render(<ShortcutsTab />);

    await user.click(screen.getByRole('button', { name: 'Change shortcut: Line chart' }));
    expect(screen.getByText('Press keys…')).toBeInTheDocument();
    pressOnWindow({ code: 'KeyC', key: 'c' });
    expect(screen.getByText('C is already used by Candles chart.')).toBeInTheDocument();
    expect(getResolvedBindings().get('chart.typeLine')).toEqual([{ code: 'KeyL' }]);
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(getResolvedBindings().get('chart.typeLine')).toEqual([{ code: 'KeyC' }]);
    expect(getResolvedBindings().get('chart.typeCandles')).toEqual([]);

    await user.click(
      screen.getByRole('button', { name: 'Change shortcut: Candles chart' }),
    );
    pressOnWindow({ code: 'KeyW', key: 'w', ctrlKey: true });
    expect(screen.getByText('Ctrl+W is reserved by the browser.')).toBeInTheDocument();
    expect(getResolvedBindings().get('chart.typeCandles')).toEqual([]);

    await user.click(
      screen.getByRole('button', { name: 'Reset to default: Candles chart' }),
    );
    expect(getResolvedBindings().get('chart.typeCandles')).toEqual([{ code: 'KeyC' }]);

    await user.click(screen.getByRole('button', { name: 'Reset all shortcuts' }));
    expect(getResolvedBindings().get('chart.typeLine')).toEqual([{ code: 'KeyL' }]);
  });

  it('binds an unbound drawing tool, unbinds, cancels with Escape and filters by search', async () => {
    const user = userEvent.setup();
    render(<ShortcutsTab />);
    await user.click(screen.getByRole('button', { name: 'Change shortcut: Ray' }));
    pressOnWindow({ code: 'KeyY', key: 'y', altKey: true });
    expect(getResolvedBindings().get('drawing.tool.ray')).toEqual([
      { code: 'KeyY', alt: true },
    ]);
    expect(
      screen.getByRole('button', { name: 'Change shortcut: Ray' }),
    ).toHaveTextContent('Alt+Y');

    await user.click(screen.getByRole('button', { name: 'Remove shortcut: Ray' }));
    expect(getResolvedBindings().get('drawing.tool.ray')).toEqual([]);

    await user.click(
      screen.getByRole('button', { name: 'Change shortcut: Undo drawing' }),
    );
    pressOnWindow({ code: 'Escape', key: 'Escape' });
    expect(getResolvedBindings().get('drawing.undo')).toEqual([
      { code: 'KeyZ', mod: true },
    ]);

    fireEvent.change(screen.getByRole('textbox', { name: 'Search shortcuts' }), {
      target: { value: 'replay' },
    });
    expect(
      screen.getByRole('button', { name: 'Change shortcut: Replay step back' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Change shortcut: Undo drawing' }),
    ).not.toBeInTheDocument();
  });
});
