import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DrawingSyncNotice } from '../../../account-drawings/components/drawing-sync-notice/DrawingSyncNotice.tsx';
import { splitIctLayout } from '../../integration/splitIctLayout.ts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { SkeletonBlock } from '../../../../shared/ui/index.ts';
import { sessionStore } from '../../../auth/session.ts';
import { useGlobalChartStyle } from '../../../chart-style/store.ts';
import type { Workspaces } from '../../../workspaces/useWorkspaces.ts';
import { importTerminalPreferences } from '../../integration/accountPreferences.ts';
import { configureTerminalAppearance } from '../../integration/appearance.ts';
import { TerminalIndicatorContext } from '../../integration/IndicatorContext.tsx';
import {
  prepareTerminalSnapshot,
  projectTerminalLayout,
  terminalIndicatorNames,
} from '../../integration/layout.ts';
import {
  getTerminalWorkspaceId,
  initializeTerminalStorage,
  subscribeTerminalStorage,
  terminalSnapshot,
  terminalStorage,
  terminalReloadEvent,
} from '../../integration/storage.ts';
import type { TerminalContext } from '../../integration/types.ts';
import { TradingPage } from '../../pages/trading-page/TradingPage.tsx';
import { disposeDrawingAnalyses } from '../../services/drawingAnalyses.ts';
import { disposeDrawingPersistence } from '../../services/drawingPersistence.ts';
import {
  restoreReplaySessions,
  saveReplaySessions,
} from '../../services/replayTradingStore.ts';
import { useAuthStore, useTradingStore } from '../../services/store/store.tsx';
import { useTerminalText } from '../../i18n/useTerminalText.ts';
import { MarketDataBridge } from '../market-data-bridge/MarketDataBridge.tsx';
import './terminal-workspace.css';
import { setPaneIndicatorOverride } from '../../integration/paneIndicatorOverrides.ts';

export function TerminalWorkspace({
  workspace,
  onReady,
}: {
  workspace: Workspaces;
  onReady: () => void;
}) {
  const text = useTerminalText();
  const latest = useRef(workspace);
  latest.current = workspace;
  const appearance = useGlobalChartStyle();
  const context = useRef<TerminalContext | undefined>(undefined);
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5000 },
          mutations: { retry: false },
        },
      }),
  );
  const [initialized, setInitialized] = useState(false);
  const ownerRef = useRef(sessionStore.getSnapshot()?.user.id ?? 'guest');
  const workspaceId = useRef(workspace.activeId);
  const appliedRemote = useRef(workspace.active.remoteVersion);
  const awaitingRemoteContext = useRef(false);
  const replaying = useTradingStore((state) => state.isReplaying);
  const [initialLayout] = useState(() =>
    splitIctLayout(workspace.active.document.layout),
  );
  useLayoutEffect(() => {
    const session = sessionStore.getSnapshot();
    if (initialLayout !== workspace.active.document.layout) {
      workspace.update(
        (document) => ({ ...document, layout: initialLayout }),
        workspace.activeId,
      );
    }
    initializeTerminalStorage(
      workspace.activeId,
      prepareTerminalSnapshot(initialLayout, session?.user.id ?? 'guest'),
    );
    // Guests copy this workspace's legacy account-level values once; accounts are
    // seeded by Core. Workspace copies are read only and never deleted.
    importTerminalPreferences(session?.user.id ?? 'guest');
    restoreReplaySessions();
    useAuthStore.setState({
      accessToken: session?.accessToken ?? null,
      refreshToken: session?.refreshToken ?? null,
      user: session
        ? {
            ...session.user,
            firstName: null,
            lastName: null,
            status: 'ACTIVE',
            roles: ['trader'],
            createdAt: '',
          }
        : null,
      isDemo: !session,
    });
    const active = initialLayout;
    useTradingStore.setState({
      selectedSymbol: active.panes.find((pane) => pane.id === active.activePaneId)!
        .symbol,
      isReplaying: false,
      replayPaused: false,
      replayCursorTimestamp: null,
      replaySessionDate: null,
      multiChartMode: false,
      chartLayoutSymbols: [],
    });
    configureTerminalAppearance(appearance.style, appearance.update);

    setInitialized(true);
  }, []);
  useEffect(
    () => configureTerminalAppearance(appearance.style, appearance.update),
    [appearance.style, appearance.update],
  );
  const persist = useCallback(() => {
    if (
      getTerminalWorkspaceId() !== workspaceId.current ||
      appliedRemote.current !== latest.current.active.remoteVersion ||
      awaitingRemoteContext.current
    ) {
      return;
    }
    const current = latest.current;
    const owner = ownerRef.current;
    const layout = projectTerminalLayout(
      current.active.document.layout,
      terminalSnapshot(),
      owner,
      context.current,
    );
    if (JSON.stringify(layout) !== JSON.stringify(current.active.document.layout)) {
      current.update((document) => ({ ...document, layout }), current.activeId);
    }
  }, []);
  useLayoutEffect(() => {
    let frame = 0;
    const unsubscribe = subscribeTerminalStorage(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(persist);
    });
    void useTradingStore
      .getState()
      .loadAccounts()
      .catch(() => {});
    const flush = () => {
      if (getTerminalWorkspaceId() !== workspaceId.current) {
        return;
      }
      saveReplaySessions();
      persist();
    };
    window.addEventListener('zonetrading:flush-terminal', flush);

    return () => {
      unsubscribe();
      window.removeEventListener('zonetrading:flush-terminal', flush);
      flush();
      cancelAnimationFrame(frame);
      client.clear();
      disposeDrawingPersistence();
      disposeDrawingAnalyses();
      useTradingStore.getState().onReplayStateChanged('stopped');
    };
  }, [client, persist]);
  const onContext = useCallback(
    (next: TerminalContext) => {
      if (awaitingRemoteContext.current) {
        const layout = latest.current.active.document.layout;
        const pane = layout.panes.find((item) => item.id === layout.activePaneId)!;
        const indicators = terminalIndicatorNames(pane.indicators);
        if (
          next.symbol !== pane.symbol ||
          next.timeframe !== pane.timeframe ||
          next.chartType !== pane.chartType ||
          next.arrangement !== layout.arrangement ||
          next.indicators.length !== indicators.length ||
          !next.indicators.every((name) => indicators.includes(name))
        ) {
          return;
        }
        awaitingRemoteContext.current = false;
      }
      context.current = next;
      persist();
    },
    [persist],
  );
  const layout = workspace.active.document.layout;
  useLayoutEffect(() => {
    const version = workspace.active.remoteVersion;
    if (replaying || appliedRemote.current === version) {
      return;
    }
    awaitingRemoteContext.current = true;
    context.current = undefined;
    appliedRemote.current = version;
    initializeTerminalStorage(
      workspace.activeId,
      prepareTerminalSnapshot(layout, ownerRef.current),
    );
    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new Event('chart-preferences-updated'));
    window.dispatchEvent(new CustomEvent(terminalReloadEvent, { detail: layout }));
  }, [workspace.active.remoteVersion, workspace.activeId, layout, replaying]);
  useEffect(() => {
    if (
      layout.panes.some((pane) =>
        pane.indicators.some(
          (instance) => instance.definitionId === 'legacy.ICT' && instance.version === 1,
        ),
      )
    ) {
      workspace.update((document) => {
        const split = splitIctLayout(document.layout);

        return split === document.layout ? document : { ...document, layout: split };
      }, workspace.activeId);
    }
  }, [layout, workspace]);
  const active = layout.panes.find((pane) => pane.id === layout.activePaneId)!;

  if (!initialized) {
    return <SkeletonBlock height="100%" />;
  }

  return (
    <QueryClientProvider client={client}>
      <MarketDataBridge />
      <TerminalIndicatorContext.Provider
        value={{
          layout,
          onChange: (paneId, instances) => {
            const names = terminalIndicatorNames(instances);
            const pane = layout.panes.find((item) => item.id === paneId);
            if (pane) {
              setPaneIndicatorOverride(paneId, pane.symbol, pane.timeframe, names);
            }
            workspace.updatePane(paneId, { indicators: instances });
            const key =
              ownerRef.current === 'guest'
                ? 'trader_prefs'
                : 'trader_prefs:' + ownerRef.current;
            if (layout.arrangement === '1') {
              const prefs = JSON.parse(terminalStorage.getItem(key) ?? '{}');
              prefs.activeIndicators = JSON.stringify(names);
              terminalStorage.setItem(key, JSON.stringify(prefs));
              terminalStorage.setItem(
                'opencharts:single-indicators',
                JSON.stringify(names),
              );
              if (context.current) {
                context.current = {
                  ...context.current,
                  indicators: names as TerminalContext['indicators'],
                };
              }
            }
            window.dispatchEvent(
              new CustomEvent('zonetrading:pane-indicators', {
                detail: { paneId, names },
              }),
            );
            window.dispatchEvent(new Event('chart-preferences-updated'));
          },
        }}
      >
        <section
          className="terminal-workspace"
          aria-label={text('Trading workspace')}
        >
          <TradingPage
            bridge={{ symbol: active.symbol, paneId: active.id, onContext, onReady }}
          />
          <DrawingSyncNotice />
        </section>
      </TerminalIndicatorContext.Provider>
    </QueryClientProvider>
  );
}
