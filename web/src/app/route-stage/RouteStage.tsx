import { loadGlobalDesign } from '../../shared/theme/globalDesign.ts';
import { useCallback, useEffect, useState, type ComponentType } from 'react';

import { AppShell } from '../app-shell/AppShell.tsx';
import { GridLoader } from '../../shared/ui/grid-loader/GridLoader.tsx';
import { Button, type TopWorkspaceTab } from '../../shared/ui/index.ts';
import { useI18n } from '../../shared/i18n/useI18n.ts';

type View = ComponentType<{ onReady: () => void }>;

const routeLoaders: Record<string, () => Promise<View>> = {
  '/chart': () =>
    import('../../features/chart/pages/chart-page/ChartPage.tsx').then(
      (module) => module.ChartPage,
    ),
  '/agent-console': () =>
    import('../../features/agent-console/AgentConsolePage.tsx').then(
      (module) => module.AgentConsolePage,
    ),
  '/portfolio': () =>
    import('../../features/portfolio/PortfolioPage.tsx').then(
      (module) => module.PortfolioPage,
    ),
  '/strategies': () =>
    import('../../features/strategies/StrategiesPage.tsx').then(
      (module) => module.StrategiesPage,
    ),
  '/oauth/callback': () =>
    import('../../features/agent-console/OAuthCallbackPage.tsx').then(
      (module) => module.OAuthCallbackPage,
    ),
};

const WORKSPACE_ROUTES = [
  '/chart',
  '/portfolio',
  '/strategies',
  '/agent-console',
] as const;

const WORKSPACE_ROUTE_TABS: Record<string, TopWorkspaceTab> = {
  '/chart': 'chart',
  '/portfolio': 'portfolio',
  '/strategies': 'strategies',
  '/agent-console': 'agent',
};

const weights = { route: 35, fonts: 20, logo: 20, view: 25 } as const;

type Part = keyof typeof weights;

const viewCache = new Map<string, View>();
const inflightLoads = new Map<string, Promise<View>>();
let bootSplashCompleted = false;
let assetsPreloaded = false;

function resolveRouteKey(path: string): string {
  const normalized = path.replace(/\/$/, '') || '/';
  if (normalized in routeLoaders) {
    return normalized;
  }
  if (normalized.startsWith('/portfolio')) {
    return '/portfolio';
  }
  if (normalized.startsWith('/strategies')) {
    return '/strategies';
  }
  if (normalized.startsWith('/agent-console')) {
    return '/agent-console';
  }
  if (normalized.startsWith('/oauth/callback')) {
    return '/oauth/callback';
  }

  return '/chart';
}

function loadRouteModule(routeKey: string): Promise<View> {
  const cached = viewCache.get(routeKey);
  if (cached) {
    return Promise.resolve(cached);
  }
  const existing = inflightLoads.get(routeKey);
  if (existing) {
    return existing;
  }
  const loader = routeLoaders[routeKey] ?? routeLoaders['/chart']!;
  const promise = loader()
    .then((view) => {
      viewCache.set(routeKey, view);
      inflightLoads.delete(routeKey);

      return view;
    })
    .catch((err) => {
      inflightLoads.delete(routeKey);
      throw err;
    });
  inflightLoads.set(routeKey, promise);

  return promise;
}

function prefetchRoute(path: string): void {
  const key = resolveRouteKey(path);
  if (viewCache.has(key) || inflightLoads.has(key)) {
    return;
  }
  void loadRouteModule(key).catch(() => {});
}

function prefetchWorkspaceRoutes(): void {
  for (const route of WORKSPACE_ROUTES) {
    prefetchRoute(route);
  }
}

function decodeImage(src: string): Promise<void> {
  if (typeof Image === 'undefined') {
    return Promise.resolve();
  }
  const image = new Image();
  image.src = src;
  if (typeof image.decode !== 'function') {
    return Promise.resolve();
  }

  return image.decode();
}

function preloadFonts(): Promise<void> {
  const fontTasks: Promise<unknown>[] = [loadGlobalDesign().catch(() => {})];
  if (
    typeof document !== 'undefined' &&
    document.fonts &&
    typeof document.fonts.load === 'function'
  ) {
    fontTasks.push(
      document.fonts.load('400 14px "Inter Variable"', 'ZoneTrading Đang tải'),
      document.fonts.load('600 14px "Inter Variable"', 'ZoneTrading Đang tải'),
    );
  }

  return Promise.all(fontTasks).then(async () => {
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      await document.fonts.ready;
    }
  });
}

export function RouteStage({ path }: { path: string }) {
  const routeKey = resolveRouteKey(path);
  const [View, setView] = useState<View | null>(() => viewCache.get(routeKey) ?? null);
  const [parts, setParts] = useState<Record<Part, boolean>>(() =>
    bootSplashCompleted
      ? { route: true, fonts: true, logo: true, view: true }
      : {
          route: viewCache.has(routeKey),
          fonts: assetsPreloaded,
          logo: assetsPreloaded,
          view: false,
        },
  );
  const [revealed, setRevealed] = useState<boolean>(() => bootSplashCompleted);
  const [loaderDone, setLoaderDone] = useState<boolean>(() => bootSplashCompleted);
  const [error, setError] = useState(false);
  const { t } = useI18n();

  const markReady = useCallback(() => {
    setParts((current) => (current.view ? current : { ...current, view: true }));
  }, []);

  // Load current route module (using in-memory cache for instant tab switches).
  useEffect(() => {
    let active = true;
    void loadRouteModule(routeKey)
      .then((view) => {
        if (active) {
          setView(() => view);
          setParts((current) => (current.route ? current : { ...current, route: true }));
        }
      })
      .catch(() => {
        if (active) {
          setError(true);
        }
      });

    return () => {
      active = false;
    };
  }, [routeKey]);

  // Run font + logo preload ONCE on initial app startup.
  useEffect(() => {
    if (bootSplashCompleted || assetsPreloaded) {
      return;
    }
    let active = true;
    const mark = (part: Part) => {
      if (active) {
        setParts((current) => (current[part] ? current : { ...current, [part]: true }));
      }
    };
    const fail = () => {
      if (active) {
        setError(true);
      }
    };

    void preloadFonts()
      .then(() => mark('fonts'))
      .catch(fail);

    void Promise.all([
      decodeImage('/branding/zonet-logo.png'),
      decodeImage('/branding/zonet-logo-white.svg'),
    ])
      .then(() => {
        assetsPreloaded = true;
        mark('logo');
      })
      .catch(fail);

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.routeLoading = String(!revealed);
    if (!revealed) {
      return;
    }
    bootSplashCompleted = true;
    if (loaderDone) {
      return;
    }
    const reducedMotion =
      typeof matchMedia === 'function' &&
      matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = setTimeout(() => setLoaderDone(true), reducedMotion ? 0 : 460);

    return () => clearTimeout(timer);
  }, [revealed, loaderDone]);

  // Warm lazy workspace route chunks during browser idle time after initial boot.
  useEffect(() => {
    if (!revealed) {
      return;
    }
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(() => prefetchWorkspaceRoutes(), {
        timeout: 1200,
      });

      return () => win.cancelIdleCallback?.(idleId);
    }
    const timer = window.setTimeout(() => prefetchWorkspaceRoutes(), 250);

    return () => window.clearTimeout(timer);
  }, [revealed]);

  const progress = (Object.keys(weights) as Part[]).reduce(
    (sum, part) => sum + (parts[part] ? weights[part] : 0),
    0,
  );

  const activeTab = WORKSPACE_ROUTE_TABS[routeKey];
  const isWorkspaceRoute = Boolean(activeTab);
  const isChartRoute = routeKey === '/chart';

  return (
    <>
      <div
        className="route-content app-shell-stage"
        data-ready={revealed}
        inert={!revealed}
        aria-hidden={!revealed}
      >
        {isWorkspaceRoute && activeTab ? (
          <AppShell
            activeTab={activeTab}
            isChartRoute={isChartRoute}
            onPrefetchRoutes={prefetchWorkspaceRoutes}
          >
            <div
              key={routeKey}
              className={
                isChartRoute
                  ? 'app-shell-route-pane app-shell-route-pane--chart'
                  : 'app-shell-route-pane app-shell-route-pane--scroll'
              }
              data-testid="route-transition-pane"
              data-route={routeKey}
            >
              {View && <View onReady={markReady} />}
            </div>
          </AppShell>
        ) : (
          View && <View onReady={markReady} />
        )}
      </div>
      {!loaderDone && (
        <GridLoader
          progress={progress}
          exiting={revealed}
          onComplete={() => {
            if (progress === 100) {
              setRevealed(true);
            }
          }}
        />
      )}
      {error && (
        <div
          className="fixed inset-0 z-[10010] flex flex-col items-center justify-center gap-5 bg-background text-foreground"
          role="alert"
        >
          <p>{t('loadError')}</p>
          <Button onPress={() => location.reload()}>{t('retry')}</Button>
        </div>
      )}
    </>
  );
}
