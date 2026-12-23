export const RIGHT_PANEL_TABS = [
  'order',
  'dom',
  'watchlist',
  'news',
  'ai-trader',
  'tv-analysis',
] as const;
export type RightPanelTab = (typeof RIGHT_PANEL_TABS)[number];

export const isRightPanelTab = (value: unknown): value is RightPanelTab =>
  RIGHT_PANEL_TABS.includes(value as RightPanelTab);
