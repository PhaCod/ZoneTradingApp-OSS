import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Inbox,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button, Input } from '../../shared/ui/index.ts';
import {
  approveAgentProposal,
  listAgentProposals,
  rejectAgentProposal,
} from './api.ts';
import {
  formatRiskMessage,
  isLiveOrderPayload,
  isPortfolioAdjustmentPayload,
  type PortfolioAdjustmentChange,
  type Proposal,
} from './types.ts';

type ProposalFilter = 'pending' | 'all';

interface ProposalInboxProps {
  onPendingCountChange?: (count: number) => void;
}

function formatDate(iso: string | null): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }

  return date.toLocaleString();
}

function renderAdjustmentChange(change: PortfolioAdjustmentChange, index: number) {
  if (change.action === 'update_copy_route') {
    return (
      <li
        key={`${change.action}-${index}`}
        className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-[11px] font-semibold text-[var(--accent)]">
            update_copy_route
          </span>
          {typeof change.enabled === 'boolean' && (
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                change.enabled
                  ? 'bg-emerald-500/15 text-emerald-500'
                  : 'bg-slate-500/15 text-[var(--muted)]'
              }`}
            >
              {change.enabled ? 'Enabled' : 'Disabled'}
            </span>
          )}
        </div>
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[var(--foreground)]">
          <span>
            <span className="text-[var(--muted)]">Source:</span>{' '}
            <code className="font-mono">{change.sourceInstanceId ?? 'default'}</code>
          </span>
          <span>
            <span className="text-[var(--muted)]">Targets:</span>{' '}
            <code className="font-mono">
              {change.targetInstanceIds?.length
                ? change.targetInstanceIds.join(', ')
                : '—'}
            </code>
          </span>
          {typeof change.lotMultiplier === 'number' && (
            <span>
              <span className="text-[var(--muted)]">Lot Multiplier:</span>{' '}
              <strong>{change.lotMultiplier}x</strong>
            </span>
          )}
        </div>
        {change.note && (
          <p className="mt-1 text-[11px] text-[var(--muted)]">{change.note}</p>
        )}
      </li>
    );
  }

  return (
    <li
      key={`${change.action}-${index}`}
      className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[11px] font-semibold text-[var(--accent)]">
          {change.action}
        </span>
        {change.symbol && (
          <span className="font-semibold text-[var(--foreground)]">{change.symbol}</span>
        )}
        {change.ticket && (
          <span className="font-mono text-[11px] text-[var(--muted)]">
            #{change.ticket}
          </span>
        )}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[var(--foreground)]">
        {typeof change.quantity === 'number' && (
          <span>
            <span className="text-[var(--muted)]">Qty:</span> {change.quantity}
          </span>
        )}
        {change.stopLoss !== undefined && change.stopLoss !== null && (
          <span>
            <span className="text-[var(--muted)]">SL:</span> {change.stopLoss}
          </span>
        )}
        {change.takeProfit !== undefined && change.takeProfit !== null && (
          <span>
            <span className="text-[var(--muted)]">TP:</span> {change.takeProfit}
          </span>
        )}
      </div>
      {change.note && (
        <p className="mt-1 text-[11px] text-[var(--muted)]">{change.note}</p>
      )}
    </li>
  );
}

function formatCountdown(iso: string, nowMs: number): string {
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) {
    return formatDate(iso);
  }
  const diffSec = Math.floor((target - nowMs) / 1000);
  if (diffSec <= 0) {
    return 'Expired';
  }
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);

    return `${hrs}h ${mins % 60}m left`;
  }

  return `${mins}m ${secs}s left`;
}

function computeOrderPreviewMetrics(order: {
  price?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
}): {
  entry: number | null;
  sl: number | null;
  tp: number | null;
  rrRatio: string | null;
  riskPct: string | null;
} {
  const entry = typeof order.price === 'number' && order.price > 0 ? order.price : null;
  const sl = typeof order.stopLoss === 'number' && order.stopLoss > 0 ? order.stopLoss : null;
  const tp = typeof order.takeProfit === 'number' && order.takeProfit > 0 ? order.takeProfit : null;
  if (entry === null || sl === null) {
    return { entry, sl, tp, rrRatio: null, riskPct: null };
  }
  const riskDist = Math.abs(entry - sl);
  const riskPct = riskDist > 0 ? `${((riskDist / entry) * 100).toFixed(2)}%` : null;
  if (tp === null || riskDist <= 0) {
    return { entry, sl, tp, rrRatio: null, riskPct };
  }
  const rewardDist = Math.abs(tp - entry);
  const rrRatio = `1:${(rewardDist / riskDist).toFixed(1)}`;

  return { entry, sl, tp, rrRatio, riskPct };
}

export function ProposalInbox({ onPendingCountChange }: ProposalInboxProps) {
  const [filter, setFilter] = useState<ProposalFilter>('pending');
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [previewOpenIds, setPreviewOpenIds] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);

    return () => window.clearInterval(id);
  }, []);

  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let active = true;
    void listAgentProposals(filter === 'pending' ? 'pending' : undefined)
      .then((items) => {
        if (!active) {
          return;
        }
        setProposals(items);
        setError(null);
        onPendingCountChange?.(
          filter === 'pending'
            ? items.length
            : items.filter((item) => item.status === 'pending').length,
        );
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Failed to load proposals.');
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [filter, reloadTick, onPendingCountChange]);

  const handleFilterChange = (nextFilter: ProposalFilter) => {
    if (nextFilter !== filter) {
      setLoading(true);
      setFilter(nextFilter);
    }
  };

  const handleRefresh = () => {
    setLoading(true);
    setReloadTick((tick) => tick + 1);
  };

  const handleDecision = async (
    proposalId: string,
    decision: 'approve' | 'reject',
  ) => {
    setSubmittingId(proposalId);
    setError(null);
    const note = notes[proposalId]?.trim();
    try {
      const updated =
        decision === 'approve'
          ? await approveAgentProposal(proposalId, note ? { note } : {})
          : await rejectAgentProposal(proposalId, note ? { note } : {});

      const next = proposals.map((item) =>
        item.id === proposalId ? updated : item,
      );
      const visible =
        filter === 'pending'
          ? next.filter((item) => item.status === 'pending')
          : next;
      setProposals(visible);
      onPendingCountChange?.(
        next.filter((item) => item.status === 'pending').length,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Failed to ${decision} proposal.`,
      );
    } finally {
      setSubmittingId(null);
    }
  };

  return (
    <section
      aria-label="Proposal Inbox"
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface,var(--background))] p-4">
        <div className="flex items-center gap-2">
          <Inbox
            size={16}
            className="text-[var(--accent)]"
            aria-hidden="true"
          />
          <div>
            <h2 className="text-sm font-semibold text-[var(--foreground)]">
              Human-in-the-Loop Proposal Inbox
            </h2>
            <p className="text-xs text-[var(--muted)]">
              Review Risk Gate checks before approving or rejecting AI agent proposals.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label="Filter proposals"
            className="inline-flex rounded-lg border border-[var(--border)] p-0.5"
          >
            <Button
              type="button"
              variant="ghost"
              aria-pressed={filter === 'pending'}
              onPress={() => handleFilterChange('pending')}
              className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition ${
                filter === 'pending'
                  ? 'bg-[var(--accent)] text-white'
                  : 'text-[var(--muted)] hover:text-[var(--foreground)]'
              }`}
            >
              Pending
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-pressed={filter === 'all'}
              onPress={() => handleFilterChange('all')}
              className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition ${
                filter === 'all'
                  ? 'bg-[var(--accent)] text-white'
                  : 'text-[var(--muted)] hover:text-[var(--foreground)]'
              }`}
            >
              All
            </Button>
          </div>

          <Button
            type="button"
            variant="ghost"
            onPress={handleRefresh}
            aria-label="Refresh proposals"
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs text-[var(--foreground)] hover:border-[var(--accent)]"
          >
            <RefreshCw size={13} />
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400"
        >
          {error}
        </div>
      )}

      {loading ? (
        <p className="text-xs text-[var(--muted)]">Loading proposals…</p>
      ) : proposals.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border)] p-6 text-center text-xs text-[var(--muted)]">
          {filter === 'pending'
            ? 'No pending proposals awaiting approval.'
            : 'No proposals recorded yet.'}
        </div>
      ) : (
        <div className="space-y-3">
          {proposals.map((proposal) => {
            const isPending = proposal.status === 'pending';
            const busy = submittingId === proposal.id;
            const liveOrder = isLiveOrderPayload(proposal.kind, proposal.payload)
              ? proposal.payload
              : null;
            const adjustment = isPortfolioAdjustmentPayload(
              proposal.kind,
              proposal.payload,
            )
              ? proposal.payload
              : null;

            return (
              <article
                key={proposal.id}
                data-testid={`proposal-card-${proposal.id}`}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface,var(--background))] p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-[var(--foreground)]">
                        {proposal.title}
                      </h3>
                      <span className="rounded-md border border-[var(--border)] px-2 py-0.5 font-mono text-[10px] text-[var(--muted)]">
                        {proposal.kind === 'live_order'
                          ? 'Live Order'
                          : 'Portfolio Adjustment'}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                          proposal.status === 'pending'
                            ? 'bg-amber-500/15 text-amber-500'
                            : proposal.status === 'approved'
                              ? 'bg-emerald-500/15 text-emerald-500'
                              : proposal.status === 'rejected'
                                ? 'bg-red-500/15 text-red-400'
                                : 'bg-slate-500/15 text-[var(--muted)]'
                        }`}
                      >
                        {proposal.status}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[var(--muted)]">
                      {proposal.rationale}
                    </p>
                  </div>

                  <div className="flex flex-col items-end gap-1 text-[11px] text-[var(--muted)]">
                    <span
                      data-testid={`proposal-countdown-${proposal.id}`}
                      className="inline-flex items-center gap-1"
                    >
                      <Clock size={11} />
                      {formatCountdown(proposal.expiresAt, nowMs)} ({formatDate(proposal.expiresAt)})
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        proposal.riskCheck.passed
                          ? 'bg-emerald-500/15 text-emerald-500'
                          : 'bg-red-500/15 text-red-400'
                      }`}
                    >
                      {proposal.riskCheck.passed ? (
                        <>
                          <ShieldCheck size={12} />
                          <span>Risk Gate Passed</span>
                        </>
                      ) : (
                        <>
                          <ShieldAlert size={12} />
                          <span>Risk Gate Blocked</span>
                        </>
                      )}
                    </span>
                  </div>
                </div>

                {liveOrder && (
                  <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)] p-3 text-xs sm:grid-cols-4">
                    <div>
                      <span className="block text-[10px] uppercase text-[var(--muted)]">
                        Symbol
                      </span>
                      <span className="font-semibold text-[var(--foreground)]">
                        {liveOrder.symbol}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] uppercase text-[var(--muted)]">
                        Side / Kind
                      </span>
                      <span
                        className={`font-semibold ${
                          liveOrder.side.toUpperCase() === 'BUY'
                            ? 'text-emerald-500'
                            : 'text-red-400'
                        }`}
                      >
                        {liveOrder.side} · {liveOrder.orderKind}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] uppercase text-[var(--muted)]">
                        Quantity
                      </span>
                      <span className="font-mono font-semibold text-[var(--foreground)]">
                        {liveOrder.quantity}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] uppercase text-[var(--muted)]">
                        Price
                      </span>
                      <span className="font-mono text-[var(--foreground)]">
                        {liveOrder.price ?? 'Market'}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] uppercase text-[var(--muted)]">
                        Stop Loss
                      </span>
                      <span className="font-mono text-[var(--foreground)]">
                        {liveOrder.stopLoss ?? 'None'}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] uppercase text-[var(--muted)]">
                        Take Profit
                      </span>
                      <span className="font-mono text-[var(--foreground)]">
                        {liveOrder.takeProfit ?? 'None'}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] uppercase text-[var(--muted)]">
                        Instance
                      </span>
                      <span className="font-mono text-[var(--foreground)]">
                        {liveOrder.targetInstanceId ?? 'default'}
                      </span>
                    </div>
                  </div>
                )}

                {liveOrder && (() => {
                  const preview = computeOrderPreviewMetrics(liveOrder);
                  const isOpen = Boolean(previewOpenIds[proposal.id]);

                  return (
                    <div className="mt-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-testid={`proposal-preview-btn-${proposal.id}`}
                        onPress={() =>
                          setPreviewOpenIds((prev) => ({
                            ...prev,
                            [proposal.id]: !prev[proposal.id],
                          }))
                        }
                      >
                        {isOpen ? 'Hide Chart Preview' : 'Preview on Chart'}
                      </Button>

                      {isOpen && (
                        <div
                          data-testid={`proposal-preview-panel-${proposal.id}`}
                          className="mt-2 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent)]/5 p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-[var(--foreground)]">
                            <span>
                              {liveOrder.symbol} · {liveOrder.side} Chart Level Preview
                            </span>
                            {preview.rrRatio && (
                              <span
                                data-testid={`proposal-rr-${proposal.id}`}
                                className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] text-emerald-500"
                              >
                                R:R {preview.rrRatio}
                              </span>
                            )}
                          </div>
                          <div className="mt-2 grid grid-cols-3 gap-2 font-mono text-[11px]">
                            <div className="rounded border border-red-500/30 bg-red-500/5 px-2 py-1 text-red-400">
                              SL: {preview.sl ?? 'N/A'}
                            </div>
                            <div className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-[var(--foreground)]">
                              Entry: {preview.entry ?? 'Market'}
                            </div>
                            <div className="rounded border border-emerald-500/30 bg-emerald-500/5 px-2 py-1 text-emerald-500">
                              TP: {preview.tp ?? 'N/A'}
                            </div>
                          </div>
                          {preview.riskPct && (
                            <p className="mt-1.5 text-[11px] text-[var(--muted)]">
                              Stop distance from entry: <strong>{preview.riskPct}</strong>
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {adjustment && (
                  <div className="mt-3 space-y-2">
                    <div className="flex items-center gap-2 text-xs text-[var(--muted)]">
                      <span>Target account:</span>
                      <code className="rounded bg-[var(--background)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--foreground)]">
                        {adjustment.targetAccount ?? 'paper'}
                      </code>
                    </div>
                    <ul className="space-y-2">
                      {adjustment.changes.map((change, index) =>
                        renderAdjustmentChange(change, index),
                      )}
                    </ul>
                  </div>
                )}

                {proposal.riskCheck.violations.length > 0 && (
                  <div
                    role="alert"
                    className="mt-3 rounded-lg border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-400"
                  >
                    <p className="flex items-center gap-1.5 font-semibold">
                      <ShieldAlert size={13} />
                      <span>Risk Gate Violations</span>
                    </p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {proposal.riskCheck.violations.map((item, idx) => (
                        <li key={idx}>{formatRiskMessage(item)}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {proposal.riskCheck.warnings.length > 0 && (
                  <div
                    role="status"
                    className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-500"
                  >
                    <p className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle size={13} />
                      <span>Risk Gate Warnings</span>
                    </p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {proposal.riskCheck.warnings.map((item, idx) => (
                        <li key={idx}>{formatRiskMessage(item)}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {isPending ? (
                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3">
                    <Input
                      label={`Decision note for ${proposal.title}`}
                      labelHidden
                      placeholder="Optional decision note…"
                      value={notes[proposal.id] ?? ''}
                      onChange={(value) =>
                        setNotes((current) => ({
                          ...current,
                          [proposal.id]: value,
                        }))
                      }
                      className="min-w-[200px] flex-1"
                    />
                    <Button
                      type="button"
                      variant="primary"
                      isDisabled={busy || !proposal.riskCheck.passed}
                      onPress={() => {
                        void handleDecision(proposal.id, 'approve');
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <CheckCircle2 size={14} />
                      <span>{busy ? 'Working…' : 'Approve'}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      isDisabled={busy}
                      onPress={() => {
                        void handleDecision(proposal.id, 'reject');
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-red-500/40 px-3 py-1.5 text-xs font-semibold text-red-400 transition hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <XCircle size={14} />
                      <span>Reject</span>
                    </Button>
                  </div>
                ) : (
                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[var(--border)] pt-2.5 text-[11px] text-[var(--muted)]">
                    <span>Decided: {formatDate(proposal.decidedAt)}</span>
                    {proposal.decidedBy && <span>By: {proposal.decidedBy}</span>}
                    {proposal.decisionNote && (
                      <span>Note: &ldquo;{proposal.decisionNote}&rdquo;</span>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
