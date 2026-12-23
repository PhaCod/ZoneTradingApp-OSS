export interface RouteMapRow {
  id: string;
  code: string;
  description?: string;
  target: string | null;
  selected: string;
  options: readonly { value: string; label: string }[];
  /** No suggested candidates: the exact trading symbol is typed instead. */
  manual: boolean;
  editing: boolean;
  busy: boolean;
  removable: boolean;
  error: boolean;
}

export interface RouteMapProps {
  sourceId: string;
  sourceName: string;
  sourceLogo?: string;
  accountName: string;
  accountLogo?: string;
  rows: readonly RouteMapRow[];
  ready: boolean;
  resetKey?: string;
  onOpen: (id: string, target?: string) => void;
  onSelect: (id: string, target: string) => void;
  onConnect: (id: string) => void;
  onDisconnect: (id: string) => void;
  onCancel: () => void;
}
