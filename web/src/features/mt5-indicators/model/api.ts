import { accountRequest } from '../../auth/api.ts';

export type Mt5LibraryItem = {
  id: string;
  name: string;
  size: number;
  uploadedAt: number;
  discovered: boolean;
};

export type BridgeInputKind = 'group' | 'bool' | 'number' | 'color' | 'text';

export type BridgeInput = {
  name: string;
  value: string;
  kind: BridgeInputKind;
  group: string;
};

export type BridgePlot = {
  title: string;
  draw: string;
  style: string;
  width: number;
  colors: (string | null)[];
  arrow: number | null;
  shift: number;
};

export type BridgeLevel = {
  value: number;
  color: string | null;
  style: string;
  width: number;
  text: string;
};

export type BridgeTemplate = {
  window: number;
  plots: BridgePlot[];
  levels: BridgeLevel[];
  inputs: BridgeInput[];
};

/** One MT5 chart object as the bridge reads it (see ZoneTradingBridge.mq5). */
export type BridgeObject = {
  n: string;
  t: number;
  w: number;
  c: number;
  s: number;
  wd: number;
  bk: number;
  z?: number;
  p?: [number, number | null][];
  co?: number;
  x?: number;
  y?: number;
  xs?: number;
  ys?: number;
  bg?: number;
  bc?: number;
  bt?: number;
  rl?: number;
  rr?: number;
  f?: number;
  tx?: string;
  fn?: string;
  fs?: number;
  an?: number;
  ang?: number | null;
  ac?: number;
  img?: string;
  lv?: [number | null, number, number, number, string][];
};

export type BridgeState = 'loading' | 'running' | 'error' | 'stopped';

export type BridgePayload = {
  id: string;
  state: BridgeState;
  error?: string;
  seq: number;
  full?: boolean;
  start?: number;
  length?: number;
  first?: number | null;
  window?: number;
  times?: number[];
  buffers?: (number | null)[][];
  objects?: BridgeObject[];
  comment?: string;
  template?: BridgeTemplate;
};

export async function listMt5Indicators(): Promise<Mt5LibraryItem[]> {
  return (await accountRequest<{ items: Mt5LibraryItem[] }>('/mt5-indicators/library'))
    .items;
}

export async function uploadMt5Indicator(file: File): Promise<Mt5LibraryItem> {
  const result = await accountRequest<{ item: Mt5LibraryItem }>(
    `/mt5-indicators/library?name=${encodeURIComponent(file.name)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: await file.arrayBuffer(),
    },
  );

  return result.item;
}

export async function removeMt5Indicator(id: string): Promise<void> {
  await accountRequest(`/mt5-indicators/library/${id}`, { method: 'DELETE' });
}

export async function mt5IndicatorInputs(
  id: string,
): Promise<{ discovered: boolean; inputs: BridgeInput[] }> {
  return accountRequest(`/mt5-indicators/library/${id}/inputs`);
}

export async function subscribeMt5Indicator(body: {
  library: string;
  symbol: string;
  minutes: number;
  inputs: Record<string, string | number | boolean>;
  bars: number;
  restart?: boolean;
}): Promise<{ id: string; state: BridgeState }> {
  return accountRequest('/mt5-indicators/subscriptions', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function readMt5Indicator(
  id: string,
  since: number,
  signal: AbortSignal,
): Promise<BridgePayload> {
  return accountRequest(`/mt5-indicators/subscriptions/${id}?since=${since}`, {
    signal,
  });
}

export async function unsubscribeMt5Indicator(id: string): Promise<void> {
  await accountRequest(`/mt5-indicators/subscriptions/${id}`, { method: 'DELETE' });
}
