/**
 * Demo WebSocket client.
 *
 * ZoneT ships without a backend, so this replaces the real reconnecting
 * WebSocket with an in-process client backed by the demo event bus + feed
 * (services/demo). It exposes the same public surface the app already uses
 * (connect / subscribe / subscribeAccounts / onStateChange / state), so no
 * consumer (MarketDataBridge, ConnectionIndicator, store, …) had to change.
 */
import { publish, subscribeChannel, type ChannelHandler } from './demo/bus.ts';

export type ConnectionState =
  'connected' | 'connecting' | 'reconnecting' | 'disconnected';
export type WsHandler = ChannelHandler;

class DemoWsClient {
  private _state: ConnectionState = 'disconnected';
  private marketState: ConnectionState | null = null;
  private stateListeners = new Set<(s: ConnectionState) => void>();

  get state(): ConnectionState {
    return this.marketState ?? this._state;
  }

  private setState(next: ConnectionState): void {
    const previous = this.state;
    this._state = next;
    if (previous !== this.state) {
      for (const cb of this.stateListeners) {
        cb(this.state);
      }
    }
  }

  /** The real MT5 stream owns connection status while mounted. */
  setMarketState(next: ConnectionState | null): void {
    const previous = this.state;
    this.marketState = next;
    if (previous !== this.state) {
      for (const cb of this.stateListeners) {
        cb(this.state);
      }
    }
  }

  connect(_token?: string): void {
    this.setState('connecting');
    // Resolve to connected on the next tick so onStateChange subscribers
    // registered synchronously after connect() still receive the transition.
    setTimeout(() => this.setState('connected'), 0);
  }

  disconnect(): void {
    this.setState('disconnected');
  }

  reauthenticate(_token: string): void {
    // No auth in demo mode — nothing to refresh.
  }

  subscribe(channel: string, handler: WsHandler): () => void {
    return subscribeChannel(channel, handler);
  }

  subscribeAccounts(_accountIds: string[]): void {
    // All account events already flow through the "account" channel.
  }

  setSymbolInterest(_symbols: string[]): void {
    // The demo feed streams every symbol; nothing to gate.
  }

  onStateChange(cb: (s: ConnectionState) => void): () => void {
    this.stateListeners.add(cb);
    cb(this.state);

    return () => {
      this.stateListeners.delete(cb);
    };
  }

  /** Allow the engine/feed to push events through the same client (parity helper). */
  emit(channel: string, event: unknown): void {
    publish(channel, event);
  }
}

export const wsClient = new DemoWsClient();
