import { Bot, Cpu, Inbox, KeyRound, Shield } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Tabs } from '../../shared/ui/index.ts';
import { useSession } from '../auth/session.ts';
import { LlmSettingsPanel } from './LlmSettingsPanel.tsx';
import { McpConfigCopy } from './McpConfigCopy.tsx';
import { ProposalInbox } from './ProposalInbox.tsx';
import { RiskPolicyPanel } from './RiskPolicyPanel.tsx';
import { TokenManager } from './TokenManager.tsx';

type ConsoleTab = 'tokens' | 'proposals' | 'risk' | 'llm';

interface AgentConsolePageProps {
  onReady?: () => void;
  initialTab?: ConsoleTab;
}

export function AgentConsolePage({
  onReady,
  initialTab = 'tokens',
}: AgentConsolePageProps) {
  const session = useSession();
  const [activeTab, setActiveTab] = useState<ConsoleTab>(initialTab);
  const [latestToken, setLatestToken] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState<number | null>(null);

  useEffect(() => {
    onReady?.();
  }, [onReady]);

  return (
    <div className="min-h-full bg-[var(--background)] text-[var(--foreground)]">
      <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--background)]/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <Bot
                size={18}
                className="text-[var(--accent)]"
                aria-hidden="true"
              />
              <div>
                <h1 className="text-base font-semibold leading-tight">
                  AI Agent Console
                </h1>
                <p className="text-xs text-[var(--muted)]">
                  Scoped MCP Tokens, Proposal Approvals &amp; Risk Gate Policy
                </p>
              </div>
            </div>
          </div>

          <div className="text-xs text-[var(--muted)]">
            {session ? (
              <span>Signed in as {session.user.email}</span>
            ) : (
              <span>Human session required for live actions</span>
            )}
          </div>
        </div>
      </div>

      <main className="mx-auto max-w-5xl space-y-5 px-4 py-6">
        <Tabs
          label="Agent Console sections"
          value={activeTab}
          onChange={(next) => setActiveTab(next as ConsoleTab)}
          items={[
            {
              id: 'tokens',
              label: 'Tokens & MCP Setup',
              icon: <KeyRound size={14} />,
            },
            {
              id: 'proposals',
              label:
                pendingCount !== null && pendingCount > 0
                  ? `Proposal Inbox (${pendingCount})`
                  : 'Proposal Inbox',
              icon: <Inbox size={14} />,
            },
            {
              id: 'risk',
              label: 'Risk Policy',
              icon: <Shield size={14} />,
            },
            {
              id: 'llm',
              label: 'LLM Provider',
              icon: <Cpu size={14} />,
            },
          ]}
        />

        {activeTab === 'tokens' && (
          <div className="space-y-5">
            <TokenManager onTokenCreated={setLatestToken} />
            <McpConfigCopy latestToken={latestToken} />
          </div>
        )}

        {activeTab === 'proposals' && (
          <ProposalInbox onPendingCountChange={setPendingCount} />
        )}

        {activeTab === 'risk' && <RiskPolicyPanel />}

        {activeTab === 'llm' && <LlmSettingsPanel />}

        <footer
          data-testid="non-advisory-disclaimer"
          className="rounded-lg border border-[var(--border)] bg-[var(--surface,var(--background))] px-3.5 py-2.5 text-[11px] leading-relaxed text-[var(--muted)]"
        >
          <strong className="text-[var(--foreground)]">Risk &amp; Non-Advisory Notice:</strong>{' '}
          ZoneTradingApp is a non-custodial technical charting, Pine-compatible script analytics,
          and workflow automation tool. AI Chat outputs, trade proposals, and backtests are for
          informational purposes only and do not constitute financial or investment advice.
          Human-in-the-Loop approval is enabled by default; you are solely responsible for any
          approved or opt-in autonomous orders.
        </footer>
      </main>
    </div>
  );
}
