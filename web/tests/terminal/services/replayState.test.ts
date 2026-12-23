import { describe, expect, it, vi } from 'vitest';
import { useTradingStore } from '../../../src/features/terminal/services/store/store.tsx';

vi.mock('../../../src/features/terminal/services/api.ts', () => ({ api: {} }));
vi.mock('../../../src/features/terminal/services/ws.ts', () => ({
  wsClient: { state: 'disconnected', onStateChange: vi.fn() },
}));

describe('replay session lifetime', () => {
  it('preserves loaded history across pause, speed, and resume actions', () => {
    useTradingStore
      .getState()
      .onReplayStateChanged('started', { cursorTimestamp: 1_700_000_000_000 });
    const version = useTradingStore.getState().replayVersion;
    useTradingStore.setState({
      replayStep: 'tick',
      replayTickPosition: { symbol: 'XAUUSD', sequence: 2 },
    });
    useTradingStore.getState().onReplayStateChanged('paused');
    useTradingStore.getState().onReplayStateChanged('speed', { speed: 5 });
    expect(useTradingStore.getState().replayPaused).toBe(true);
    useTradingStore.getState().onReplayStateChanged('resumed');
    expect(useTradingStore.getState().replayVersion).toBe(version);
    expect(useTradingStore.getState().replaySpeed).toBe(5);
    expect(useTradingStore.getState().replayTickPosition?.sequence).toBe(2);
    useTradingStore.getState().onReplayStateChanged('stopped');
    expect(useTradingStore.getState().replayVersion).toBe(version + 1);
    expect(useTradingStore.getState().replayTickPosition).toBeNull();
    expect(useTradingStore.getState().replayStep).toBe('tick');
  });
});
