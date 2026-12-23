import { describe, expect, it } from 'vitest';
import {
  BubbleAlertTracker,
  claimBubbleAlert,
} from '../../../src/features/market-studies/notifications/BubbleAlertTracker.ts';
import { createLatestSignalReader } from '../../../src/features/market-studies/notifications/latestSignal.ts';
import { calculateBubbles } from '../../../src/features/market-studies/calculations/bubbles.ts';
import { raidBars } from './fixtures.ts';

const bubble = calculateBubbles(raidBars, { pivotLength: 1 })[0]!;

describe('new bubble notifications', () => {
  it('seeds old history without announcing it, including an existing open-candle bubble', () => {
    const tracker = new BubbleAlertTracker();
    expect(tracker.observe('XAUUSD', 'M5', 300, bubble, bubble.time)).toBeNull();
    expect(
      tracker.observe('XAUUSD', 'M5', 300, { ...bubble, volume: 9999 }, bubble.time),
    ).toBeNull();
  });
  it('announces a newly appearing current-candle signal before its candle closes, once', () => {
    const tracker = new BubbleAlertTracker();
    tracker.observe('XAUUSD', 'M5', 300, null, bubble.time);
    expect(tracker.observe('XAUUSD', 'M5', 300, bubble, bubble.time)).toMatchObject({
      timeframe: 'M5',
      bubble,
    });
    expect(
      tracker.observe('XAUUSD', 'M5', 300, { ...bubble, volume: 20000 }, bubble.time),
    ).toBeNull();
    tracker.observe('XAUUSD', 'M5', 300, null, bubble.time);
    expect(tracker.observe('XAUUSD', 'M5', 300, bubble, bubble.time)).toBeNull();
  });
  it('tracks each timeframe and symbol independently, ignoring late historical recalculations', () => {
    const tracker = new BubbleAlertTracker();
    for (const [tf, seconds] of [
      ['1s', 1],
      ['M5', 300],
      ['D1', 86400],
    ] as const) {
      tracker.observe('XAUUSD', tf, seconds, null, bubble.time);
      expect(
        tracker.observe(
          'XAUUSD',
          tf,
          seconds,
          { ...bubble, time: bubble.time - 1 },
          bubble.time,
        ),
      ).toBeNull();
      expect(tracker.observe('XAUUSD', tf, seconds, bubble, bubble.time)?.timeframe).toBe(
        tf,
      );
    }
    expect(tracker.observe('EURUSD', 'M5', 300, bubble, bubble.time)).toBeNull();
  });
  it('deduplicates the same event across chart panes without crossing account boundaries', () => {
    const event = { symbol: 'dedupe-test', timeframe: 'M5', seconds: 300, bubble };
    expect(claimBubbleAlert('owner-a', event)).toBe(true);
    expect(claimBubbleAlert('owner-a', event)).toBe(false);
    expect(claimBubbleAlert('owner-b', event)).toBe(true);
    expect(claimBubbleAlert('owner-a', { ...event, seconds: 3600 })).toBe(true);
  });
  it('reuses a computed signal on quiet clock ticks but recalculates new feed references', () => {
    const read = createLatestSignalReader({ pivotLength: 1 }, 550);
    const cursor = raidBars.at(-1)!.time;
    const first = read(raidBars, cursor);
    expect(read(raidBars, cursor + 1)).toBe(first);
    expect(
      read(
        raidBars.map((bar) => ({ ...bar })),
        cursor,
      ),
    ).toEqual(first);
    expect(read(raidBars, raidBars[4]!.time)).toBeNull();
  });
});
