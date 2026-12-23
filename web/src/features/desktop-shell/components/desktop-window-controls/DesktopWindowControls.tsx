import { BookOpen, Copy, Minus, RotateCw, Settings, Square, X } from 'lucide-react';
import { useEffect } from 'react';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { Button, Tooltip } from '../../../../shared/ui/index.ts';
import { notifications } from '../../../../shared/lib/notifications.ts';
import {
  useDesktopApi,
  useDesktopWindowState,
  type DesktopDragRegion,
} from '../../bridge.ts';
import { useHostBridge } from '../../host/hostClient.ts';
import { appPanel } from '../../host/panelStore.ts';
import './desktop-window-controls.css';

const RESIZE_EDGES: readonly DesktopDragRegion[] = ['top-left', 'top', 'top-right'];

/**
 * The desktop app's title-bar controls at the end of the navbar, like VS Code:
 * Update, Settings and Guide, then minimise / maximise / close. The native title
 * bar is removed by the app, so a thin strip above the page keeps top resizing.
 * Rendered only inside the ZoneTrading desktop window.
 */
export function DesktopWindowControls() {
  const { t } = useI18n();
  const api = useDesktopApi();
  const host = useHostBridge();
  const { framed, maximized } = useDesktopWindowState(api);
  const desktop = !!api;
  // F5 / Ctrl+R reload the app page (for example after an account's permissions
  // changed), as in a browser.
  useEffect(() => {
    if (!desktop) {
      return;
    }
    const reload = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (key === 'f5' || ((event.ctrlKey || event.metaKey) && key === 'r')) {
        event.preventDefault();
        window.location.reload();
      }
    };
    window.addEventListener('keydown', reload);

    return () => window.removeEventListener('keydown', reload);
  }, [desktop]);
  if (!api) {
    return null;
  }
  const run = (action: () => Promise<boolean>, failure: string) => {
    void action().then(
      (done) => {
        if (!done) {
          notifications.error(t('desktopToolbar'), failure);
        }
      },
      () => notifications.error(t('desktopToolbar'), failure),
    );
  };
  const tools = [
    {
      key: 'reload',
      label: t('desktopReload'),
      icon: (
        <RotateCw
          size={17}
          strokeWidth={1.7}
        />
      ),
      press: () => window.location.reload(),
    },
    {
      key: 'settings',
      label: t('desktopSettings'),
      icon: (
        <Settings
          size={18}
          strokeWidth={1.7}
        />
      ),
      // The app panel lives in this window; older launchers show their own.
      press: host
        ? appPanel.toggle
        : () => run(api.settings, t('desktopLauncherUnavailable')),
    },
    {
      key: 'guide',
      label: t('desktopGuide'),
      icon: (
        <BookOpen
          size={18}
          strokeWidth={1.7}
        />
      ),
      press: () => run(api.guide, t('desktopGuideMissing')),
    },
  ];
  const windowButtons = [
    { key: 'minimize', label: t('desktopMinimize'), icon: <Minus size={16} /> },
    {
      key: 'maximize',
      label: maximized ? t('desktopRestore') : t('desktopMaximize'),
      icon: maximized ? <Copy size={13} /> : <Square size={13} />,
    },
    { key: 'close', label: t('desktopClose'), icon: <X size={17} /> },
  ] as const;

  return (
    <div
      className="desktop-window-controls"
      role="toolbar"
      aria-label={t('desktopToolbar')}
    >
      <Button
        variant="primary"
        size="sm"
        className="desktop-window-update"
        onPress={
          host
            ? appPanel.requestUpdate
            : () => run(api.update, t('desktopLauncherUnavailable'))
        }
      >
        {t('desktopUpdateShort')}
      </Button>
      {tools.map((tool) => (
        <Tooltip
          key={tool.key}
          content={tool.label}
          placement="bottom"
        >
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            className="desktop-window-tool"
            aria-label={tool.label}
            onPress={tool.press}
          >
            {tool.icon}
          </Button>
        </Tooltip>
      ))}
      {framed && (
        <div className="desktop-window-buttons">
          {windowButtons.map((button) => (
            <Button
              key={button.key}
              variant="ghost"
              isIconOnly
              className="desktop-window-button"
              data-kind={button.key}
              aria-label={button.label}
              onPress={() => void api.window_command(button.key)}
            >
              {button.icon}
            </Button>
          ))}
        </div>
      )}
      {framed && !maximized && (
        <div
          className="desktop-window-resize"
          aria-hidden="true"
          data-no-window-drag
        >
          {RESIZE_EDGES.map((edge) => (
            <div
              key={edge}
              data-edge={edge}
              onMouseDown={(event) => {
                if (event.button === 0) {
                  event.preventDefault();
                  void api.window_begin(edge);
                }
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
