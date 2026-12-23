import { createContext, useContext } from 'react';
import type { IndicatorInstance } from '../../indicators/registry/types.ts';
import type { LayoutDocument } from '../../workspaces/types.ts';

export const TerminalIndicatorContext = createContext<{
  layout: LayoutDocument;
  onChange: (paneId: string, instances: IndicatorInstance[]) => void;
} | null>(null);

export function useTerminalIndicators(paneId: string) {
  const context = useContext(TerminalIndicatorContext);

  return context?.layout.panes.find((pane) => pane.id === paneId)?.indicators;
}
