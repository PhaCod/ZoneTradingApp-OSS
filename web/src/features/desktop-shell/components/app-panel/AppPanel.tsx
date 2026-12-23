import {
  CandlestickChart,
  CircleHelp,
  Database,
  ScrollText,
  Server,
  Share2,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { Button, Chip, ScrollArea, Tabs, Tooltip } from '../../../../shared/ui/index.ts';
import { appPanel, useAppPanel, type PanelTab } from '../../host/panelStore.ts';
import { useHostText } from '../../host/hostText.ts';
import type { HostSnapshot } from '../../host/types.ts';
import { DataTab } from '../data-tab/DataTab.tsx';
import { LogsTab } from '../logs-tab/LogsTab.tsx';
import { Mt5Tab } from '../mt5-tab/Mt5Tab.tsx';
import { ServerTab } from '../server-tab/ServerTab.tsx';
import { SettingsTab } from '../settings-tab/SettingsTab.tsx';
import { ShareTab } from '../share-tab/ShareTab.tsx';
import { UsersTab } from '../users-tab/UsersTab.tsx';
import { PanelSheetHost } from '../panel-sheet/sheetHost.ts';
import { PendingPasswords } from '../pending-passwords/PendingPasswords.tsx';
import { SetupWizard } from '../setup-wizard/SetupWizard.tsx';
import { PanelTour } from '../panel-tour/PanelTour.tsx';
import { tourSeen } from '../panel-tour/tourSteps.ts';
import './app-panel.css';

const ICON = { size: 15, strokeWidth: 1.7 } as const;

const TABS: readonly { id: PanelTab; key: string; icon: ReactNode }[] = [
  { id: 'server', key: 'tab.server', icon: <Server {...ICON} /> },
  { id: 'mt5', key: 'tab.mt5', icon: <CandlestickChart {...ICON} /> },
  { id: 'users', key: 'tab.users', icon: <Users {...ICON} /> },
  { id: 'share', key: 'tab.share', icon: <Share2 {...ICON} /> },
  { id: 'data', key: 'tab.data', icon: <Database {...ICON} /> },
  { id: 'settings', key: 'tab.settings', icon: <SlidersHorizontal {...ICON} /> },
  { id: 'logs', key: 'tab.logs', icon: <ScrollText {...ICON} /> },
];

const STATE_COLOR = {
  running: 'success',
  error: 'danger',
  starting: 'warning',
  stopping: 'warning',
  stopped: 'default',
} as const;

const MARGIN = 8;
const FLOAT_WIDTH = 860;
const FLOAT_HEIGHT = 640;
const MIN_WIDTH = 360;
const MIN_HEIGHT = 280;

type Edge = 'e' | 'w' | 's' | 'se' | 'sw';

const EDGES: readonly Edge[] = ['e', 'w', 's', 'se', 'sw'];

/** The box after dragging ``edge`` by (dx, dy), never below the minimum size. */
function resized(box: Box, edge: Edge, dx: number, dy: number): Box {
  const next = { ...box };
  if (edge.includes('e')) {
    next.width = Math.max(MIN_WIDTH, box.width + dx);
  }
  if (edge.includes('w')) {
    next.width = Math.max(MIN_WIDTH, box.width - dx);
    next.left = box.left + box.width - next.width;
  }
  if (edge.includes('s')) {
    next.height = Math.max(MIN_HEIGHT, box.height + dy);
  }

  return next;
}

type Box = { left: number; top: number; width: number; height: number };

function clampBox(box: Box): Box {
  const width = Math.min(box.width, window.innerWidth - MARGIN * 2);
  const height = Math.min(box.height, window.innerHeight - MARGIN * 2);

  return {
    width,
    height,
    left: Math.min(Math.max(MARGIN, box.left), window.innerWidth - width - MARGIN),
    top: Math.min(Math.max(MARGIN, box.top), window.innerHeight - height - MARGIN),
  };
}

/**
 * A centred floating panel. It keeps its place and size when MT5 windows are
 * shown or hidden; the user moves or resizes it.
 */
function placement(): Box {
  const width = Math.min(FLOAT_WIDTH, window.innerWidth - MARGIN * 2);
  const height = Math.min(FLOAT_HEIGHT, window.innerHeight - 90);

  return clampBox({
    width,
    height,
    left: (window.innerWidth - width) / 2,
    top: (window.innerHeight - height) / 2,
  });
}

/**
 * The app's settings panel (formerly the launcher window): every launcher tab in
 * a movable, resizable panel inside the app window.
 */
export function AppPanel({ snapshot }: { snapshot: HostSnapshot | null }) {
  const { ht } = useHostText();
  const { tab, updateRequest } = useAppPanel();
  const [, setViewport] = useState(0);
  // The user's place and size; MT5 windows opening or closing never move it.
  const [moved, setMoved] = useState<Box | null>(null);
  const [overlay, setOverlay] = useState<HTMLDivElement | null>(null);
  const [wizardClosed, setWizardClosed] = useState(false);
  const [focusHost, setFocusHost] = useState<HTMLDivElement | null>(null);
  const [section, setSection] = useState<HTMLElement | null>(null);
  // The guide opens once by itself (after the first-run wizard); the header replays it.
  const [seen] = useState(tourSeen);
  const [tour, setTour] = useState<{ open: boolean | 'auto'; run: number }>({
    open: 'auto',
    run: 0,
  });
  const tourOpen =
    tour.open === 'auto'
      ? !seen && snapshot !== null && (!snapshot.wizard || wizardClosed)
      : tour.open;
  const drag = useRef<{ x: number; y: number; box: Box; edge?: Edge } | null>(null);

  useEffect(() => {
    const resize = () => setViewport((value) => value + 1);
    window.addEventListener('resize', resize);

    return () => window.removeEventListener('resize', resize);
  }, []);

  const box = moved ? clampBox(moved) : placement();

  const startDrag = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as Element).closest('button, [role="tab"]')) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, box };
  };
  const moveDrag = (event: PointerEvent<HTMLElement>) => {
    const start = drag.current;
    if (!start) {
      return;
    }
    setMoved(
      clampBox({
        ...start.box,
        left: start.box.left + event.clientX - start.x,
        top: start.box.top + event.clientY - start.y,
      }),
    );
  };
  const endDrag = () => {
    drag.current = null;
  };
  const startResize = (edge: Edge) => (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, box, edge };
  };
  const moveResize = (event: PointerEvent<HTMLElement>) => {
    const start = drag.current;
    if (!start?.edge) {
      return;
    }
    setMoved(
      clampBox(
        resized(start.box, start.edge, event.clientX - start.x, event.clientY - start.y),
      ),
    );
  };

  const body = {
    server: (
      <ServerTab
        snapshot={snapshot}
        updateRequest={updateRequest}
      />
    ),
    mt5: <Mt5Tab />,
    users: <UsersTab />,
    share: <ShareTab />,
    data: <DataTab />,
    settings: <SettingsTab />,
    logs: <LogsTab />,
  }[tab];

  return createPortal(
    <>
      <section
        ref={setSection}
        className="app-panel zt-popup"
        role="dialog"
        aria-label={ht('host.panel.title')}
        data-testid="app-panel"
        style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
      >
        <header
          className="app-panel__header"
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDoubleClick={() => setMoved(null)}
        >
          <h2>{ht('host.panel.title')}</h2>
          {snapshot?.server && (
            <Chip color={STATE_COLOR[snapshot.server.state]}>
              {ht(`status.${snapshot.server.state}`)}
            </Chip>
          )}
          {snapshot && <span className="app-panel__version">v{snapshot.version}</span>}
          <span className="app-panel__spacer" />
          <Tooltip
            content={ht('host.tour.button')}
            placement="bottom"
          >
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              className="app-panel__tool"
              data-tour="tour.replay"
              aria-label={ht('host.tour.button')}
              onPress={() => setTour((value) => ({ open: true, run: value.run + 1 }))}
            >
              <CircleHelp
                size={16}
                strokeWidth={1.7}
              />
            </Button>
          </Tooltip>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={ht('button.close')}
            onPress={appPanel.close}
          >
            <X size={15} />
          </Button>
        </header>
        <div className="app-panel__main">
          <nav className="app-panel__nav">
            <Tabs
              label={ht('host.panel.title')}
              orientation="vertical"
              className="app-panel__tabs"
              value={tab}
              onChange={(id) => appPanel.setTab(id as PanelTab)}
              items={TABS.map((item) => ({
                id: item.id,
                label: ht(item.key),
                icon: item.icon,
              }))}
            />
          </nav>
          <div className="app-panel__body">
            <PanelSheetHost.Provider value={overlay}>
              <ScrollArea
                label={ht(TABS.find((item) => item.id === tab)?.key ?? 'tab.server')}
                className="app-panel__scroll"
              >
                {body}
              </ScrollArea>
              {snapshot && overlay && (
                <PendingPasswords pending={snapshot.pendingPasswords} />
              )}
            </PanelSheetHost.Provider>
            <div
              ref={setOverlay}
              className="app-panel__overlay"
            />
          </div>
        </div>
        {tourOpen && section && (
          <PanelTour
            key={tour.run}
            container={section}
            onClose={() => setTour((value) => ({ ...value, open: false }))}
          />
        )}
        {EDGES.map((edge) => (
          <div
            key={edge}
            className="app-panel__resize"
            data-edge={edge}
            aria-hidden="true"
            onPointerDown={startResize(edge)}
            onPointerMove={moveResize}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          />
        ))}
      </section>
      {snapshot?.wizard && !wizardClosed && (
        // First-run setup dims the whole window so it gets the user's attention.
        <div
          ref={setFocusHost}
          className="app-panel__focus zt-popup"
          data-testid="setup-focus"
        >
          {focusHost && (
            <PanelSheetHost.Provider value={focusHost}>
              <SetupWizard onDone={() => setWizardClosed(true)} />
            </PanelSheetHost.Provider>
          )}
        </div>
      )}
    </>,
    document.body,
  );
}
