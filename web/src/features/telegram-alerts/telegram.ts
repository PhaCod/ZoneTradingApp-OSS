/**
 * Telegram delivery for chart price alerts.
 *
 * The bot token and chat ID stay on this device (localStorage, per signed-in
 * owner) and are never sent to Core, workspaces, logs or AI prompts. Messages go
 * from the browser straight to the fixed Telegram Bot API host as a simple
 * form POST (no preflight).
 */

import { sessionStore } from '../auth/session.ts';

export interface TelegramAlertSettings {
  enabled: boolean;
  token: string;
  chatId: string;
}

const EMPTY: TelegramAlertSettings = { enabled: false, token: '', chatId: '' };
const TOKEN = /^\d{5,15}:[A-Za-z0-9_-]{20,80}$/;
const CHAT_ID = /^(-?\d{1,20}|@[A-Za-z0-9_]{4,64})$/;
const listeners = new Set<() => void>();
let cached: { key: string; value: TelegramAlertSettings } | null = null;

const storageKey = () =>
  `zonetrading.telegram-alerts.${sessionStore.getSnapshot()?.user.id ?? 'guest'}`;

export function validTelegramToken(token: string): boolean {
  return TOKEN.test(token.trim());
}

export function validTelegramChatId(chatId: string): boolean {
  return CHAT_ID.test(chatId.trim());
}

export function readTelegramSettings(): TelegramAlertSettings {
  const key = storageKey();
  if (cached?.key === key) {
    return cached.value;
  }
  let value = EMPTY;
  try {
    const raw = JSON.parse(window.localStorage.getItem(key) ?? 'null') as unknown;
    if (raw && typeof raw === 'object') {
      const item = raw as Partial<TelegramAlertSettings>;
      value = {
        enabled: item.enabled === true,
        token: typeof item.token === 'string' ? item.token : '',
        chatId: typeof item.chatId === 'string' ? item.chatId : '',
      };
    }
  } catch {
    /* unreadable storage: Telegram stays off */
  }
  cached = { key, value };

  return value;
}

export function saveTelegramSettings(value: TelegramAlertSettings) {
  const clean = {
    enabled: value.enabled,
    token: value.token.trim(),
    chatId: value.chatId.trim(),
  };
  try {
    if (clean.token || clean.chatId) {
      window.localStorage.setItem(storageKey(), JSON.stringify(clean));
    } else {
      window.localStorage.removeItem(storageKey());
    }
  } catch {
    /* unavailable storage: lasts for this page only */
  }
  cached = { key: storageKey(), value: clean };
  listeners.forEach((listener) => listener());
}

export function subscribeTelegramSettings(listener: () => void) {
  listeners.add(listener);
  // Another owner signs in: their own settings (or none) apply.
  const unsubscribe = sessionStore.subscribe(listener);

  return () => {
    listeners.delete(listener);
    unsubscribe();
  };
}

/** Sends one message; resolves false (never throws) when Telegram refuses it. */
export async function sendTelegramMessage(
  text: string,
  settings: TelegramAlertSettings = readTelegramSettings(),
): Promise<boolean> {
  if (!validTelegramToken(settings.token) || !validTelegramChatId(settings.chatId)) {
    return false;
  }
  try {
    const response = await fetch(
      `https://api.telegram.org/bot${settings.token.trim()}/sendMessage`,
      {
        method: 'POST',
        body: new URLSearchParams({
          chat_id: settings.chatId.trim(),
          text: text.slice(0, 4000),
          disable_web_page_preview: 'true',
        }),
      },
    );

    return response.ok;
  } catch {
    return false;
  }
}

const CLAIM_KEY = 'zonetrading.telegram-alerts.last';
const CLAIM_MS = 10_000;

/** Several panes/windows see the same crossing: only the first one sends it. */
function claimedRecently(text: string): boolean {
  const now = Date.now();
  try {
    const last = JSON.parse(window.localStorage.getItem(CLAIM_KEY) ?? 'null') as {
      text?: string;
      at?: number;
    } | null;
    if (last?.text === text && now - (last.at ?? 0) < CLAIM_MS) {
      return true;
    }
    window.localStorage.setItem(CLAIM_KEY, JSON.stringify({ text, at: now }));
  } catch {
    /* no shared storage: send from this page */
  }

  return false;
}

/** Price alert hook: only when the user turned Telegram delivery on. */
export function notifyTelegramAlert(text: string) {
  const settings = readTelegramSettings();
  if (!settings.enabled || claimedRecently(text)) {
    return;
  }
  void sendTelegramMessage(text, settings);
}
