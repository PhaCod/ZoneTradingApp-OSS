import { readStorage, writeStorage } from '../../../../shared/lib/storage.ts';
import type { PanelTab } from '../../host/panelStore.ts';
import type { GuideMascotMood } from '../../../../shared/ui/index.ts';

export type TourStep = {
  id: string;
  /** Tab shown for this step. */
  tab?: PanelTab;
  /** `data-tour` value of the highlighted element. */
  target?: string;
  /** Offers "Do it now": closes the tour and presses the target. */
  action?: boolean;
  /** How Zoni, the guide's mascot, looks on this step. */
  mood: GuideMascotMood;
};

/** First-run guide: from installing MT5 to the first connected account. */
export const TOUR_STEPS: readonly TourStep[] = [
  { id: 'welcome', mood: 'wave' },
  {
    id: 'install',
    tab: 'mt5',
    target: 'mt5.button.install',
    action: true,
    mood: 'point',
  },
  { id: 'add', tab: 'mt5', target: 'mt5.button.add', action: true, mood: 'focused' },
  { id: 'test', tab: 'mt5', target: 'mt5.button.test', mood: 'thinking' },
  { id: 'start', tab: 'mt5', target: 'mt5.button.start', mood: 'excited' },
  { id: 'mapping', tab: 'mt5', target: 'mt5.mapping.button', mood: 'wink' },
  { id: 'python', tab: 'mt5', target: 'mt5.python.button.on', mood: 'thinking' },
  { id: 'account', tab: 'users', target: 'host.account', mood: 'proud' },
  { id: 'share', tab: 'share', target: 'share.enable', mood: 'curious' },
  { id: 'chart', target: 'tour.replay', mood: 'celebrate' },
];

const SEEN_KEY = 'zonetrading.panelTour.seen';

export const tourSeen = () => readStorage(SEEN_KEY) === '1';

export const markSeen = () => writeStorage(SEEN_KEY, '1');
