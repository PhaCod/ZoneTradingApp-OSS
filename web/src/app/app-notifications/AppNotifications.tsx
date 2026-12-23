import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useSession } from '../../features/auth/session.ts';
import { Alert } from '../../shared/ui/index.ts';
import { useI18n } from '../../shared/i18n/useI18n.ts';
import { notifications, type AppNotification } from '../../shared/lib/notifications.ts';
import './app-notifications.css';

function Notification({ notice }: { notice: AppNotification }) {
  const { t } = useI18n();
  useEffect(() => {
    if (!notice.durationMs) {
      return;
    }
    const timer = window.setTimeout(
      () => notifications.dismiss(notice.id),
      notice.durationMs,
    );

    return () => window.clearTimeout(timer);
  }, [notice]);

  return (
    <div className="app-notice terminal-notice">
      <Alert
        title={notice.title}
        status={
          notice.type === 'error'
            ? 'danger'
            : notice.type === 'info'
              ? 'accent'
              : notice.type
        }
        action={notice.action}
        dismissLabel={t('dismissNotification')}
        onDismiss={() => notifications.dismiss(notice.id)}
      >
        {notice.message}
      </Alert>
    </div>
  );
}

export function AppNotifications() {
  const owner = useSession()?.user.id ?? 'guest';
  const previousOwner = useRef(owner);
  useLayoutEffect(() => {
    if (previousOwner.current !== owner) {
      previousOwner.current = owner;
      notifications.clear();
    }
  }, [owner]);
  const notices = useSyncExternalStore(
    notifications.subscribeChanges,
    notifications.getSnapshot,
  );

  return (
    <div className="app-notifications">
      {notices.map((notice) => (
        <Notification
          key={notice.id}
          notice={notice}
        />
      ))}
    </div>
  );
}
