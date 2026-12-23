import { createLayout } from '../../../../src/features/workspaces/model.ts';
import { TerminalIndicatorContext } from '../../../../src/features/terminal/integration/IndicatorContext.tsx';
import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { render, screen, within } from '@testing-library/react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { ChartToolbar } from '../../../../src/features/terminal/pages/trading/chart-toolbar/ChartToolbar.tsx';
import {
  ChartPaneIndicatorsDropdown,
  ChartPaneSymbolDropdown,
  ChartPaneTimeframeDropdown,
} from '../../../../src/features/terminal/pages/trading/chart-pane-selectors/ChartPaneSelectors.tsx';
import type { Symbol } from '../../../../src/features/terminal/services/schemas.ts';

const noop = () => {};
const symbols = [
  { id: 'eur', name: 'EURUSD', displayName: 'Euro / US Dollar', category: 'FOREX' },
] as Symbol[];
const props: ComponentProps<typeof ChartToolbar> = {
  selectedSymbol: 'EURUSD',
  symbols,
  onSymbolChange: noop,
  timeframe: '5m',
  onTimeframeChange: noop,
  chartType: 'candles',
  onChartTypeChange: noop,
  activeIndicators: [],
  onToggleIndicator: noop,
  showIndicatorMenu: false,
  onToggleIndicatorMenu: noop,
  drawingTool: 'none',
  onDrawingTool: noop,
  drawings: [],
  onClearDrawings: noop,
  rightPanel: 'watchlist',
  onRightPanel: noop,
  showRightPanel: false,
  onToggleRightPanel: noop,
  theme: 'dark',
  onToggleTheme: noop,
  accentColor: '',
  onAccentColorChange: noop,
  chartLayout: '1',
  onChartLayoutChange: noop,
  onToggleReplay: noop,
  onSetIndicators: noop,
  onSetPlugins: noop,
  activePlugins: [],
  onTogglePlugin: noop,
};

function Toolbar() {
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);

  return (
    <ChartToolbar
      {...props}
      showIndicatorMenu={indicatorsOpen}
      onToggleIndicatorMenu={() => setIndicatorsOpen((open) => !open)}
    />
  );
}

function PanelToolbar() {
  const [panel, setPanel] =
    useState<
      Parameters<NonNullable<ComponentProps<typeof ChartToolbar>['onRightPanel']>>[0]
    >('watchlist');
  const [open, setOpen] = useState(false);

  return (
    <ChartToolbar
      {...props}
      aiTraderEnabled
      rightPanel={panel}
      onRightPanel={setPanel}
      showRightPanel={open}
      onToggleRightPanel={() => setOpen((value) => !value)}
    />
  );
}

function TerminalContext({ children }: { children: ReactNode }) {
  const [layout, setLayout] = useState(createLayout);

  return (
    <TerminalIndicatorContext.Provider
      value={{
        layout,
        onChange: (paneId, indicators) =>
          setLayout((current) => ({
            ...current,
            panes: current.panes.map((pane) =>
              pane.id === paneId ? { ...pane, indicators } : pane,
            ),
          })),
      }}
    >
      {children}
    </TerminalIndicatorContext.Provider>
  );
}

function renderDropdowns(children: ReactNode) {
  const client = new QueryClient();
  const click = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <TerminalContext>
        {children}
        <button
          onPointerDownCapture={(event) => event.stopPropagation()}
          onMouseDownCapture={(event) => event.stopPropagation()}
          onClick={click}
        >
          Chart surface
        </button>
      </TerminalContext>
    </QueryClientProvider>,
  );

  return click;
}

describe('navbar dropdown dismissal', () => {
  it('requests browser fullscreen from the navbar', async () => {
    const user = userEvent.setup();
    const original = Object.getOwnPropertyDescriptor(
      document.documentElement,
      'requestFullscreen',
    );
    const requestFullscreen = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      value: requestFullscreen,
    });
    try {
      renderDropdowns(<Toolbar />);
      await user.click(screen.getByRole('button', { name: 'Enter fullscreen' }));
      expect(requestFullscreen).toHaveBeenCalledOnce();
    } finally {
      if (original) {
        Object.defineProperty(document.documentElement, 'requestFullscreen', original);
      } else {
        Reflect.deleteProperty(document.documentElement, 'requestFullscreen');
      }
    }
  });

  it('keeps footprint controls out of the navigation bar', () => {
    renderDropdowns(
      <ChartToolbar
        {...props}
        chartType="footprint"
      />,
    );
    expect(
      screen.queryByRole('group', { name: 'Footprint controls' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Chart type: Footprint' }),
    ).toBeInTheDocument();
  });
  it('opens an independent ICT module configuration before enabling it', async () => {
    const user = userEvent.setup();
    renderDropdowns(<Toolbar />);
    await user.click(screen.getByRole('button', { name: 'Indicators' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Search indicators' }),
      'ICT Swing',
    );
    await user.click(
      screen.getByRole('button', { name: 'Configure ICT Swing Liquidity' }),
    );
    expect(screen.getByRole('dialog', { name: 'ICT Swing Liquidity' })).toBeVisible();
    expect(screen.queryByRole('listbox', { name: 'Indicators' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close ICT settings' }));
    expect(
      screen.queryByRole('dialog', { name: 'ICT Swing Liquidity' }),
    ).not.toBeInTheDocument();
  });
  it('no longer offers the withdrawn SMC Fusion and Dynamic Profile indicators', async () => {
    const user = userEvent.setup();
    renderDropdowns(<Toolbar />);
    await user.click(screen.getByRole('button', { name: 'Indicators' }));
    expect(
      screen.getByRole('button', { name: 'Configure ICT HTF Candles' }),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Configure SMC Fusion' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Configure Dynamic Profile' }),
    ).toBeNull();
  });
  it.each([
    ['Chart layout', 'dialog', 'Chart layouts'],
    ['Indicators', 'dialog', 'Indicators'],
    ['Drawing Tools', 'menu', 'Drawing tools'],
    ['Chart Plugins', 'menu', 'Chart plugins'],

    ['Chart type: Candles', 'menu', undefined],
  ] as const)(
    'closes %s on the first outside click even when the chart stops propagation',
    async (trigger, role, name) => {
      const user = userEvent.setup();
      const click = renderDropdowns(<Toolbar />);
      const button = screen.getByRole('button', { name: trigger });
      await user.click(button);
      expect(screen.getByRole(role, name ? { name } : undefined)).toBeVisible();
      await user.click(
        screen.getByRole('button', { name: 'Chart surface', hidden: true }),
      );
      expect(
        screen.queryByRole(role, name ? { name } : undefined),
      ).not.toBeInTheDocument();
      expect(click).toHaveBeenCalledTimes(1);
      await user.click(button);
      expect(screen.getByRole(role, name ? { name } : undefined)).toBeVisible();
      await user.keyboard('{Escape}');
      expect(
        screen.queryByRole(role, name ? { name } : undefined),
      ).not.toBeInTheDocument();
    },
  );

  it('keeps the lower toolbar focused on chart controls without a duplicate symbol picker', () => {
    renderDropdowns(<Toolbar />);
    expect(screen.queryByRole('button', { name: 'EURUSD' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '5m' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Indicators' })).toBeVisible();
  });

  it('opens the shared Ctrl+K symbol panel from a multi-chart pane', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderDropdowns(
      <ChartPaneSymbolDropdown
        symbols={symbols}
        value="EURUSD"
        onChange={onChange}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Chart symbol' }));
    const dialog = screen.getByRole('dialog', { name: 'Search symbols' });
    fireEvent(window, new Event('blur'));
    fireEvent(window, new Event('resize'));
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Search symbols' }),
      'eur',
    );
    await user.click(within(dialog).getByRole('button', { name: /EURUSD/ }));
    expect(onChange).toHaveBeenCalledWith('eur');
    expect(
      screen.queryByRole('dialog', { name: 'Search symbols' }),
    ).not.toBeInTheDocument();
  });

  it('keeps multi-chart layouts available', async () => {
    const user = userEvent.setup();
    renderDropdowns(<ChartToolbar {...props} />);
    await user.click(screen.getByRole('button', { name: 'Chart layout' }));

    expect(screen.getByRole('button', { name: 'Single chart' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Two charts side by side' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Four charts' })).toBeEnabled();
  });
});

describe('multi chart header dropdown dismissal', () => {
  it.each(['timeframe', 'indicators'] as const)(
    'keeps %s interactions inside the menu and closes outside',
    async (kind) => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      renderDropdowns(
        kind === 'timeframe' ? (
          <ChartPaneTimeframeDropdown
            value="5m"
            onChange={onChange}
          />
        ) : (
          <ChartPaneIndicatorsDropdown
            indicators={[]}
            onToggle={onChange}
          />
        ),
      );
      await user.click(screen.getByRole('button', { name: `Chart ${kind}` }));
      const list = screen.getByRole('listbox');
      if (kind === 'indicators') {
        await user.click(within(list).getAllByRole('option')[0]!);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(list).toBeVisible();
      }
      await user.click(screen.getByRole('button', { name: 'Chart surface' }));
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: `Chart ${kind}` }));
      fireEvent(window, new Event('resize'));
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    },
  );
});

describe('right panel navigation', () => {
  it('keeps right panel controls out of the navbar', () => {
    renderDropdowns(<PanelToolbar />);
    expect(
      screen.queryByRole('group', { name: 'Workspace panels' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Watchlist' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show panel' })).toBeVisible();
  });
});
