import { terminalStorage } from '../../integration/storage.ts';

function parseUserId(raw: string | null): string {
  if (!raw) {
    return 'local';
  }
  try {
    const user: unknown = JSON.parse(raw);
    if (user && typeof user === 'object' && 'id' in user && typeof user.id === 'string') {
      return user.id;
    }
  } catch {
    return 'local';
  }

  return 'local';
}

export function currentTemplateSettingsOwner(): string {
  return parseUserId(terminalStorage.getItem('user'));
}

export function normalizeTemplateSettingsKey(key: string, owner: string): string | null {
  const ict = /^opencharts:ict:[^:]+:(.+)$/.exec(key);
  if (ict) {
    return `opencharts:ict:${owner}:${ict[1]}`;
  }

  const indicator = /^opencharts:indicator:([^:]+):[^:]+:(.+)$/.exec(key);
  if (indicator) {
    return `opencharts:indicator:${indicator[1]}:${owner}:${indicator[2]}`;
  }

  return null;
}

export function isCurrentTemplateSettingsKey(key: string, owner: string): boolean {
  return (
    normalizeTemplateSettingsKey(key, owner) === key ||
    normalizeTemplateSettingsKey(key, 'local') === key
  );
}
