import { describe, expect, it } from 'vitest';

import type { AuthAccess } from '../../../src/features/copy-trading/types.ts';
import type { MarketSymbol } from '../../../src/features/market-data/api.ts';
import {
  FREE_FALLBACK_SYMBOL,
  resolveDefaultSymbol,
  withDefaultSymbol,
} from '../../../src/features/workspaces/guestMarketAccess.ts';
import {
  changePaneSymbol,
  createPane,
  createWorkspace,
  setDefaultPaneSymbol,
} from '../../../src/features/workspaces/model.ts';

const signal = new AbortController().signal;
const access = (mt5Data: boolean) => ({ mt5Data }) as AuthAccess;
const symbols =
  (...ids: string[]) =>
  async () =>
    ids.map((id) => ({ id, name: id, source: 'mt5' }) as MarketSymbol);

describe('default chart symbol', () => {
  it('keeps XAUUSD when the default MT5 source lists it', async () => {
    await expect(
      resolveDefaultSymbol(access(true), signal, symbols('EURUSD', 'XAUUSD')),
    ).resolves.toBe('XAUUSD');
  });

  it('uses free Binance gold without XAUUSD or MT5 data', async () => {
    await expect(
      resolveDefaultSymbol(access(true), signal, symbols('mt5-x:XAUUSD', 'EURUSD')),
    ).resolves.toBe(FREE_FALLBACK_SYMBOL);
    await expect(resolveDefaultSymbol(access(false), signal, symbols())).resolves.toBe(
      FREE_FALLBACK_SYMBOL,
    );
  });

  it('keeps the current default when symbols cannot be read', async () => {
    const failing = async () => {
      throw new Error('offline');
    };
    await expect(resolveDefaultSymbol(null, signal, failing)).resolves.toBeNull();
  });

  it('switches only panes still on their default symbol', () => {
    setDefaultPaneSymbol('XAUUSD');
    const workspace = createWorkspace();
    const picked = changePaneSymbol(createPane(), 'EURUSD');
    const explicit = createPane('XAUUSD');
    workspace.document.layout.panes.push(picked, explicit);
    const collection = { activeId: workspace.id, openIds: [], items: [workspace] };

    const next = withDefaultSymbol(collection, FREE_FALLBACK_SYMBOL);
    const panes = next.items[0]!.document.layout.panes;

    expect(panes.map((pane) => pane.symbol)).toEqual([
      FREE_FALLBACK_SYMBOL,
      'EURUSD',
      'XAUUSD',
    ]);
    expect(next.items[0]!.dirty).toBe(true);
    expect(withDefaultSymbol(next, FREE_FALLBACK_SYMBOL)).toBe(next);
  });
});
