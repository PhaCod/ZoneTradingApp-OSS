import { useEffect } from 'react';

import { restoreSession } from '../../features/auth/api.ts';
import { hostSignInEnabled } from '../../features/desktop-shell/host/hostSignIn.ts';
import { useNavigation } from '../../shared/navigation/navigation.ts';
import { RouteStage } from '../route-stage/RouteStage.tsx';

export function App() {
  const { path } = useNavigation();

  useEffect(() => {
    if (hostSignInEnabled()) {
      void restoreSession();
    }
  }, []);

  return <RouteStage path={path} />;
}
