import { useEffect, useRef } from 'react';

import { hostCall } from '../../host/hostClient.ts';
import type { HostSnapshot } from '../../host/types.ts';
import { usePasswordSheet } from '../password-sheet/usePasswordSheet.tsx';

/**
 * MT5 instances that start with the app but ask for their password each time:
 * one prompt per instance, inside the panel (the password is never stored).
 */
export function PendingPasswords({
  pending,
}: {
  pending: HostSnapshot['pendingPasswords'];
}) {
  const [sheet, ask] = usePasswordSheet();
  const handled = useRef(new Set<string>());

  useEffect(() => {
    const first = pending.find((item) => !handled.current.has(item.id));
    if (!first) {
      return;
    }
    handled.current.add(first.id);
    void ask({ name: first.name, login: first.login }).then((password) =>
      hostCall(password ? 'mt5_start' : 'mt5_skip_password', {
        id: first.id,
        password,
      }).catch(() => hostCall('mt5_skip_password', { id: first.id })),
    );
  }, [pending, ask]);

  return sheet;
}
