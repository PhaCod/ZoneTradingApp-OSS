import { useMemo } from 'react';
import { WorkspaceTabs } from '../../../workspaces/components/workspace-tabs/WorkspaceTabs.tsx';
import {
  SymbolSwitcher,
  type SymbolSwitcherWorkspaces,
} from '../symbol-switcher/SymbolSwitcher.tsx';
import type { Workspaces } from '../../../workspaces/useWorkspaces.ts';
import type { MarketSymbol } from '../../../market-data/api.ts';
import { AccountsButton } from '../../../copy-trading/components/accounts-button/AccountsButton.tsx';
import './chart-navbar.css';

export function ChartNavbar({
  workspace,
  symbols,
  marketError,
  marketLoading = false,
}: {
  workspace: Workspaces;
  symbols: readonly MarketSymbol[];
  marketError: string;
  marketLoading?: boolean;
}) {
  const layout = workspace.active.document.layout;
  const pane = layout.panes.find((item) => item.id === layout.activePaneId)!;
  const { items, openIds, activeId, select } = workspace;
  const workspaceSearch = useMemo<SymbolSwitcherWorkspaces>(
    () => ({
      items,
      openIds,
      activeId,
      onSelect: (id) => {
        select(id);
        // The tab mounts on the next render when a closed workspace reopens, and
        // the closing palette may restore focus to its trigger after its exit.
        const tabId = `workspace-tab-${id}`;
        const focusTab = () => document.getElementById(tabId)?.focus();
        window.requestAnimationFrame(focusTab);
        window.setTimeout(() => {
          if (document.activeElement?.id !== tabId) {
            focusTab();
          }
        }, 300);
      },
    }),
    [items, openIds, activeId, select],
  );

  const changeSymbol = (symbol: string) => {
    workspace.updatePane(pane.id, { symbol, viewport: null });
    window.dispatchEvent(
      new CustomEvent('zonetrading:pane-symbol', {
        detail: { paneId: pane.id, symbol },
      }),
    );
  };

  return (
    <div
      className="chart-navbar"
      role="toolbar"
      aria-label="Chart workspace toolbar"
    >
      <WorkspaceTabs workspace={workspace} />
      <div className="chart-navbar-actions">
        <SymbolSwitcher
          search
          symbol={pane.symbol}
          symbols={symbols}
          error={marketError}
          loading={marketLoading}
          workspaces={workspaceSearch}
          onChange={changeSymbol}
          className="chart-search-trigger"
        />
        <AccountsButton
          workspace={workspace}
          symbols={symbols}
          onPaneSymbol={changeSymbol}
        />
      </div>
    </div>
  );
}
