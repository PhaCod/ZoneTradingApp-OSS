import { ChevronRight, Send } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import { Button, Input, Popover, Switch } from '../../../../shared/ui/index.ts';
import { cn } from '../../../../shared/lib/cn.ts';
import type { PopoverProps } from '../../../../shared/ui/popover/types.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import {
  readTelegramSettings,
  saveTelegramSettings,
  sendTelegramMessage,
  subscribeTelegramSettings,
  validTelegramChatId,
  validTelegramToken,
} from '../../telegram.ts';
import './telegram-alert-settings.css';

export function TelegramAlertSettings({
  className,
  placement,
}: {
  className?: string;
  placement?: PopoverProps['placement'];
}) {
  const { t } = useI18n();
  const saved = useSyncExternalStore(subscribeTelegramSettings, readTelegramSettings);
  const [token, setToken] = useState(saved.token);
  const [chatId, setChatId] = useState(saved.chatId);
  const [status, setStatus] = useState('');
  const tokenError = token && !validTelegramToken(token) ? t('telegramTokenInvalid') : '';
  const chatError =
    chatId && !validTelegramChatId(chatId) ? t('telegramChatInvalid') : '';
  const valid = validTelegramToken(token) && validTelegramChatId(chatId);

  return (
    <Popover
      label={t('telegramAlerts')}
      triggerClassName={cn(className, 'telegram-alert-trigger')}
      placement={placement}
      className="telegram-alert-popover"
      contentClassName="telegram-alert-content"
      triggerContent={
        <>
          <Send
            size={14}
            strokeWidth={1.7}
            aria-hidden="true"
          />
          <span className="profile-setting-label">{t('telegramAlerts')}</span>
          <span className="telegram-alert-state">
            {saved.enabled ? t('telegramOn') : t('telegramOff')}
          </span>
          <ChevronRight
            size={12}
            strokeWidth={1.7}
            className="profile-menu-chevron"
            aria-hidden="true"
          />
        </>
      }
    >
      <div className="telegram-alert-panel">
        <Switch
          label={t('telegramSendAlerts')}
          checked={saved.enabled}
          isDisabled={!saved.enabled && !validTelegramToken(saved.token)}
          onChange={(enabled) => saveTelegramSettings({ ...saved, enabled })}
        />
        <Input
          label={t('telegramBotToken')}
          type="password"
          autoComplete="off"
          placeholder="123456789:AA…"
          value={token}
          error={tokenError}
          onChange={setToken}
        />
        <Input
          label={t('telegramChatId')}
          autoComplete="off"
          placeholder="123456789"
          value={chatId}
          error={chatError}
          description={t('telegramHint')}
          onChange={setChatId}
        />
        <div className="telegram-alert-actions">
          <Button
            variant="secondary"
            size="sm"
            isDisabled={!valid}
            onPress={() => {
              setStatus(t('telegramSending'));
              void sendTelegramMessage(t('telegramTestMessage'), {
                enabled: true,
                token,
                chatId,
              }).then((ok) =>
                setStatus(ok ? t('telegramTestOk') : t('telegramTestFailed')),
              );
            }}
          >
            {t('telegramTest')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            isDisabled={!valid && !!(token || chatId)}
            onPress={() => {
              saveTelegramSettings({
                enabled: valid && (saved.enabled || !saved.token),
                token,
                chatId,
              });
              setStatus(t('telegramSaved'));
            }}
          >
            {t('telegramSave')}
          </Button>
        </div>
        {status && (
          <p
            className="telegram-alert-status"
            role="status"
          >
            {status}
          </p>
        )}
        <p className="telegram-alert-note">{t('telegramStorageNote')}</p>
      </div>
    </Popover>
  );
}
