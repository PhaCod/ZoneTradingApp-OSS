import { AlertTriangle, Check, OctagonAlert, Save, Shield } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

import { Button, Checkbox, Input, NumberField } from '../../shared/ui/index.ts';
import {
  getAgentRiskPolicy,
  getExecutionAutonomy,
  triggerExecutionKillSwitch,
  updateAgentRiskPolicy,
  updateExecutionAutonomy,
} from './api.ts';
import type { AutonomyMode, ExecutionAutonomyState, RiskPolicy } from './types.ts';

const DEFAULT_POLICY: RiskPolicy = {
  max_lot: 1.0,
  max_daily_drawdown_pct: 3.0,
  max_open_positions: 5,
  allowed_symbols: [],
  require_sl: true,
  allow_live_execution: false,
};

function parseSymbols(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
}

export function RiskPolicyPanel() {
  const [policy, setPolicy] = useState<RiskPolicy>(DEFAULT_POLICY);
  const [symbolsInput, setSymbolsInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autonomy, setAutonomy] = useState<ExecutionAutonomyState | null>(null);
  const [pendingMode, setPendingMode] = useState<AutonomyMode>('APPROVAL_REQUIRED');
  const [confirmLiveCheck, setConfirmLiveCheck] = useState(false);
  const [autonomyBusy, setAutonomyBusy] = useState(false);
  const [autonomyNotice, setAutonomyNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([
      getAgentRiskPolicy(),
      Promise.resolve(getExecutionAutonomy()).catch(() => null),
    ])
      .then(([data, autoData]) => {
        if (active) {
          setPolicy(data);
          setSymbolsInput(data.allowed_symbols.join(', '));
          if (autoData) {
            setAutonomy(autoData);
            setPendingMode(autoData.autonomyMode);
          }
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Failed to load risk policy.');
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
  }, []);

  const handleApplyAutonomy = async () => {
    if (pendingMode === 'AUTONOMOUS_LIVE' && !confirmLiveCheck) {
      setAutonomyNotice('Please confirm live capital risk before enabling Autonomous (Live).');

      return;
    }
    setAutonomyBusy(true);
    setAutonomyNotice(null);
    try {
      const updated = await updateExecutionAutonomy({
        autonomyMode: pendingMode,
        confirmLive: pendingMode === 'AUTONOMOUS_LIVE' ? confirmLiveCheck : false,
      });
      setAutonomy(updated);
      setPendingMode(updated.autonomyMode);
      setAutonomyNotice(`Autonomy mode updated to ${updated.autonomyMode}.`);
    } catch (err) {
      setAutonomyNotice(err instanceof Error ? err.message : 'Failed to update autonomy mode.');
    } finally {
      setAutonomyBusy(false);
    }
  };

  const handleKillSwitch = async (activate: boolean) => {
    setAutonomyBusy(true);
    setAutonomyNotice(null);
    try {
      const res = await triggerExecutionKillSwitch({
        active: activate,
        reason: activate ? 'Emergency kill switch clicked in Agent Console' : 'Reset by human',
        resetCircuitBreaker: !activate,
      });
      setAutonomy((prev) =>
        prev
          ? {
              ...prev,
              killSwitchActive: res.killSwitchActive,
              killSwitchReason: res.reason,
              killSwitchUpdatedAt: res.updatedAt,
            }
          : {
              autonomyMode: pendingMode,
              allowLiveExecution: policy.allow_live_execution,
              maxOrdersPerMinute: 20,
              maxOrdersPerDay: 200,
              maxDailyLoss: 0,
              maxDailyDrawdownPct: policy.max_daily_drawdown_pct,
              maxConsecutiveLosses: 3,
              maxConsecutiveRejects: 3,
              maxNotionalExposure: 0,
              killSwitchActive: res.killSwitchActive,
              killSwitchReason: res.reason,
              killSwitchUpdatedAt: res.updatedAt,
              bots: {},
            },
      );
      setAutonomyNotice(
        activate
          ? `Emergency Kill Switch ACTIVE (${res.elapsedMs}ms). All new bot orders blocked.`
          : 'Kill Switch cleared and circuit breakers reset.',
      );
    } catch (err) {
      setAutonomyNotice(err instanceof Error ? err.message : 'Kill Switch request failed.');
    } finally {
      setAutonomyBusy(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setSaved(false);
    setError(null);
    const payload: RiskPolicy = {
      ...policy,
      allowed_symbols: parseSymbols(symbolsInput),
    };
    try {
      const updated = await updateAgentRiskPolicy(payload);
      setPolicy(updated);
      setSymbolsInput(updated.allowed_symbols.join(', '));
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save risk policy.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-label="Agent Risk Policy"
      className="rounded-xl border border-[var(--border)] bg-[var(--surface,var(--background))] p-4"
    >
      <div className="flex items-center gap-2">
        <Shield
          size={16}
          className="text-[var(--accent)]"
          aria-hidden="true"
        />
        <div>
          <h2 className="text-sm font-semibold text-[var(--foreground)]">
            Server-Side Risk Gate Policy
          </h2>
          <p className="text-xs text-[var(--muted)]">
            Enforced by FastAPI on all agent proposals and again at human approval time.
          </p>
        </div>
      </div>

      {loading ? (
        <p className="mt-4 text-xs text-[var(--muted)]">Loading risk policy…</p>
      ) : (
        <form
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
          className="mt-4 space-y-4"
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <NumberField
              label="Max Lot Size"
              step={0.01}
              min={0.01}
              max={1000}
              value={policy.max_lot}
              onChange={(value) => {
                setSaved(false);
                setPolicy((current) => ({
                  ...current,
                  max_lot: Number.isNaN(value) ? 0.01 : value,
                }));
              }}
            />

            <NumberField
              label="Max Daily Drawdown (%)"
              step={0.1}
              min={0.1}
              max={100}
              value={policy.max_daily_drawdown_pct}
              onChange={(value) => {
                setSaved(false);
                setPolicy((current) => ({
                  ...current,
                  max_daily_drawdown_pct: Number.isNaN(value) ? 0.1 : value,
                }));
              }}
            />

            <NumberField
              label="Max Open Positions"
              step={1}
              min={1}
              max={1000}
              value={policy.max_open_positions}
              onChange={(value) => {
                setSaved(false);
                setPolicy((current) => ({
                  ...current,
                  max_open_positions: Number.isNaN(value) ? 1 : Math.round(value),
                }));
              }}
            />
          </div>

          <Input
            label="Allowed Symbols (comma-separated, leave blank for all)"
            value={symbolsInput}
            onChange={(value) => {
              setSaved(false);
              setSymbolsInput(value);
            }}
            placeholder="e.g. XAUUSD, EURUSD, BTCUSDT"
            inputProps={{ id: 'risk-allowed-symbols' }}
          />

          <div className="space-y-2.5">
            <div className="rounded-lg border border-[var(--border)] p-3 text-xs">
              <Checkbox
                label="Require Stop Loss (require_sl)"
                checked={policy.require_sl}
                onChange={(checked) => {
                  setSaved(false);
                  setPolicy((current) => ({
                    ...current,
                    require_sl: checked,
                  }));
                }}
              />
              <p className="mt-1 pl-6 text-[11px] text-[var(--muted)]">
                Reject any order proposal that omits a valid stop-loss price.
              </p>
            </div>

            <div
              className={`rounded-lg border p-3 text-xs ${
                policy.allow_live_execution
                  ? 'border-red-500/50 bg-red-500/5'
                  : 'border-[var(--border)]'
              }`}
            >
              <Checkbox
                label="Allow Live MT5 Execution (allow_live_execution)"
                checked={policy.allow_live_execution}
                onChange={(checked) => {
                  setSaved(false);
                  setPolicy((current) => ({
                    ...current,
                    allow_live_execution: checked,
                  }));
                }}
              />
              <p className="mt-1 pl-6 text-[11px] text-[var(--muted)]">
                Disabled by default. Only enable if you explicitly want approved live
                proposals to execute against a connected live MT5 terminal.
              </p>
            </div>
          </div>

          {policy.allow_live_execution && (
            <div
              role="alert"
              data-testid="live-execution-warning"
              className="flex items-start gap-2.5 rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-xs text-red-400"
            >
              <AlertTriangle
                size={16}
                className="mt-0.5 shrink-0"
                aria-hidden="true"
              />
              <div>
                <p className="font-semibold">Warning: Live Capital Execution Enabled</p>
                <p className="mt-0.5 text-red-300/90">
                  Enabling <code>allow_live_execution</code> permits approved proposals to
                  route orders to your live MT5 account. Verify lot limits, daily drawdown,
                  and stop-loss rules before saving.
                </p>
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400"
            >
              {error}
            </div>
          )}

          {saved && (
            <div
              role="status"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-500"
            >
              <Check size={14} />
              <span>Risk policy saved.</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <Button
              type="submit"
              variant="primary"
              isDisabled={saving}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Save size={14} />
              <span>{saving ? 'Saving…' : 'Save Risk Policy'}</span>
            </Button>
          </div>
        </form>
      )}

      {!loading && (
        <div
          data-testid="autonomous-bot-controls"
          className="mt-5 space-y-3 border-t border-[var(--border)] pt-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-[var(--foreground)]">
                Autonomous Bot Mode &amp; Emergency Kill Switch
              </h3>
              <p className="text-[11px] text-[var(--muted)]">
                Default is OFF (Approval Required). Human session only — Agent tokens cannot
                enable Live autonomy or clear Kill Switch.
              </p>
            </div>
            <Button
              type="button"
              variant="danger"
              data-testid="emergency-kill-switch-btn"
              isDisabled={autonomyBusy}
              onPress={() => {
                void handleKillSwitch(!(autonomy?.killSwitchActive ?? false));
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white transition ${
                autonomy?.killSwitchActive
                  ? 'bg-amber-600 hover:bg-amber-500'
                  : 'bg-red-600 hover:bg-red-500'
              }`}
            >
              <OctagonAlert size={14} aria-hidden="true" />
              <span>
                {autonomy?.killSwitchActive
                  ? 'Reset Kill Switch'
                  : 'Emergency Kill Switch'}
              </span>
            </Button>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            {(
              [
                ['APPROVAL_REQUIRED', 'Approval Required (OFF)'],
                ['AUTONOMOUS_PAPER', 'Autonomous (Paper)'],
                ['AUTONOMOUS_LIVE', 'Autonomous (Live)'],
              ] as const
            ).map(([mode, label]) => (
              <Button
                key={mode}
                type="button"
                variant="secondary"
                data-testid={`autonomy-mode-${mode}`}
                onPress={() => {
                  setPendingMode(mode);
                  if (mode !== 'AUTONOMOUS_LIVE') {
                    setConfirmLiveCheck(false);
                  }
                }}
                className={`rounded-lg border px-3 py-2 text-left text-xs font-medium transition ${
                  pendingMode === mode
                    ? mode === 'AUTONOMOUS_LIVE'
                      ? 'border-red-500 bg-red-500/10 text-red-400'
                      : 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--foreground)]'
                    : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--foreground)]'
                }`}
              >
                {label}
              </Button>
            ))}
          </div>

          {pendingMode === 'AUTONOMOUS_LIVE' && (
            <div
              role="alert"
              data-testid="autonomous-live-confirm-box"
              className="rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-xs text-red-300"
            >
              <Checkbox
                label="I understand Autonomous (Live) bypasses manual approval and routes orders directly to live execution."
                checked={confirmLiveCheck}
                onChange={setConfirmLiveCheck}
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
            <span data-testid="autonomy-status-summary">
              Active Mode: <strong>{autonomy?.autonomyMode ?? 'APPROVAL_REQUIRED'}</strong>{' '}
              | Kill Switch:{' '}
              <strong
                className={
                  autonomy?.killSwitchActive ? 'text-red-400' : 'text-emerald-400'
                }
              >
                {autonomy?.killSwitchActive ? 'ACTIVE' : 'READY'}
              </strong>{' '}
              | Rate Limit: {autonomy?.maxOrdersPerMinute ?? 20}/min
            </span>
            <Button
              type="button"
              variant="secondary"
              data-testid="apply-autonomy-mode-btn"
              isDisabled={autonomyBusy}
              onPress={() => {
                void handleApplyAutonomy();
              }}
              className="cursor-pointer rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--foreground)]"
            >
              Apply Autonomy Mode
            </Button>
          </div>

          {autonomyNotice && (
            <p role="status" className="text-xs text-[var(--muted)]">
              {autonomyNotice}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
