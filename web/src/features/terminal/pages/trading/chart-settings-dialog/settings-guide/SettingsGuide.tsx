import { useMemo } from 'react';

import { useI18n } from '../../../../../../shared/i18n/useI18n.ts';
import { GuideTour, type GuideStep } from '../../../../../../shared/ui/index.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import type { TabId } from '../settings.ts';
import { SETTINGS_GUIDE } from './settingsGuide.ts';

/** The section of `guide` that is on screen (inactive tabs keep theirs hidden). */
function visibleSection(dialog: HTMLElement, guide: string): HTMLElement | null {
  const sections = dialog.querySelectorAll<HTMLElement>(`[data-guide="${guide}"]`);

  return [...sections].find((section) => section.getClientRects().length > 0) ?? null;
}

/**
 * Zoni explains one Chart settings tab: an overview, then each of its sections
 * highlighted in turn. Kept inside the dialog (its outside is already dimmed).
 */
export function SettingsGuide({
  tab,
  label,
  dialog,
  onClose,
}: {
  tab: TabId;
  label: string;
  dialog: HTMLElement;
  onClose: () => void;
}) {
  const { locale } = useI18n();
  const text = useTerminalText();
  const steps = useMemo<GuideStep[]>(() => {
    const guide = SETTINGS_GUIDE[tab];
    const overview: GuideStep = {
      id: `${tab}:overview`,
      title: text(label),
      body: guide.body[locale],
      mood: guide.mood,
    };

    return [
      overview,
      ...guide.sections
        .filter((section) => visibleSection(dialog, section.guide))
        .map((section) => ({
          id: `${tab}:${section.guide}`,
          title: section.title[locale],
          body: section.body[locale],
          mood: section.mood,
          target: () => visibleSection(dialog, section.guide),
        })),
    ];
  }, [dialog, label, locale, tab, text]);

  return (
    <GuideTour
      steps={steps}
      scope={dialog}
      testId="settings-guide"
      onClose={onClose}
    />
  );
}
