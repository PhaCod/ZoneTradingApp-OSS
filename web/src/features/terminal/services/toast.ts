/** Legacy-shaped adapter; notification state and presentation belong to the app. */
import { notifications } from '../../../shared/lib/notifications.ts';
import { translateTerminalText } from '../i18n/useTerminalText.ts';

type Options = Parameters<typeof notifications.info>[2];

const localized =
  (send: (title: string, message: string, options?: Options) => void) =>
  (title: string, message: string, options?: Options) =>
    send(translateTerminalText(title), translateTerminalText(message), options);

/** Terminal toasts translate static English titles/messages for the active locale. */
export const toast = {
  ...notifications,
  success: localized((...args) => notifications.success(...args)),
  error: localized((...args) => notifications.error(...args)),
  info: localized((...args) => notifications.info(...args)),
  warning: localized((...args) => notifications.warning(...args)),
};
export type { NotificationPayload as ToastPayload } from '../../../shared/lib/notifications.ts';
