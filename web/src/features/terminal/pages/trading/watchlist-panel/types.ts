export interface WatchlistSymbol {
  id?: string;
  /** Market data source; absent means MT5. */
  source?: string | null;
  tradable?: boolean;
  name: string;
  displayName?: string | null;
  assetClass?: string;
  category?: string;
  isActive?: boolean;
  tickSize?: number | string;
}

export const WATCHLIST_ROW_HEIGHT = 48;
export const WATCHLIST_OVERSCAN = 8;
/** Most symbols streamed live at once (the rows on screen plus overscan). */
export const WATCHLIST_LIVE_LIMIT = 60;
/** Scrolling settles this long before the live subscription follows it. */
export const WATCHLIST_SUBSCRIBE_DELAY_MS = 250;
