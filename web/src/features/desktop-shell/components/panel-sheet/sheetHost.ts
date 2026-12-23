import { createContext } from 'react';

/** The panel's overlay layer: sheets render here so scrolling never hides them. */
export const PanelSheetHost = createContext<HTMLElement | null>(null);
