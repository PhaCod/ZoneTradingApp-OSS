import { createContext, useContext } from 'react';

import { useTheme } from '../useTheme.ts';
import type { Theme } from '../theme.ts';

export const ThemeScopeContext = createContext<Theme | undefined>(undefined);

export function useScopedTheme() {
  const scope = useContext(ThemeScopeContext);
  const { theme } = useTheme();

  return scope ?? theme;
}
