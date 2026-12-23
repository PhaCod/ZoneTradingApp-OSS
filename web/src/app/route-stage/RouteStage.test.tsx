import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ComponentType } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

let gridLoaderMounts = 0;

vi.mock('../../shared/theme/globalDesign.ts', () => ({
  loadGlobalDesign: vi.fn(() => Promise.resolve()),
}));

vi.mock('../../shared/ui/grid-loader/GridLoader.tsx', () => ({
  GridLoader: function MockGridLoader({
    progress,
    exiting,
    onComplete,
  }: {
    progress: number;
    exiting: boolean;
    onComplete: () => void;
  }) {
    useEffect(() => {
      gridLoaderMounts += 1;
    }, []);

    useEffect(() => {
      if (progress === 100) {
        onComplete();
      }
    }, [progress, onComplete]);

    return (
      <div
        data-testid="grid-loader"
        data-progress={String(progress)}
        data-exiting={String(exiting)}
      />
    );
  },
}));

vi.mock('../../features/chart/pages/chart-page/ChartPage.tsx', () => ({
  ChartPage: function MockChartPage({ onReady }: { onReady: () => void }) {
    useEffect(() => {
      onReady();
    }, [onReady]);

    return (
      <div
        className="chart-page"
        data-testid="chart-view"
      >
        Chart View
      </div>
    );
  },
}));

vi.mock('../../features/portfolio/PortfolioPage.tsx', () => ({
  PortfolioPage: function MockPortfolioPage({ onReady }: { onReady: () => void }) {
    useEffect(() => {
      onReady();
    }, [onReady]);

    return <div data-testid="portfolio-view">Portfolio View</div>;
  },
}));

vi.mock('../../features/strategies/StrategiesPage.tsx', () => ({
  StrategiesPage: function MockStrategiesPage({ onReady }: { onReady: () => void }) {
    useEffect(() => {
      onReady();
    }, [onReady]);

    return <div data-testid="strategies-view">Strategies View</div>;
  },
}));

vi.mock('../../features/agent-console/AgentConsolePage.tsx', () => ({
  AgentConsolePage: function MockAgentConsolePage({
    onReady,
  }: {
    onReady: () => void;
  }) {
    useEffect(() => {
      onReady();
    }, [onReady]);

    return <div data-testid="agent-view">Agent Console View</div>;
  },
}));

vi.mock('../../features/agent-console/OAuthCallbackPage.tsx', () => ({
  OAuthCallbackPage: function MockOAuthCallbackPage({
    onReady,
  }: {
    onReady: () => void;
  }) {
    useEffect(() => {
      onReady();
    }, [onReady]);

    return <div data-testid="oauth-view">OAuth Callback View</div>;
  },
}));

describe('RouteStage & AppShell (Issue #91)', () => {
  let RouteStage: ComponentType<{ path: string }>;

  beforeAll(() => {
    if (typeof Element !== 'undefined' && !Element.prototype.getAnimations) {
      Element.prototype.getAnimations = () => [];
    }
    if (typeof HTMLImageElement !== 'undefined') {
      Object.defineProperty(HTMLImageElement.prototype, 'decode', {
        configurable: true,
        writable: true,
        value: vi.fn(() => Promise.resolve()),
      });
    }
  });

  beforeEach(async () => {
    gridLoaderMounts = 0;
    vi.resetModules();
    // Use reduced motion so the initial boot splash exit completes synchronously (0ms).
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const mod = await import('./RouteStage.tsx');
    RouteStage = mod.RouteStage;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('keeps a single persistent AppShell header mounted across /chart, /portfolio, /strategies, and /agent-console with 0 duplicate nav bars', async () => {
    const { rerender } = render(<RouteStage path="/chart" />);

    expect(await screen.findByTestId('chart-view')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByTestId('grid-loader')).not.toBeInTheDocument();
    });

    const initialHeader = screen.getByTestId('app-shell-header');
    const outlet = screen.getByTestId('app-shell-outlet');

    expect(initialHeader).toBeInTheDocument();
    expect(screen.getByAltText('ZoneT logo')).toBeInTheDocument();
    expect(
      screen.getAllByRole('navigation', { name: /workspace navigation/i }),
    ).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^Chart$/i })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(outlet).toHaveClass('min-h-0', 'flex-1', 'overflow-hidden');
    expect(outlet).toHaveAttribute('data-scroll-mode', 'locked');

    const transitions = [
      {
        path: '/portfolio',
        viewId: 'portfolio-view',
        tabName: /^Portfolio$/i,
        scrollMode: 'scroll',
        overflowClass: 'overflow-y-auto',
      },
      {
        path: '/strategies',
        viewId: 'strategies-view',
        tabName: /^Strategies$/i,
        scrollMode: 'scroll',
        overflowClass: 'overflow-y-auto',
      },
      {
        path: '/agent-console',
        viewId: 'agent-view',
        tabName: /^AI Agent$/i,
        scrollMode: 'scroll',
        overflowClass: 'overflow-y-auto',
      },
      {
        path: '/chart',
        viewId: 'chart-view',
        tabName: /^Chart$/i,
        scrollMode: 'locked',
        overflowClass: 'overflow-hidden',
      },
    ] as const;

    for (const step of transitions) {
      rerender(<RouteStage path={step.path} />);
      expect(await screen.findByTestId(step.viewId)).toBeInTheDocument();

      // Exact same header DOM node — never remounted across workspace switches.
      expect(screen.getByTestId('app-shell-header')).toBe(initialHeader);
      // Zero duplicate workspace nav bars.
      expect(
        screen.getAllByRole('navigation', { name: /workspace navigation/i }),
      ).toHaveLength(1);
      expect(screen.getByRole('button', { name: step.tabName })).toHaveAttribute(
        'aria-current',
        'page',
      );

      const currentOutlet = screen.getByTestId('app-shell-outlet');
      expect(currentOutlet).toHaveClass('min-h-0', 'flex-1', step.overflowClass);
      expect(currentOutlet).toHaveAttribute('data-scroll-mode', step.scrollMode);
    }
  });

  it('runs initial GridLoader splash ONCE and never re-triggers it when switching routes', async () => {
    const { rerender, unmount } = render(<RouteStage path="/chart" />);

    expect(await screen.findByTestId('chart-view')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByTestId('grid-loader')).not.toBeInTheDocument();
    });
    expect(gridLoaderMounts).toBe(1);

    rerender(<RouteStage path="/portfolio" />);
    expect(await screen.findByTestId('portfolio-view')).toBeInTheDocument();
    expect(screen.queryByTestId('grid-loader')).not.toBeInTheDocument();

    rerender(<RouteStage path="/strategies" />);
    expect(await screen.findByTestId('strategies-view')).toBeInTheDocument();
    expect(screen.queryByTestId('grid-loader')).not.toBeInTheDocument();

    rerender(<RouteStage path="/agent-console" />);
    expect(await screen.findByTestId('agent-view')).toBeInTheDocument();
    expect(screen.queryByTestId('grid-loader')).not.toBeInTheDocument();

    rerender(<RouteStage path="/chart" />);
    expect(await screen.findByTestId('chart-view')).toBeInTheDocument();
    expect(screen.queryByTestId('grid-loader')).not.toBeInTheDocument();

    // Even if RouteStage remounts later in the same session, GridLoader must not flash again.
    unmount();
    render(<RouteStage path="/strategies" />);
    expect(await screen.findByTestId('strategies-view')).toBeInTheDocument();
    expect(screen.queryByTestId('grid-loader')).not.toBeInTheDocument();
    expect(gridLoaderMounts).toBe(1);
  });

  it('uses min-h-0 flex-1 transition container and completes prefetched route switches in under 100ms', async () => {
    const { rerender } = render(<RouteStage path="/chart" />);

    expect(await screen.findByTestId('chart-view')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByTestId('grid-loader')).not.toBeInTheDocument();
    });

    // Hovering workspace nav prefetches all workspace route chunks into viewCache.
    fireEvent.pointerEnter(
      screen.getByRole('navigation', { name: /workspace navigation/i }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));

    const routeSequence = [
      { path: '/portfolio', viewId: 'portfolio-view' },
      { path: '/strategies', viewId: 'strategies-view' },
      { path: '/agent-console', viewId: 'agent-view' },
      { path: '/chart', viewId: 'chart-view' },
    ] as const;

    for (const target of routeSequence) {
      const start = performance.now();
      rerender(<RouteStage path={target.path} />);
      expect(await screen.findByTestId(target.viewId)).toBeInTheDocument();
      const elapsedMs = performance.now() - start;

      expect(elapsedMs).toBeLessThan(100);
      expect(screen.getByTestId('app-shell-outlet')).toHaveClass('min-h-0', 'flex-1');
      expect(screen.getByTestId('route-transition-pane')).toHaveAttribute(
        'data-route',
        target.path,
      );
    }
  });

  it('keeps non-workspace standalone routes like /oauth/callback clean without AppShell workspace chrome', async () => {
    const { rerender } = render(<RouteStage path="/chart" />);

    expect(await screen.findByTestId('chart-view')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByTestId('grid-loader')).not.toBeInTheDocument();
    });

    rerender(<RouteStage path="/oauth/callback" />);
    expect(await screen.findByTestId('oauth-view')).toBeInTheDocument();
    expect(screen.queryByTestId('app-shell-header')).not.toBeInTheDocument();
  });
});
