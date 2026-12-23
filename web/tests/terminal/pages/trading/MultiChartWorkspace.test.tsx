import type * as MockModule0 from '../../../../src/features/terminal/hooks/useChartPreferences.ts';
import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { storage as localStorage } from '../../../terminal-storage.ts';
import type { ComponentProps, ReactNode } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSymbolChartPreset,
  getSymbolChartPreset,
  setDefaultSymbolChartPreset,
} from '../../../../src/features/terminal/services/chartSymbolPresets.ts';
import { MultiChartWorkspace } from '../../../../src/features/terminal/pages/trading/multi-chart-workspace/MultiChartWorkspace.tsx';

const fixtures = vi.hoisted(() => ({
  candles: [
    { time: 1_700_000_000, open: 10, high: 12, low: 9, close: 11, volume: 1 },
    { time: 1_700_000_300, open: 11, high: 13, low: 10, close: 12, volume: 2 },
  ],
  empty: [],
  state: {
    isReplaying: false,
    replayPaused: true,
    replaySpeed: 1,
    replayStep: 'chart',
    replayCursorTimestamp: null,
    replayVersion: 0,
    ticks: {},
    liveCandleUpdates: {},
    setChartLayoutSymbols: vi.fn(),
    setMultiChartMode: vi.fn(),
  },
}));
vi.mock('../../../../src/features/terminal/services/store/store.tsx', () => ({
  useTradingStore: (select: (state: typeof fixtures.state) => unknown) =>
    select(fixtures.state),
  useAuthStore: Object.assign(
    (select: (state: { user: null }) => unknown) => select({ user: null }),
    { getState: () => ({ user: null }) },
  ),
}));
vi.mock('../../../../src/features/terminal/services/queries.ts', () => ({
  useCandles: () => ({ data: fixtures.candles, isPlaceholderData: false }),
}));
vi.mock('../../../../src/features/terminal/hooks/useChartDrawings.ts', () => ({
  useChartDrawings: () => ({ drawings: fixtures.empty }),
}));
vi.mock(
  '../../../../src/features/terminal/hooks/useChartPreferences.ts',
  async (importOriginal) => ({
    ...(await importOriginal<typeof MockModule0>()),
    useChartPreferences: () => ({
      drawingToolbarStick: false,
      drawingToolbarDock: 'left',
      drawingToolbarOrientation: 'vertical',
    }),
  }),
);
vi.mock('../../../../src/features/terminal/pages/trading/useReplayHistory.ts', () => ({
  useReplayHistory: () => ({ candles: fixtures.empty, loading: false }),
}));
vi.mock(
  '../../../../src/features/terminal/pages/trading/useFineReplayCandles.ts',
  () => ({
    useFineReplayCandles: (candles: unknown[]) => ({
      candles,
      loading: false,
      noTicks: false,
    }),
  }),
);
vi.mock(
  '../../../../src/features/terminal/pages/trading/drawing-tool-rail/DrawingToolRail.tsx',
  () => ({
    DrawingToolRail: ({
      accessory,
      magnetMode,
      onCycleMagnet,
    }: {
      accessory?: ReactNode;
      magnetMode?: string;
      onCycleMagnet?: () => void;
    }) => (
      <div
        role="toolbar"
        aria-label="Drawing toolbar"
      >
        {onCycleMagnet && (
          <button
            aria-label={`Magnet: ${magnetMode}`}
            onClick={onCycleMagnet}
          >
            Magnet
          </button>
        )}
        {accessory}
      </div>
    ),
  }),
);
vi.mock(
  '../../../../src/features/terminal/pages/trading/chart-panel/ChartPanel.tsx',
  () => ({
    ChartPanel: ({
      chartType,
      timeframe,
      activeIndicators,
      chartPreferencesProfileId,
    }: {
      chartType: string;
      timeframe: string;
      activeIndicators: string[];
      chartPreferencesProfileId?: string;
    }) => (
      <div
        data-testid="chart-panel"
        data-type={chartType}
        data-timeframe={timeframe}
        data-indicators={activeIndicators.join(',')}
        data-preset={chartPreferencesProfileId}
      />
    ),
  }),
);

const props: ComponentProps<typeof MultiChartWorkspace> = {
  layout: '4',
  replayPickerActive: false,
  onReplayTimelineChange: vi.fn(),
  onReplayActivated: vi.fn(),
  onReplayPicked: vi.fn(),
  selectedSymbol: 'EURUSD',
  timeframe: '15m',
  symbols: [],
  isDark: false,
  drawingTool: 'none',
  activeIndicators: [],
  activePlugins: [],
  magnetMode: 'none',
  stayInDrawingMode: false,
  onDrawingComplete: vi.fn(),
  onDrawingToolSelect: vi.fn(),
  positions: [],
  orders: [],
  accountId: null,
  accountEquity: 0,
};
const chartTypes = () =>
  screen.getAllByTestId('chart-panel').map((panel) => panel.dataset.type);

describe('independent chart types in a multi chart workspace', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  it('shares the navbar Magnet state with the common drawing toolbar', async () => {
    const cycle = vi.fn();
    const user = userEvent.setup();
    const view = render(
      <MultiChartWorkspace
        {...props}
        magnetMode="weak"
        onCycleMagnet={cycle}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Magnet: weak' }));
    expect(cycle).toHaveBeenCalledOnce();
    view.rerender(
      <MultiChartWorkspace
        {...props}
        magnetMode="strong"
        onCycleMagnet={cycle}
      />,
    );
    expect(
      screen
        .getByRole('button', { name: 'Magnet: strong' })
        .closest('[aria-label="Drawing toolbar"]'),
    ).not.toBeNull();
  });
  it('toggles footprint in the active pane and remembers its previous type across focus changes', async () => {
    const user = userEvent.setup();
    render(<MultiChartWorkspace {...props} />);
    const panels = screen.getAllByTestId('chart-panel');
    const first = panels[0]!.closest('section')!;
    const second = panels[1]!.closest('section')!;
    fireEvent.pointerDown(second);
    await user.keyboard('lf');
    expect(chartTypes()).toEqual(['candles', 'footprint', 'candles', 'candles']);
    fireEvent.pointerDown(first);
    await user.keyboard('f');
    expect(chartTypes()).toEqual(['footprint', 'footprint', 'candles', 'candles']);
    expect(screen.getAllByRole('group', { name: 'Footprint controls' })).toHaveLength(1);
    expect(
      screen
        .getByRole('button', { name: 'Footprint row ticks' })
        .closest('[aria-label="Drawing toolbar"]'),
    ).not.toBeNull();
    fireEvent.pointerDown(second);
    await user.keyboard('f');
    expect(chartTypes()).toEqual(['footprint', 'line', 'candles', 'candles']);
    const saved = JSON.parse(localStorage.getItem('multi-chart-workspace')!);
    expect(saved.slots[0].chartType).toBe('footprint');
  });
  it('reports the focused symbol and replay inclusion for the main order panel without changing other panes', () => {
    const slots = Array.from({ length: 4 }, (_, i) => ({
      id: `chart-${i + 1}`,
      symbol: i === 1 ? 'XAUUSD' : 'EURUSD',
      timeframe: '5m',
      chartType: 'candles',
      replay: i === 1,
      indicators: [],
    }));
    localStorage.setItem('multi-chart-workspace', JSON.stringify({ slots }));
    const focused = vi.fn();
    render(
      <MultiChartWorkspace
        {...props}
        onFocusedChartChange={focused}
      />,
    );
    expect(focused).toHaveBeenLastCalledWith({ symbol: 'EURUSD', replay: false });
    fireEvent.pointerDown(screen.getAllByTestId('chart-panel')[1]!.closest('section')!);
    expect(focused).toHaveBeenLastCalledWith({ symbol: 'XAUUSD', replay: true });
    expect(chartTypes()).toEqual(['candles', 'candles', 'candles', 'candles']);
  });

  it("applies the default preset for each pane's symbol and timeframe", async () => {
    const preset = createSymbolChartPreset({
      id: 'xau-15m-default',
      name: 'XAUUSD default',
      symbol: 'XAUUSD',
      chartType: 'line',
      indicators: ['RSI'],
      preferences: {},
    });
    setDefaultSymbolChartPreset('XAUUSD', '15m', preset.id);
    const slots = Array.from({ length: 4 }, (_, index) => ({
      id: `chart-${index + 1}`,
      symbol: index === 1 ? 'XAUUSD' : 'EURUSD',
      timeframe: '15m',
      chartType: 'candles',
      replay: false,
      indicators: [],
    }));
    localStorage.setItem('multi-chart-workspace', JSON.stringify({ slots }));

    render(<MultiChartWorkspace {...props} />);

    await waitFor(() => {
      expect(screen.getAllByTestId('chart-panel')[1]).toHaveAttribute(
        'data-type',
        'line',
      );
      expect(screen.getAllByTestId('chart-panel')[1]).toHaveAttribute(
        'data-indicators',
        'RSI',
      );
      expect(screen.getAllByTestId('chart-panel')[1]).toHaveAttribute(
        'data-preset',
        preset.id,
      );
    });
  });

  it('uses shared settings for panes without a named preset', () => {
    render(<MultiChartWorkspace {...props} />);

    const profiles = screen
      .getAllByTestId('chart-panel')
      .map((panel) => panel.getAttribute('data-preset'));
    expect(profiles).toHaveLength(4);
    expect(profiles.every((profile) => profile?.startsWith('chart-context:'))).toBe(true);
    expect(new Set(profiles).size).toBe(4);
  });
  it('applies each destination TF default through keyboard switching without overwriting the source preset', async () => {
    const user = userEvent.setup();
    createSymbolChartPreset({
      id: 'five',
      name: 'Five',
      symbol: 'EURUSD',
      chartType: 'candles',
      indicators: ['EMA'],
      preferences: {},
    });
    createSymbolChartPreset({
      id: 'hour',
      name: 'Hour',
      symbol: 'EURUSD',
      chartType: 'line',
      indicators: ['RSI'],
      preferences: {},
    });
    setDefaultSymbolChartPreset('EURUSD', '5m', 'five');
    setDefaultSymbolChartPreset('EURUSD', '1h', 'hour');
    render(
      <MultiChartWorkspace
        {...props}
        timeframe="5m"
      />,
    );
    const panels = screen.getAllByTestId('chart-panel');
    fireEvent.pointerDown(panels[0]!.closest('section')!);
    await user.keyboard('h1{Enter}');
    expect(panels[0]).toHaveAttribute('data-preset', 'hour');
    expect(panels[0]).toHaveAttribute('data-indicators', 'RSI');
    expect(panels[1]).toHaveAttribute('data-preset', 'five');
    expect(getSymbolChartPreset('five')).toMatchObject({
      chartType: 'candles',
      indicators: ['EMA'],
    });
    await user.keyboard('m5{Enter}');
    expect(panels[0]).toHaveAttribute('data-preset', 'five');
    expect(panels[0]).toHaveAttribute('data-type', 'candles');
  });
  it('does not reapply a default over an explicit Shared selection until the TF is reentered', async () => {
    const user = userEvent.setup();
    createSymbolChartPreset({
      id: 'five',
      name: 'Five',
      symbol: 'EURUSD',
      chartType: 'line',
      indicators: ['EMA'],
      preferences: {},
    });
    setDefaultSymbolChartPreset('EURUSD', '5m', 'five');
    render(
      <MultiChartWorkspace
        {...props}
        timeframe="5m"
      />,
    );
    const first = screen.getAllByTestId('chart-panel')[0]!;
    await user.click(screen.getAllByRole('button', { name: 'Chart preset' })[0]!);
    await user.click(screen.getByRole('menuitem', { name: 'Shared settings' }));
    expect(first.getAttribute('data-preset')).toMatch(/^chart-context:/);
    fireEvent.pointerDown(first.closest('section')!);
    await user.keyboard('l');
    expect(first.getAttribute('data-preset')).toMatch(/^chart-context:/);
    await user.keyboard('h1{Enter}');
    await user.keyboard('m5{Enter}');
    expect(first).toHaveAttribute('data-preset', 'five');
  });

  it('routes C/L and interval entry to the focused pane only, including second intervals', async () => {
    const user = userEvent.setup();
    render(<MultiChartWorkspace {...props} />);
    const panels = screen.getAllByTestId('chart-panel');
    const second = panels[1]!.closest('section')!;
    const headerClass = second.querySelector('header')!.className;
    fireEvent.pointerDown(second);
    expect(second).toHaveAttribute('data-active', 'true');
    expect(second.querySelector('header')).toHaveAttribute('class', headerClass);
    expect(second).toHaveClass('outline-none');
    await user.keyboard('l');
    expect(chartTypes()).toEqual(['candles', 'line', 'candles', 'candles']);
    await user.keyboard('h1{Enter}');
    expect(panels[1]).toHaveAttribute('data-timeframe', '1h');
    expect(panels[0]).toHaveAttribute('data-timeframe', '15m');
    await user.keyboard('30s{Enter}');
    expect(panels[1]).toHaveAttribute('data-timeframe', '30s');
    const first = panels[0]!.closest('section')!;
    fireEvent.focus(first);
    await user.keyboard('l');
    await user.click(within(first).getByRole('button', { name: 'Chart timeframe' }));
    await user.click(screen.getByRole('option', { name: /^5s$/ }));
    expect(panels[0]).toHaveAttribute('data-timeframe', '5s');
    expect(panels[1]).toHaveAttribute('data-timeframe', '30s');
    expect(chartTypes()).toEqual(['line', 'line', 'candles', 'candles']);
    const slots = JSON.parse(localStorage.getItem('multi-chart-workspace')!).slots;
    expect(slots[0].timeframe).toBe('5s');
    expect(slots[1].timeframe).toBe('30s');
  });

  it('changes only the selected pane, keeps replay keyboard focus free and persists each choice', async () => {
    const user = userEvent.setup();
    localStorage.setItem('chart-type', 'candles');
    const view = render(<MultiChartWorkspace {...props} />);
    expect(chartTypes()).toEqual(['candles', 'candles', 'candles', 'candles']);
    const first = screen.getAllByRole('button', { name: 'Chart type: Candles' })[0]!;
    await user.click(first);
    await user.click(screen.getByRole('menuitemradio', { name: 'Line' }));
    expect(chartTypes()).toEqual(['line', 'candles', 'candles', 'candles']);
    await waitFor(() => expect(first).not.toHaveFocus());

    await user.click(screen.getAllByRole('button', { name: 'Chart type: Candles' })[1]!);
    await user.click(screen.getByRole('menuitemradio', { name: 'Line' }));
    expect(chartTypes()).toEqual(['line', 'candles', 'line', 'candles']);
    view.unmount();
    render(<MultiChartWorkspace {...props} />);
    expect(chartTypes()).toEqual(['line', 'candles', 'line', 'candles']);
    await user.click(screen.getAllByRole('button', { name: 'Chart type: Line' })[0]!);
    await user.click(screen.getByRole('menuitemradio', { name: 'Candles' }));
    expect(chartTypes()).toEqual(['candles', 'candles', 'line', 'candles']);
  });

  it('restores old workspaces and retains chart type when panes move or layouts change', async () => {
    const user = userEvent.setup();
    const view = render(<MultiChartWorkspace {...props} />);
    const saved = JSON.parse(localStorage.getItem('multi-chart-workspace')!);
    view.unmount();
    saved.slots.forEach((slot: { chartType?: string }) => {
      delete slot.chartType;
    });
    saved.slots[0].chartType = 'line';
    saved.slots[2].chartType = 'unsupported';
    localStorage.setItem('multi-chart-workspace', JSON.stringify(saved));
    const restored = render(<MultiChartWorkspace {...props} />);
    expect(chartTypes()).toEqual(['line', 'candles', 'candles', 'candles']);
    const handles = screen.getAllByLabelText('Drag to move chart');
    fireEvent.dragStart(handles[0]!);
    fireEvent.drop(handles[1]!.closest('section')!);
    expect(chartTypes()).toEqual(['candles', 'line', 'candles', 'candles']);
    restored.rerender(
      <MultiChartWorkspace
        {...props}
        layout="2-columns"
      />,
    );
    expect(chartTypes()).toEqual(['candles', 'line']);
    await user.click(screen.getByRole('button', { name: 'Chart type: Candles' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Line' }));
    restored.rerender(<MultiChartWorkspace {...props} />);
    expect(chartTypes()).toEqual(['line', 'line', 'candles', 'candles']);
  });

  it('preserves the selected side-by-side layout on touch-sized screens', () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    try {
      const { container } = render(
        <MultiChartWorkspace
          {...props}
          layout="2-columns"
        />,
      );
      expect(chartTypes()).toHaveLength(2);
      expect(
        container.querySelector<HTMLDivElement>('div.relative.grid')?.style
          .gridTemplateAreas,
      ).toBe('"a b"');
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        value: originalWidth,
      });
    }
  });

  it('switches named presets independently per pane and persists the selection', async () => {
    const user = userEvent.setup();
    createSymbolChartPreset({
      id: 'xau-one',
      name: 'EURUSD 1',
      symbol: 'EURUSD',
      chartType: 'line',
      indicators: ['EMA'],
      preferences: {},
    });
    createSymbolChartPreset({
      id: 'xau-two',
      name: 'EURUSD 2',
      symbol: 'EURUSD',
      chartType: 'candles',
      indicators: ['RSI'],
      preferences: {},
    });

    render(<MultiChartWorkspace {...props} />);
    const selectors = screen.getAllByRole('button', { name: 'Chart preset' });
    await user.click(selectors[0]!);
    await user.click(screen.getByRole('menuitemradio', { name: /EURUSD 1/ }));
    await user.click(selectors[1]!);
    await user.click(screen.getByRole('menuitemradio', { name: /EURUSD 2/ }));

    const panels = screen.getAllByTestId('chart-panel');
    expect(panels[0]).toHaveAttribute('data-type', 'line');
    expect(panels[0]).toHaveAttribute('data-indicators', 'EMA');
    expect(panels[0]).toHaveAttribute('data-preset', 'xau-one');
    expect(panels[1]).toHaveAttribute('data-type', 'candles');
    expect(panels[1]).toHaveAttribute('data-indicators', 'RSI');
    expect(panels[1]).toHaveAttribute('data-preset', 'xau-two');

    const saved = JSON.parse(localStorage.getItem('multi-chart-workspace')!);
    expect(saved.slots[0].presetId).toBe('xau-one');
    expect(saved.slots[1].presetId).toBe('xau-two');
  });
});
