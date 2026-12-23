import {
  Bot,
  ChevronRight,
  Languages,
  LogOut,
  Moon,
  Palette,
  Settings2,
  Wallet,
} from 'lucide-react';
import { useSyncExternalStore } from 'react';

import {
  Avatar,
  Button,
  Popover,
  Separator,
  Tooltip,
} from '../../../../shared/ui/index.ts';

import { ThemeControl } from '../../../../shared/ui/theme-control/ThemeControl.tsx';
import { LanguageControl } from '../../../../shared/ui/language-control/LanguageControl.tsx';
import { AppearanceControl } from '../../../../shared/ui/appearance-control/AppearanceControl.tsx';

import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { navigate } from '../../../../shared/navigation/navigation.ts';
import { useSession } from '../../session.ts';
import { signOut } from '../../api.ts';

import { TradingModeControl } from '../../../trading-access/components/trading-mode-control/TradingModeControl.tsx';
import { ProfileSyncStatus } from '../../../chart-style/components/profile-sync-status/ProfileSyncStatus.tsx';
import { PreferencesSyncStatus } from '../../../account-preferences/components/preferences-sync-status/PreferencesSyncStatus.tsx';

import { TelegramAlertSettings } from '../../../telegram-alerts/components/telegram-alert-settings/TelegramAlertSettings.tsx';

import './profile-menu.css';

const NARROW_QUERY = '(max-width: 767px)';

function subscribeNarrow(onChange: () => void) {
  const media = window.matchMedia(NARROW_QUERY);
  media.addEventListener('change', onChange);

  return () => media.removeEventListener('change', onChange);
}

/** Phones have no room beside the menu, so the appearance panel opens below it. */
function useNarrowViewport() {
  return useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia(NARROW_QUERY).matches,
    () => false,
  );
}

export function ProfileMenu() {
  const session = useSession();
  const { t } = useI18n();
  const narrow = useNarrowViewport();

  return (
    <Popover
      label={session?.user.email ?? t('settings')}
      headingHidden
      triggerIcon={
        session ? (
          <Avatar
            name={session.user.email}
            className="profile-account-avatar"
          />
        ) : (
          <Settings2
            size={15}
            strokeWidth={1.7}
          />
        )
      }
      triggerClassName={`navbar-icon-trigger${session ? ' profile-account-trigger' : ''}`}
      placement="bottom end"
      tooltipPlacement="bottom"
      className="profile-menu"
      contentClassName="profile-menu-content"
    >
      {/* Account information */}
      {session && (
        <>
          <div className="profile-menu-account">
            <Avatar
              name={session.user.email}
              className="profile-menu-account-avatar"
            />

            <div className="profile-menu-account-info">
              <Tooltip
                content={session.user.email}
                inline
              >
                <strong className="profile-menu-account-email">
                  {session.user.email}
                </strong>
              </Tooltip>

              <span className="profile-menu-account-description">{t('settings')}</span>
            </div>
          </div>

          <div className="profile-menu-divider">
            <Separator />
          </div>
        </>
      )}

      {/* Trading mode and synchronization */}
      <div className="profile-menu-group profile-menu-trading">
        <div className="profile-menu-trading-control">
          <TradingModeControl />
        </div>

        <ProfileSyncStatus />

        <PreferencesSyncStatus />
      </div>

      <div className="profile-menu-divider">
        <Separator />
      </div>

      {/* Application settings */}
      <div className="profile-menu-group">
        {/* Theme */}
        <div className="profile-setting-row">
          <Moon
            size={14}
            strokeWidth={1.7}
            aria-hidden="true"
          />

          <span className="profile-setting-label">{t('mode')}</span>

          <ThemeControl className="profile-setting-control" />
        </div>

        {/* Language */}
        <div className="profile-setting-row">
          <Languages
            size={14}
            strokeWidth={1.7}
            aria-hidden="true"
          />

          <span className="profile-setting-label">{t('language')}</span>

          <LanguageControl className="profile-setting-control" />
        </div>

        {/* Appearance */}
        <AppearanceControl
          className="profile-setting-action"
          placement={narrow ? 'bottom end' : 'left top'}
          triggerContent={
            <>
              <Palette
                size={14}
                strokeWidth={1.7}
                aria-hidden="true"
              />

              <span className="profile-setting-label">{t('appearance')}</span>

              <ChevronRight
                size={12}
                strokeWidth={1.7}
                className="profile-menu-chevron"
                aria-hidden="true"
              />
            </>
          }
        />

        {/* Telegram price alerts */}
        <TelegramAlertSettings
          className="profile-setting-action"
          placement={narrow ? 'bottom end' : 'left top'}
        />

        {/* Portfolio & Connections */}
        <Button
          variant="ghost"
          className="profile-setting-action"
          onPress={() => {
            navigate('/portfolio');
          }}
        >
          <Wallet
            size={14}
            strokeWidth={1.7}
            aria-hidden="true"
          />

          <span className="profile-setting-label">Portfolio &amp; Connections</span>

          <ChevronRight
            size={12}
            strokeWidth={1.7}
            className="profile-menu-chevron"
            aria-hidden="true"
          />
        </Button>

        {/* AI Agent Console */}
        <Button
          variant="ghost"
          className="profile-setting-action"
          onPress={() => {
            navigate('/agent-console');
          }}
        >
          <Bot
            size={14}
            strokeWidth={1.7}
            aria-hidden="true"
          />

          <span className="profile-setting-label">AI Agent Console</span>

          <ChevronRight
            size={12}
            strokeWidth={1.7}
            className="profile-menu-chevron"
            aria-hidden="true"
          />
        </Button>
      </div>

      {/* Account actions */}
      {session && (
        <>
          <div className="profile-menu-divider">
            <Separator />
          </div>

          <div className="profile-menu-group">
            <Button
              variant="ghost"
              className="
                profile-setting-action
                profile-sign-out
              "
              onPress={() => {
                void signOut();
              }}
            >
              <LogOut
                size={14}
                strokeWidth={1.7}
                aria-hidden="true"
              />

              <span className="profile-setting-label">{t('signOut')}</span>
            </Button>
          </div>
        </>
      )}
    </Popover>
  );
}
