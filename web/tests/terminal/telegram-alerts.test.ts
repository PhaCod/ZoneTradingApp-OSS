import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  notifyTelegramAlert,
  readTelegramSettings,
  saveTelegramSettings,
  validTelegramChatId,
  validTelegramToken,
} from '../../src/features/telegram-alerts/telegram.ts';

const TOKEN = '123456789:AAbbccddeeffgghhiijjkkllmmnnoopp';

describe('telegram alerts', () => {
  afterEach(() => {
    saveTelegramSettings({ enabled: false, token: '', chatId: '' });
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('validates token and chat id', () => {
    expect(validTelegramToken(TOKEN)).toBe(true);
    expect(validTelegramToken('abc')).toBe(false);
    expect(validTelegramChatId('-1001234')).toBe(true);
    expect(validTelegramChatId('@my_channel')).toBe(true);
    expect(validTelegramChatId('hello world')).toBe(false);
  });

  it('sends only when enabled, once per crossing across panes', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    saveTelegramSettings({ enabled: false, token: TOKEN, chatId: '42' });
    notifyTelegramAlert('XAUUSD crossed');
    expect(fetchMock).not.toHaveBeenCalled();
    saveTelegramSettings({ ...readTelegramSettings(), enabled: true });
    notifyTelegramAlert('XAUUSD crossed');
    notifyTelegramAlert('XAUUSD crossed');
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect((init.body as URLSearchParams).get('chat_id')).toBe('42');
  });
});
