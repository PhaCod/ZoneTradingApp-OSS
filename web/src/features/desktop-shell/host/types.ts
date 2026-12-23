import type { HostMessage } from './hostClient.ts';

export type HostSnapshot = {
  version: string;
  panelRequests: number;
  server: {
    state: 'stopped' | 'starting' | 'running' | 'stopping' | 'error';
    reason: string;
    suggestedPort: number | null;
    url: string;
    port: number;
  };
  dataDir: string;
  share: { state: string; url: string } | null;
  wizard: boolean;
  pendingPasswords: { id: string; name: string; login: number | null }[];
  arrange: boolean;
};

export type Mt5Instance = {
  id: string;
  name: string;
  terminalPath: string;
  portable: boolean;
  role: 'data' | 'trade' | 'both';
  autostart: boolean;
  login: number | null;
  server: string;
  askPassword: boolean;
  investorPassword: boolean;
  managedFolder: boolean;
  startHidden: boolean;
  defaultData: boolean;
  passwordKept: boolean;
};

export type Mt5Row = {
  instance: Mt5Instance;
  status: string | null;
  connected: boolean;
  account: Record<string, unknown> | null;
  ping: number | null;
  algo: boolean | null;
  /** Saved [Experts] settings allow the MetaTrader5 Python API to trade. */
  python: boolean | null;
  errorText: string;
};

export type TestResult = { ok: boolean; text: string };

export type { HostMessage };

/** One step of "Allow Python trading" or an observed Algo Trading change. */
export interface PythonJournalEntry {
  at: number;
  id: string;
  name: string;
  action: string;
  ok: boolean;
  detail: string;
}
