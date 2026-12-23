import type { Appearance } from './appearance.ts';
import type { ThemePreference } from './theme.ts';

export interface AccountAppearance extends Appearance {
  preference: ThemePreference;
}

export function parseAccountAppearance(value: unknown): AccountAppearance | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const input = value as Partial<AccountAppearance>;
  if (
    !['system', 'light', 'dark'].includes(String(input.preference)) ||
    typeof input.accent !== 'string' ||
    !/^#[\da-f]{6}$/i.test(input.accent)
  ) {
    return null;
  }

  return {
    preference: input.preference!,
    accent: input.accent,
    preset: typeof input.preset === 'string' ? input.preset.slice(0, 40) : 'default',
    vibrant: input.vibrant === true,
  };
}
