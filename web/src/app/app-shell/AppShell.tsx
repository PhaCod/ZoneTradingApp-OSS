import { useState, type ReactNode } from 'react';

import { useI18n } from '../../shared/i18n/useI18n.ts';
import { Brand } from '../../shared/ui/brand/Brand.tsx';
import {
  Button,
  Link,
  TopWorkspaceNav,
  type TopWorkspaceTab,
} from '../../shared/ui/index.ts';
import { LoginDialog } from '../../features/auth/components/login-dialog/LoginDialog.tsx';
import { ProfileMenu } from '../../features/auth/components/profile-menu/ProfileMenu.tsx';
import { useSession } from '../../features/auth/session.ts';
import { useDesktopTitleBar } from '../../features/desktop-shell/bridge.ts';
import { DesktopWindowControls } from '../../features/desktop-shell/components/desktop-window-controls/DesktopWindowControls.tsx';
import './app-shell.css';

export interface AppShellProps {
  activeTab: TopWorkspaceTab;
  isChartRoute: boolean;
  onPrefetchRoutes?: () => void;
  children: ReactNode;
}

export function AppShell({
  activeTab,
  isChartRoute,
  onPrefetchRoutes,
  children,
}: AppShellProps) {
  const session = useSession();
  const { t } = useI18n();
  const [loginOpen, setLoginOpen] = useState(false);
  const titleBar = useDesktopTitleBar();

  return (
    <div
      className="app-shell flex h-screen flex-col overflow-hidden"
      data-testid="app-shell"
    >
      <header
        className="app-shell-header"
        data-testid="app-shell-header"
        {...titleBar}
      >
        <div className="app-shell-left">
          <Link
            className="app-shell-brand"
            href="/chart"
            aria-label="ZoneTrading"
          >
            <Brand showName={false} />
          </Link>
          <div
            className="app-shell-nav"
            onPointerEnter={onPrefetchRoutes}
            onFocus={onPrefetchRoutes}
          >
            <TopWorkspaceNav active={activeTab} />
          </div>
        </div>

        <div className="app-shell-actions">
          <ProfileMenu />
          {!session && (
            <Button
              variant="secondary"
              className="h-7 shrink-0 rounded-lg px-3 text-[11px]"
              onPress={() => setLoginOpen(true)}
            >
              {t('signIn')}
            </Button>
          )}
          <DesktopWindowControls />
        </div>
        {loginOpen && !session && (
          <LoginDialog onClose={() => setLoginOpen(false)} />
        )}
      </header>

      <div
        className={
          isChartRoute
            ? 'app-shell-outlet min-h-0 flex-1 overflow-hidden'
            : 'app-shell-outlet min-h-0 flex-1 overflow-y-auto'
        }
        data-testid="app-shell-outlet"
        data-scroll-mode={isChartRoute ? 'locked' : 'scroll'}
      >
        {children}
      </div>
    </div>
  );
}
