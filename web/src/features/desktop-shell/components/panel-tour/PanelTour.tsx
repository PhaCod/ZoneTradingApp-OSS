import { useMemo } from 'react';

import { GuideTour, type GuideStep } from '../../../../shared/ui/index.ts';
import { appPanel } from '../../host/panelStore.ts';
import { useHostText } from '../../host/hostText.ts';
import { TOUR_STEPS, markSeen } from './tourSteps.ts';

/**
 * The app panel's first-run guide over the whole window: each step opens its
 * tab, highlights the control it explains and can press it ("Do it now").
 * Replayed from the panel header's guide button.
 */
export function PanelTour({
  container,
  onClose,
}: {
  container: HTMLElement;
  onClose: () => void;
}) {
  const { ht } = useHostText();
  const steps = useMemo<GuideStep[]>(
    () =>
      TOUR_STEPS.map((step) => ({
        id: step.id,
        title: ht(`host.tour.${step.id}.title`),
        body: ht(`host.tour.${step.id}.body`),
        mood: step.mood,
        action: step.action,
        target: step.target
          ? () => container.querySelector<HTMLElement>(`[data-tour="${step.target}"]`)
          : undefined,
        onEnter: step.tab ? () => appPanel.setTab(step.tab!) : undefined,
      })),
    [container, ht],
  );

  return (
    <GuideTour
      steps={steps}
      scope="window"
      anchor={container}
      testId="panel-tour"
      labels={{
        step: (n, total) => ht('host.tour.step', { n, total }),
        next: ht('host.tour.next'),
        back: ht('host.tour.back'),
        skip: ht('host.tour.skip'),
        done: ht('host.tour.done'),
        doIt: ht('host.tour.do'),
      }}
      onClose={() => {
        markSeen();
        onClose();
      }}
    />
  );
}
