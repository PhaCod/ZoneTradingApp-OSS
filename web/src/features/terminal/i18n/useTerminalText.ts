import { useCallback } from 'react';
import { currentLocale, useI18n } from '../../../shared/i18n/useI18n.ts';
import { vi } from '../../../shared/i18n/locales/vi.ts';
import { en } from '../../../shared/i18n/locales/en.ts';
import type { MessageKey } from '../../../shared/i18n/types.ts';
import { drawingToolsVi } from './drawing-tools/index.ts';
import { terminalSettingsVi } from './settings.vi.ts';
import { terminalCatalogVi, terminalVi } from './vi.ts';

const sharedLabels = new Map(
  Object.entries(en).map(([key, label]) => [label.toLowerCase(), key as MessageKey]),
);

/** Translate static labels from the port without translating user content or symbols. */
export function useTerminalText() {
  const { locale, t } = useI18n();

  return useCallback(
    (label: string): string => {
      if (locale !== 'vi') {
        return label;
      }

      const translated = terminalVi[label];
      const sharedKey = sharedLabels.get(label.toLowerCase());

      return (
        translated ??
        terminalCatalogVi[label] ??
        terminalSettingsVi[label] ??
        drawingToolsVi[label] ??
        (sharedKey ? t(sharedKey) : label)
      );
    },
    [locale, t],
  );
}

/** Translate a static terminal label outside React (toasts and other imperative output). */
export function translateTerminalText(label: string): string {
  if (currentLocale() !== 'vi') {
    return label;
  }
  const sharedKey = sharedLabels.get(label.toLowerCase());

  return (
    terminalVi[label] ??
    terminalCatalogVi[label] ??
    terminalSettingsVi[label] ??
    drawingToolsVi[label] ??
    (sharedKey ? vi[sharedKey] : label)
  );
}
