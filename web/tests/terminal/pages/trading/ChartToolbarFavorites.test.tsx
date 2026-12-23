import { render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLayout } from '../../../../src/features/workspaces/model.ts';
import { TerminalIndicatorContext } from '../../../../src/features/terminal/integration/IndicatorContext.tsx';
import { ChartToolbar } from '../../../../src/features/terminal/pages/trading/chart-toolbar/ChartToolbar.tsx';
import type { DrawingTool } from '../../../../src/features/terminal/pages/trading/constants.ts';
import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
} from '../../../../src/features/terminal/hooks/useChartPreferences.ts';
import { userEvent } from '../../../hero-interactions.ts';

// The account-preference store keeps an in-memory document beside localStorage.
beforeEach(() => {
  updateChartPreferences({ drawingToolFavorites: '' });
});

afterEach(() => {
  localStorage.clear();
});

const noop = () => {};
const baseProps: ComponentProps<typeof ChartToolbar> = {
  selectedSymbol: 'EURUSD',
  symbols: [{ id: 'eur', name: 'EURUSD', category: 'FOREX' }],
  onSymbolChange: noop,
  timeframe: '5m',
  onTimeframeChange: noop,
  activeIndicators: [],
  onToggleIndicator: noop,
  showIndicatorMenu: false,
  onToggleIndicatorMenu: noop,
  drawingTool: 'none',
  onDrawingTool: noop,
  drawings: [],
  onClearDrawings: noop,
  showRightPanel: false,
  onToggleRightPanel: noop,
  theme: 'dark',
  onToggleTheme: noop,
  accentColor: '',
  onAccentColorChange: noop,
  chartLayout: '1',
  onChartLayoutChange: noop,
  onToggleReplay: noop,
};

function Harness({
  onTool,
  plugins,
}: {
  onTool?: (tool: DrawingTool) => void;
  plugins?: { active: string[]; toggle: (id: string) => void };
}) {
  const [tool, setTool] = useState<DrawingTool>('none');
  const [layout] = useState(createLayout);

  return (
    <TerminalIndicatorContext.Provider value={{ layout, onChange: noop }}>
      <ChartToolbar
        {...baseProps}
        drawingTool={tool}
        onDrawingTool={(next) => {
          onTool?.(next);
          setTool(next);
        }}
        activePlugins={plugins?.active}
        onTogglePlugin={plugins?.toggle}
      />
    </TerminalIndicatorContext.Provider>
  );
}

function renderToolbar(children: ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>,
  );
}

describe('chart toolbar favourite drawing tools', () => {
  it('stars a tool without selecting it or closing the menu, then shows it inline', async () => {
    const user = userEvent.setup();
    const onTool = vi.fn();
    renderToolbar(<Harness onTool={onTool} />);
    const toolbar = screen.getByRole('toolbar', { name: 'Chart toolbar' });
    expect(within(toolbar).queryByRole('group', { name: 'Favorites' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Drawing Tools' }));
    const menu = screen.getByRole('menu', { name: 'Drawing tools' });
    const star = within(menu).getByRole('menuitemcheckbox', {
      name: 'Favorite: Rectangle',
    });
    expect(star).toHaveAttribute('aria-checked', 'false');
    await user.click(star);

    expect(onTool).not.toHaveBeenCalled();
    expect(screen.getByRole('menu', { name: 'Drawing tools' })).toBeVisible();
    await waitFor(() =>
      expect(
        within(menu).getByRole('menuitemcheckbox', { name: 'Favorite: Rectangle' }),
      ).toHaveAttribute('aria-checked', 'true'),
    );
    expect(getChartPreferencesFromStorage().drawingToolFavorites).toBe('rectangle');

    await user.keyboard('{Escape}');
    const favorites = await within(toolbar).findByRole('group', { name: 'Favorites' });
    const inline = within(favorites).getByRole('button', { name: 'Rectangle' });
    expect(inline).toHaveAttribute('aria-pressed', 'false');

    await user.click(inline);
    expect(onTool).toHaveBeenLastCalledWith('rectangle');
    expect(within(favorites).getByRole('button', { name: 'Rectangle' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // The menu trigger stays neutral while an inline favourite is active.
    expect(screen.getByRole('button', { name: 'Drawing Tools' })).not.toHaveClass(
      'text-primary',
    );

    await user.click(within(favorites).getByRole('button', { name: 'Rectangle' }));
    expect(onTool).toHaveBeenLastCalledWith('none');
  });

  it('removes a favourite from the menu star', async () => {
    const user = userEvent.setup();
    renderToolbar(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Drawing Tools' }));
    const star = () =>
      within(screen.getByRole('menu', { name: 'Drawing tools' })).getByRole(
        'menuitemcheckbox',
        { name: 'Favorite: Rectangle' },
      );
    expect(star()).toHaveAttribute('aria-checked', 'false');
    await user.click(star());
    await waitFor(() => expect(star()).toHaveAttribute('aria-checked', 'true'));
    await user.click(star());
    await waitFor(() =>
      expect(getChartPreferencesFromStorage().drawingToolFavorites).toBe(''),
    );
    expect(screen.queryByRole('group', { name: 'Favorites' })).toBeNull();
  });
});

describe('chart plugins menu', () => {
  it('keeps checkbox semantics and real plugin labels', async () => {
    const user = userEvent.setup();
    const toggle = vi.fn();
    renderToolbar(<Harness plugins={{ active: ['bands', 'legacy-unknown'], toggle }} />);
    const trigger = screen.getByRole('button', { name: 'Chart Plugins' });
    // Unknown persisted ids are preserved but never counted.
    expect(within(trigger).getByText('1')).toBeInTheDocument();
    await user.click(trigger);
    const menu = screen.getByRole('menu', { name: 'Chart plugins' });
    const bands = within(menu).getByRole('menuitemcheckbox', {
      name: /Bollinger Bands \(20, 2\)/,
    });
    expect(bands).toHaveAttribute('aria-checked', 'true');
    const delta = within(menu).getByRole('menuitemcheckbox', {
      name: /Price delta tooltip/,
    });
    expect(delta).toHaveAttribute('aria-checked', 'false');
    await user.click(delta);
    expect(toggle).toHaveBeenCalledWith('delta-tooltip');
  });
});
