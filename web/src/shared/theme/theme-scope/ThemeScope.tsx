import type { ReactNode } from 'react';

import type { Theme } from '../theme.ts';
import { ThemeScopeContext } from './useScopedTheme.ts';

export function ThemeScope({ theme, children }: { theme: Theme; children: ReactNode }) {
  return (
    <ThemeScopeContext value={theme}>
      <div
        data-theme={theme}
        className="contents"
      >
        {children}
      </div>
    </ThemeScopeContext>
  );
}
