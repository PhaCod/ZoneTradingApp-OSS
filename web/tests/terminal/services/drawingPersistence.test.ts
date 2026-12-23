import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { storage } from '../../terminal-storage.ts';
import {
  persistentDrawings,
  disposeDrawingPersistence,
  drawingRevision,
  migrateGuestDrawingAliases,
} from '../../../src/features/terminal/services/drawingPersistence.ts';
import {
  initializeTerminalStorage,
  terminalSnapshot,
} from '../../../src/features/terminal/integration/storage.ts';
import type { DrawingLine } from '../../../src/features/terminal/pages/trading/constants.ts';

const drawing = (id: string): DrawingLine => ({
  id,
  type: 'trendline',
  price: 100,
  price2: 120,
  time: 100,
  time2: 200,
  color: '#123456',
});
beforeEach(() => {
  storage.clear();
  disposeDrawingPersistence();
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
  disposeDrawingPersistence();
});

describe('guest workspace drawing persistence', () => {
  it('merges old server aliases once while keeping guest drawings workspace-scoped', async () => {
    const identity = {
      key: '["mt5-server-symbol","icmarkets-demo","XAUUSD"]',
      server: 'ICMarkets-Demo',
      symbol: 'XAUUSD',
      legacySymbols: ['XAUUSD', 'mt5-one:XAUUSD', 'mt5-two:XAUUSD'],
    };
    await persistentDrawings.save('mt5-one:XAUUSD', '5m', drawing('first'));
    await persistentDrawings.save('mt5-two:XAUUSD', '5m', drawing('second'));

    migrateGuestDrawingAliases(identity);
    expect(
      (await persistentDrawings.list(identity.key)).map((item) => item.id).sort(),
    ).toEqual(['first', 'second']);

    const firstWorkspace = structuredClone(terminalSnapshot());
    initializeTerminalStorage('other', { version: 1, values: {} });
    expect(await persistentDrawings.list(identity.key)).toEqual([]);
    await persistentDrawings.save('mt5-two:XAUUSD', '5m', drawing('other'));
    migrateGuestDrawingAliases(identity);
    expect((await persistentDrawings.list(identity.key)).map((item) => item.id)).toEqual([
      'other',
    ]);

    initializeTerminalStorage('first', firstWorkspace);
    expect(
      (await persistentDrawings.list(identity.key)).map((item) => item.id).sort(),
    ).toEqual(['first', 'second']);
  });

  it('keeps hundreds of drawings and applies a single edit without legacy HTTP writes', async () => {
    for (let i = 0; i < 250; i++) {
      await persistentDrawings.save('XAUUSD', '5m', drawing(String(i)));
    }
    await persistentDrawings.save('XAUUSD', '1h', {
      ...drawing('125'),
      text: 'Updated',
      textOffsetX: 12,
    });
    const result = await persistentDrawings.list('XAUUSD');
    expect(result).toHaveLength(250);
    expect(result.find((item) => item.id === '125')).toMatchObject({
      text: 'Updated',
      textOffsetX: 12,
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(drawingRevision('XAUUSD', null)).toBe(251);
  });
  it('keeps guest symbols isolated inside each workspace', async () => {
    await persistentDrawings.save('XAUUSD', '5m', drawing('gold'));
    await persistentDrawings.save('EURUSD', '5m', drawing('euro'));
    const first = structuredClone(terminalSnapshot());
    initializeTerminalStorage('other', { version: 1, values: {} });
    expect(await persistentDrawings.list('XAUUSD')).toEqual([]);
    initializeTerminalStorage('first', first);
    expect((await persistentDrawings.list('EURUSD'))[0]?.id).toBe('euro');
  });
  it('preserves deletions and an empty chart through a BE workspace snapshot reload', async () => {
    await persistentDrawings.save('XAUUSD', '5m', drawing('one'));
    await persistentDrawings.save('XAUUSD', '5m', drawing('two'));
    await persistentDrawings.remove('XAUUSD', 'one');
    const saved = structuredClone(terminalSnapshot());
    initializeTerminalStorage('other', { version: 1, values: {} });
    expect(await persistentDrawings.list('XAUUSD')).toEqual([]);
    initializeTerminalStorage('restored', saved);
    expect((await persistentDrawings.list('XAUUSD')).map((item) => item.id)).toEqual([
      'two',
    ]);
    await persistentDrawings.clear('XAUUSD');
    initializeTerminalStorage('restored-again', structuredClone(terminalSnapshot()));
    expect(await persistentDrawings.list('XAUUSD')).toEqual([]);
  });
  it('does not expose mutable drawing references to callers', async () => {
    const original = drawing('one');
    await persistentDrawings.save('XAUUSD', '5m', original);
    original.price = 200;
    const copy = await persistentDrawings.list('XAUUSD');
    copy[0]!.price = 300;
    expect((await persistentDrawings.list('XAUUSD'))[0]?.price).toBe(100);
  });
});
