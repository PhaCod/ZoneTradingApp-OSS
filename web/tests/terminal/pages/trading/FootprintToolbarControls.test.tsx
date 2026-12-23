import { userEvent } from '../../../hero-interactions.ts';
import { storage as localStorage } from '../../../terminal-storage.ts';
import { act, render, renderHook, screen } from '@testing-library/react';

import { describe, expect, it, vi } from 'vitest';
import { FootprintToolbarControls } from '../../../../src/features/terminal/pages/trading/footprint-toolbar-controls/FootprintToolbarControls.tsx';
import {
  bindFootprintActions,
  publishFootprintStatus,
  setFootprintRows,
  useFootprintRows,
} from '../../../../src/features/terminal/pages/trading/footprintState.ts';

describe('footprint toolbar', () => {
  it('uses the shared custom dropdown and preserves independent row settings per pane', async () => {
    const user = userEvent.setup();
    render(
      <>
        <div role="toolbar">
          <FootprintToolbarControls scope="toolbar-one" />
        </div>
        <FootprintToolbarControls
          scope="toolbar-two"
          compact
        />
      </>,
    );
    const dropdowns = screen.getAllByRole('button', { name: 'Footprint row ticks' });
    expect(dropdowns[0]).toHaveClass('h-8', 'rounded-md', 'px-2.5');
    expect(dropdowns[0]).not.toHaveClass('border');
    await user.click(dropdowns[0]!);
    await user.click(screen.getByRole('menuitemradio', { name: '25 ticks / row' }));
    expect(dropdowns[0]).toHaveTextContent('25 ticks');
    expect(dropdowns[1]).toHaveTextContent('Auto');
    expect(localStorage.getItem('footprint-row-ticks:toolbar-one')).toBe('25');
    expect(
      screen
        .getAllByRole('group', { name: 'Footprint controls' })[0]
        ?.closest('[role="toolbar"]'),
    ).not.toBeNull();
    await user.click(dropdowns[0]!);
    expect(screen.getByRole('menu')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
  it('connects toolbar status, fit and retry to the active chart and clears disposed runtime actions', async () => {
    const user = userEvent.setup();
    const fit = vi.fn();
    const retry = vi.fn();
    let release = () => {};
    act(() => {
      release = bindFootprintActions('toolbar-live', fit, retry);
      publishFootprintStatus('toolbar-live', {
        description: 'Down × Up · quote tick estimate',
        status: 'Tick history unavailable',
        needsFit: true,
        canRetry: true,
      });
    });
    render(<FootprintToolbarControls scope="toolbar-live" />);
    // The description is a shared tooltip, never a native title.
    const source = screen.getByText('Tick estimate');
    expect(source).not.toHaveAttribute('title');
    expect(source.closest('[data-slot="tooltip-trigger"]')).not.toBeNull();
    expect(
      screen.getByRole('status', { name: 'Footprint data status' }),
    ).toHaveTextContent('Tick history unavailable');
    await user.click(screen.getByRole('button', { name: 'Fit footprint columns' }));
    await user.click(screen.getByRole('button', { name: 'Retry footprint data' }));
    expect(fit).toHaveBeenCalledOnce();
    expect(retry).toHaveBeenCalledOnce();
    act(() => release());
    expect(
      screen.queryByRole('button', { name: 'Retry footprint data' }),
    ).not.toBeInTheDocument();
  });
  it('does not re-render row subscribers when only loading status changes', () => {
    const renders = vi.fn();
    renderHook(() => {
      renders();

      return useFootprintRows('toolbar-render');
    });
    const count = renders.mock.calls.length;
    act(() =>
      publishFootprintStatus('toolbar-render', {
        description: '',
        status: 'Loading 1/10',
        needsFit: false,
        canRetry: false,
      }),
    );
    expect(renders).toHaveBeenCalledTimes(count);
    act(() => setFootprintRows('toolbar-render', 10));
    expect(renders.mock.calls.length).toBeGreaterThan(count);
  });
});
