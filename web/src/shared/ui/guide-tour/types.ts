import type { GuideMascotMood } from '../guide-mascot/GuideMascot.tsx';

export type GuideRect = { left: number; top: number; width: number; height: number };

export type GuideStep = {
  id: string;
  title: string;
  body: string;
  /** How Zoni looks on this step. */
  mood: GuideMascotMood;
  /** The control this step highlights (none: the card is centred). */
  target?: () => HTMLElement | null;
  /** Runs when the step opens, for example to select its tab. */
  onEnter?: () => void;
  /** Offers "Do it now": closes the guide and presses the target. */
  action?: boolean;
};

export type GuideLabels = {
  step: (n: number, total: number) => string;
  next: string;
  back: string;
  skip: string;
  done: string;
  doIt: string;
};

export type GuideTourProps = {
  steps: readonly GuideStep[];
  /** Button texts; default: the chart UI's language (shared i18n). */
  labels?: GuideLabels;
  onClose: () => void;
  /** 'window' dims the whole window; an element keeps the guide inside it. */
  scope: HTMLElement | 'window';
  /** Centre of the card for steps without a target (default: the scope). */
  anchor?: HTMLElement | null;
  testId?: string;
};
