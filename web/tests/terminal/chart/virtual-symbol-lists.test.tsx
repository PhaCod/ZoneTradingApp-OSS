import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { VirtualList } from '../../../src/shared/ui/virtual-list/VirtualList.tsx';
import { Button } from '../../../src/shared/ui/button/Button.tsx';
import { SymbolSearchDialog } from '../../../src/features/terminal/pages/trading/symbol-search-dialog/SymbolSearchDialog.tsx';
import { ChartPaneSymbolDropdown } from '../../../src/features/terminal/pages/trading/chart-pane-selectors/ChartPaneSelectors.tsx';
import type { Symbol } from '../../../src/features/terminal/services/schemas.ts';

const symbols = Array.from({ length: 5000 }, (_, index) => ({
  id: `SYMBOL${String(index).padStart(4, '0')}`,
  name: `SYMBOL${String(index).padStart(4, '0')}`,
  source: 'mt5',
  displayName: `Instrument ${index}`,
}));

describe('large symbol collections', () => {
  it('keeps rows bounded and focuses the last item before keyboard selection', async () => {
    const user = userEvent.setup();
    const choose = vi.fn();
    render(
      <VirtualList
        items={symbols}
        rowHeight={52}
        label="Symbols"
        getKey={(item) => item.id}
      >
        {(item) => <Button onPress={() => choose(item.id)}>{item.name}</Button>}
      </VirtualList>,
    );
    const first = await screen.findByRole('button', { name: 'SYMBOL0000' });
    await user.click(first);
    // jsdom has no scrolling layout; provide its viewport's scroll implementation.
    const viewport = screen.getByRole('region', { name: 'Symbols' });
    Object.defineProperty(viewport, 'clientHeight', { value: 240 });
    Object.defineProperty(viewport, 'scrollTo', {
      value: ({ top }: ScrollToOptions) => {
        viewport.scrollTop = top ?? 0;
        fireEvent.scroll(viewport);
      },
    });
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: 'SYMBOL0001' })).toHaveFocus();
    await user.keyboard('{End}');
    const last = await screen.findByRole('button', { name: 'SYMBOL4999' });
    await waitFor(() => expect(last).toHaveFocus());
    expect(screen.getAllByRole('button').length).toBeLessThan(24);
    await user.keyboard('{Enter}');
    expect(choose).toHaveBeenLastCalledWith('SYMBOL4999');
  });

  it('quick/ICT search no longer cuts off a symbol after the first hundred', async () => {
    const choose = vi.fn();
    const { rerender } = render(
      <SymbolSearchDialog
        query=""
        symbols={symbols}
        onQueryChange={vi.fn()}
        onSelect={choose}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getAllByRole('button').length).toBeLessThan(30);
    rerender(
      <SymbolSearchDialog
        query="SYMBOL4999"
        symbols={symbols}
        onQueryChange={vi.fn()}
        onSelect={choose}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    const result = await screen.findByRole('button', { name: /Symbol SYMBOL4999/ });
    fireEvent.click(result);
    expect(choose).toHaveBeenCalledWith('SYMBOL4999');
  });

  it('per-pane symbol menus window all broker results', async () => {
    const choose = vi.fn();
    render(
      <ChartPaneSymbolDropdown
        symbols={symbols as Symbol[]}
        value="SYMBOL0000"
        onChange={choose}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Chart symbol' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole('button').length).toBeLessThan(40);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Search symbols' }), {
      target: { value: 'SYMBOL4999' },
    });
    const result = await within(dialog).findByRole('button', { name: /SYMBOL4999/ });
    fireEvent.click(result);
    expect(choose).toHaveBeenCalledWith('SYMBOL4999');
  });
});
