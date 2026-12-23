import type { en } from './locales/en.ts';

export type Locale = 'en' | 'vi';

export type MessageKey = keyof typeof en;

export type Messages = Record<MessageKey, string>;
