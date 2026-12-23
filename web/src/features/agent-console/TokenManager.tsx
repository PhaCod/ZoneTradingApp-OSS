import { AlertTriangle, Check, Copy, KeyRound, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

import { Button, Checkbox, Input, NumberField } from '../../shared/ui/index.ts';
import { createAgentToken, listAgentTokens, revokeAgentToken } from './api.ts';
import {
  AGENT_SCOPES,
  type AgentScope,
  type AgentTokenRecord,
} from './types.ts';

interface TokenManagerProps {
  onTokenCreated?: (plaintextToken: string) => void;
}

const DEFAULT_SCOPES: AgentScope[] = [
  'read:market',
  'read:portfolio',
  'run:backtest',
  'trade:paper',
];

function formatTimestamp(iso: string | null): string {
  if (!iso) {
    return 'Never';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }

  return date.toLocaleString();
}

function getTokenStatus(record: AgentTokenRecord): 'active' | 'revoked' | 'expired' {
  if (record.revokedAt) {
    return 'revoked';
  }
  const expiresAt = Date.parse(record.expiresAt);
  if (!Number.isNaN(expiresAt) && expiresAt <= Date.now()) {
    return 'expired';
  }

  return 'active';
}

export function TokenManager({ onTokenCreated }: TokenManagerProps) {
  const [tokens, setTokens] = useState<AgentTokenRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [expiresInDays, setExpiresInDays] = useState(30);
  const [selectedScopes, setSelectedScopes] = useState<AgentScope[]>(DEFAULT_SCOPES);
  const [creating, setCreating] = useState(false);

  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void listAgentTokens()
      .then((records) => {
        if (active) {
          setTokens(records);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Failed to load agent tokens.');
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

  const toggleScope = (scope: AgentScope) => {
    setSelectedScopes((current) =>
      current.includes(scope)
        ? current.filter((item) => item !== scope)
        : [...current, scope],
    );
  };

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || selectedScopes.length === 0) {
      return;
    }

    const clampedDays = Math.min(90, Math.max(1, Math.round(expiresInDays || 30)));
    setCreating(true);
    setError(null);
    try {
      const response = await createAgentToken({
        name: trimmedName,
        scopes: selectedScopes,
        expiresInDays: clampedDays,
      });
      setTokens((current) => [response.record, ...current]);
      setCreatedToken(response.token);
      setCopiedToken(false);
      setName('');
      onTokenCreated?.(response.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create token.');
    } finally {
      setCreating(false);
    }
  };

  const handleCopyToken = async () => {
    if (!createdToken) {
      return;
    }
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(createdToken);
        setCopiedToken(true);
      }
    } catch {
      setCopiedToken(false);
    }
  };

  const handleRevoke = async (tokenId: string) => {
    setRevokingId(tokenId);
    setError(null);
    try {
      const response = await revokeAgentToken(tokenId);
      setTokens((current) =>
        current.map((item) =>
          item.id === tokenId
            ? { ...item, revokedAt: response.revokedAt || new Date().toISOString() }
            : item,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke token.');
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="space-y-4">
      {createdToken && (
        <div
          role="status"
          data-testid="one-time-token-banner"
          className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-emerald-400">
                Token created — copy it now
              </p>
              <p className="text-xs text-[var(--muted)]">
                For security, the plaintext token is shown only once and cannot be retrieved
                again.
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              isIconOnly
              aria-label="Dismiss token banner"
              onPress={() => setCreatedToken(null)}
              className="cursor-pointer rounded p-1 text-[var(--muted)] hover:text-[var(--foreground)]"
            >
              <X size={14} />
            </Button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code
              data-testid="one-time-token-value"
              className="flex-1 break-all rounded-lg border border-[var(--border)] bg-black/70 px-3 py-2 font-mono text-xs text-emerald-300"
            >
              {createdToken}
            </code>
            <Button
              type="button"
              variant="primary"
              onPress={() => {
                void handleCopyToken();
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-500"
            >
              {copiedToken ? <Check size={14} /> : <Copy size={14} />}
              <span>{copiedToken ? 'Copied Token' : 'Copy Token'}</span>
            </Button>
          </div>
        </div>
      )}

      <section
        aria-label="Create Agent Token"
        className="rounded-xl border border-[var(--border)] bg-[var(--surface,var(--background))] p-4"
      >
        <div className="flex items-center gap-2">
          <KeyRound
            size={16}
            className="text-[var(--accent)]"
            aria-hidden="true"
          />
          <div>
            <h2 className="text-sm font-semibold text-[var(--foreground)]">
              Create Scoped Agent Token
            </h2>
            <p className="text-xs text-[var(--muted)]">
              Grant least-privilege scopes for external AI agents (expires in 1–90 days).
            </p>
          </div>
        </div>

        <form
          onSubmit={(event) => {
            void handleCreate(event);
          }}
          className="mt-4 space-y-4"
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <Input
                label="Token Name"
                value={name}
                onChange={setName}
                placeholder="e.g. Codex Local Backtester"
                inputProps={{ id: 'agent-token-name' }}
              />
            </div>

            <NumberField
              label="Expires In (Days)"
              min={1}
              max={90}
              step={1}
              value={expiresInDays}
              onChange={(value) =>
                setExpiresInDays(Number.isNaN(value) ? 1 : Math.round(value))
              }
            />
          </div>

          <fieldset>
            <legend className="text-xs font-medium text-[var(--foreground)]">
              Scopes ({selectedScopes.length} selected)
            </legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {AGENT_SCOPES.map((scope) => {
                const checked = selectedScopes.includes(scope.id);

                return (
                  <div
                    key={scope.id}
                    className={`rounded-lg border p-2.5 text-xs transition ${
                      checked
                        ? 'border-[var(--accent)] bg-[var(--accent)]/5'
                        : 'border-[var(--border)] hover:border-[var(--foreground)]/30'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Checkbox
                        label={scope.id}
                        checked={checked}
                        onChange={() => toggleScope(scope.id)}
                      />
                      {scope.elevated && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-500">
                          <AlertTriangle size={10} />
                          Elevated
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 pl-6 text-[11px] text-[var(--muted)]">
                      {scope.description}
                    </p>
                  </div>
                );
              })}
            </div>
          </fieldset>

          <div className="flex items-center justify-end gap-2">
            <Button
              type="submit"
              variant="primary"
              isDisabled={creating || !name.trim() || selectedScopes.length === 0}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus size={14} />
              <span>{creating ? 'Creating…' : 'Create Token'}</span>
            </Button>
          </div>
        </form>
      </section>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400"
        >
          {error}
        </div>
      )}

      <section
        aria-label="Agent Tokens List"
        className="rounded-xl border border-[var(--border)] bg-[var(--surface,var(--background))] p-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[var(--foreground)]">
            Active &amp; Revoked Tokens
          </h2>
          <span className="text-xs text-[var(--muted)]">{tokens.length} total</span>
        </div>

        {loading ? (
          <p className="mt-3 text-xs text-[var(--muted)]">Loading tokens…</p>
        ) : tokens.length === 0 ? (
          <p className="mt-3 text-xs text-[var(--muted)]">
            No agent tokens created yet. Create a scoped token above to connect Codex or
            Claude.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--muted)]">
                  <th className="py-2 pr-3 font-medium">Name</th>
                  <th className="py-2 pr-3 font-medium">Prefix</th>
                  <th className="py-2 pr-3 font-medium">Scopes</th>
                  <th className="py-2 pr-3 font-medium">Expires</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {tokens.map((record) => {
                  const status = getTokenStatus(record);

                  return (
                    <tr
                      key={record.id}
                      className="border-b border-[var(--border)]/60 last:border-b-0"
                    >
                      <td className="py-2.5 pr-3 font-medium text-[var(--foreground)]">
                        {record.name}
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-[11px] text-[var(--muted)]">
                        {record.prefix}
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-wrap gap-1">
                          {record.scopes.map((scope) => (
                            <span
                              key={scope}
                              className="rounded border border-[var(--border)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--foreground)]"
                            >
                              {scope}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 text-[var(--muted)]">
                        {formatTimestamp(record.expiresAt)}
                      </td>
                      <td className="py-2.5 pr-3">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                            status === 'active'
                              ? 'bg-emerald-500/15 text-emerald-500'
                              : status === 'revoked'
                                ? 'bg-red-500/15 text-red-400'
                                : 'bg-amber-500/15 text-amber-500'
                          }`}
                        >
                          {status}
                        </span>
                      </td>
                      <td className="py-2.5 text-right">
                        {status === 'active' ? (
                          <Button
                            type="button"
                            variant="ghost"
                            isDisabled={revokingId === record.id}
                            onPress={() => {
                              void handleRevoke(record.id);
                            }}
                            aria-label={`Revoke ${record.name}`}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-red-500/40 px-2 py-1 text-[11px] font-medium text-red-400 transition hover:bg-red-500/10 disabled:opacity-50"
                          >
                            <Trash2 size={12} />
                            <span>
                              {revokingId === record.id ? 'Revoking…' : 'Revoke'}
                            </span>
                          </Button>
                        ) : (
                          <span className="text-[11px] text-[var(--muted)]">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
