import { describe, expect, it, vi } from 'vitest';
import { createLayout, changeLayout } from '../../../src/features/workspaces/model.ts';
import {
  captureWorkspace,
  workspaceScope,
} from '../../../src/features/chart-assistant/model/workspace-context.ts';
import { normalizeModels } from '../../../src/features/chart-assistant/model/models.ts';
import type { ChartAnalysisHost } from '../../../src/features/terminal/pages/trading/chart-analysis-context/helpers.ts';

function host(
  symbol: string,
  timeframe: ChartAnalysisHost['timeframe'],
  price = 2600,
): ChartAnalysisHost {
  return {
    scope: `${symbol}:${timeframe}`,
    symbol,
    timeframe,
    drawings: [{ id: `${symbol}-drawing`, type: 'horizontal', price, color: '#123456' }],
    saving: false,
    canStartNew: true,
    open: vi.fn(),
    close: vi.fn(),
    deleted: vi.fn(),
    save: vi.fn(),
    tools: {
      capture: vi.fn(() => ({
        candles: Array.from({ length: 300 }, (_, index) => ({
          time: 1_700_000_000 + index * 60,
          open: price,
          high: price + 2,
          low: price - 2,
          close: price + 1,
          volume: 10,
        })),
        replay: symbol === 'USTEC',
        priceOffset: 5,
      })),
      add: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    },
  };
}

describe('workspace AI snapshots', () => {
  it('captures every pane once, including non-focused symbols and timeframes, without edit callbacks or secrets', () => {
    const layout = changeLayout(createLayout(), '4');
    const hosts = new Map<string, ChartAnalysisHost>();
    layout.panes.forEach((pane, index) => {
      pane.symbol = index === 3 ? 'USTEC' : 'XAUUSD';
      pane.timeframe = (['1m', '15m', '1h', '4h'] as const)[index]!;
      hosts.set(pane.id, host(pane.symbol, pane.timeframe, index === 3 ? 20_000 : 2600));
    });
    const snapshot = captureWorkspace(layout, hosts, hosts.get(layout.activePaneId));
    expect(snapshot.workspace.panes.map((pane) => [pane.symbol, pane.timeframe])).toEqual(
      [
        ['XAUUSD', '1m'],
        ['XAUUSD', '15m'],
        ['XAUUSD', '1h'],
        ['USTEC', '4h'],
      ],
    );
    expect(snapshot.targetPaneId).toBe(layout.activePaneId);
    expect(
      snapshot.workspace.panes.every(
        (pane) => pane.candles.length === 180 && pane.status === 'ready',
      ),
    ).toBe(true);
    expect(snapshot.workspace.panes[3]).toMatchObject({
      replay: true,
      priceBasis: 'broker',
      displayPriceOffset: 5,
    });
    expect(snapshot.candles[0]!.open).toBe(2600);
    expect(snapshot.workspace.panes[3]!.candles[0]!.open).toBe(20_000);
    for (const current of hosts.values()) {
      expect(current.tools!.capture).toHaveBeenCalledTimes(1);
      expect(current.tools!.add).not.toHaveBeenCalled();
      expect(current.tools!.update).not.toHaveBeenCalled();
    }
    expect(JSON.stringify(snapshot)).not.toMatch(/apiKey|accessToken|tools|function/);
  });

  it('marks absent and stale pane hosts unavailable rather than borrowing the focused chart', () => {
    const layout = changeLayout(createLayout(), '2-columns');
    const first = layout.panes[0]!;
    const second = layout.panes[1]!;
    const stale = host('USTEC', '1h');
    const snapshot = captureWorkspace(
      layout,
      new Map([[second.id, stale]]),
      host(first.symbol, first.timeframe),
    );
    expect(snapshot.workspace.panes.map((pane) => pane.status)).toEqual([
      'unavailable',
      'unavailable',
    ]);
    expect(
      snapshot.workspace.panes.every(
        (pane) => !pane.candles.length && !pane.drawings.length,
      ),
    ).toBe(true);
    expect(stale.tools!.capture).not.toHaveBeenCalled();
  });

  it('bounds heavy settings without mutating workspace records or dropping entire pane identities', () => {
    const layout = changeLayout(createLayout(), '4');
    const hosts = new Map<string, ChartAnalysisHost>();
    layout.panes.forEach((pane) => {
      pane.indicators = Array.from({ length: 32 }, (_, index) => ({
        id: `indicator-${index}`,
        definitionId: 'pine.script',
        version: 1,
        enabled: true,
        style: {},
        inputs: { text: 'a'.repeat(3900) },
      }));
      hosts.set(pane.id, host(pane.symbol, pane.timeframe));
    });
    const before = structuredClone(layout);
    const snapshot = captureWorkspace(
      layout,
      hosts,
      hosts.get(layout.activePaneId),
      32_000,
    );
    expect(JSON.stringify(snapshot).length).toBeLessThan(32_000);
    expect(snapshot.workspace.panes).toHaveLength(4);
    expect(snapshot.workspace.panes.every((pane) => pane.candles.length > 0)).toBe(true);
    expect(layout).toEqual(before);
  });

  it('invalidates proposals when any pane changes symbol, timeframe or layout, not on ordinary indicator updates', () => {
    const layout = changeLayout(createLayout(), '2-columns');
    const scope = workspaceScope(layout);
    const update = structuredClone(layout);
    update.panes[1]!.timeframe = '1h';
    expect(workspaceScope(update)).not.toBe(scope);
    update.panes[1]!.timeframe = layout.panes[1]!.timeframe;
    update.panes[1]!.settings.showAskLine = true;
    expect(workspaceScope(update)).toBe(scope);
  });
});

it('keeps provider catalog order and readable names, with older Core string-list compatibility', () => {
  expect(
    normalizeModels({
      models: ['claude-old', 'claude-new', 'claude-new'],
      catalog: [
        { id: 'claude-new', name: 'Claude New' },
        { id: 'claude-old', name: 'Claude Old' },
      ],
    }),
  ).toEqual([
    { id: 'claude-new', name: 'Claude New' },
    { id: 'claude-old', name: 'Claude Old' },
  ]);
  expect(normalizeModels({ models: ['gpt-4.1-mini', 'gemini-pro'] })).toEqual([
    { id: 'gpt-4.1-mini', name: 'GPT 4.1 mini' },
    { id: 'gemini-pro', name: 'Gemini Pro' },
  ]);
});
