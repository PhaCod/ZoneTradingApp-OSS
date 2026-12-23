import { useGlobalDesignSync } from '../../features/application-design/useGlobalDesignSync.ts';
import { useAccountDrawingSync } from '../../features/account-drawings/useAccountDrawingSync.ts';
import { lazy, Suspense, useLayoutEffect } from 'react';
import { I18nProvider, RouterProvider } from 'react-aria-components';

import { App } from '../app/App.tsx';
import { AppNotifications } from '../app-notifications/AppNotifications.tsx';
import { useTheme } from '../../shared/theme/useTheme.ts';
import { accentForeground, useAppearance } from '../../shared/theme/appearance.ts';
import { useI18n } from '../../shared/i18n/useI18n.ts';
import { navigate } from '../../shared/navigation/navigation.ts';
import { useChartStyleSync } from '../../features/chart-style/store.ts';
import { useAccountAppearanceSync } from '../../features/chart-style/useAccountAppearanceSync.ts';
import { useAccountPreferencesSync } from '../../features/account-preferences/useAccountPreferencesSync.ts';
import { useHostBridge } from '../../features/desktop-shell/host/hostClient.ts';

// Only the host's own app window loads the panel (never Share links/browsers).
const DesktopHost = lazy(() =>
  import('../../features/desktop-shell/components/desktop-host/DesktopHost.tsx').then(
    (module) => ({ default: module.DesktopHost }),
  ),
);

export function ThemedApp() {
  useChartStyleSync();
  useAccountAppearanceSync();
  useGlobalDesignSync();
  useAccountDrawingSync();
  useAccountPreferencesSync();
  const hostBridge = useHostBridge();
  const { theme } = useTheme();
  const { accent, radius, fontSize, vibrant } = useAppearance();
  const { locale } = useI18n();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.lang = locale;
    root.style.setProperty('--accent', accent);
    root.style.setProperty('--accent-foreground', accentForeground(accent));
    root.style.setProperty('--focus', accent);
    root.style.setProperty('--radius', `${radius}px`);
    root.style.setProperty('--field-radius', `${radius}px`);
    root.style.fontSize = `${fontSize}px`;
    if (vibrant) {
      root.style.setProperty(
        '--background',
        `color-mix(in oklab, ${accent} 6%, ${theme === 'dark' ? '#111114' : '#f5f5f6'})`,
      );
    } else {
      root.style.removeProperty('--background');
    }
  }, [accent, radius, fontSize, vibrant, theme, locale]);

  return (
    <I18nProvider locale={locale}>
      <RouterProvider navigate={navigate}>
        <App />
        <AppNotifications />
        {hostBridge && (
          <Suspense fallback={null}>
            <DesktopHost />
          </Suspense>
        )}
      </RouterProvider>
    </I18nProvider>
  );
}
