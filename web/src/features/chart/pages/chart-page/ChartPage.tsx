import { ChartNavbar } from '../../components/chart-navbar/ChartNavbar.tsx';
import { useWorkspaces } from '../../../workspaces/useWorkspaces.ts';
import { useMarketSymbols } from '../../../market-data/useMarketSymbols.ts';
import { useSession } from '../../../auth/session.ts';
import { TerminalWorkspace } from '../../../terminal/components/terminal-workspace/TerminalWorkspace.tsx';
import { SkeletonBlock } from '../../../../shared/ui/index.ts';
import './chart-page.css';

export function ChartPage({ onReady }: { onReady: () => void }) {
  const workspace = useWorkspaces();
  const market = useMarketSymbols();
  const session = useSession();

  return (
    <div className="chart-page">
      <ChartNavbar
        workspace={workspace}
        symbols={market.symbols}
        marketError={market.error}
        marketLoading={market.loading}
      />
      {workspace.sync === 'loading' ? (
        <SkeletonBlock height="100%" />
      ) : (
        <TerminalWorkspace
          key={`${session?.user.id ?? 'guest'}:${workspace.activeId}`}
          workspace={workspace}
          onReady={onReady}
        />
      )}
    </div>
  );
}
