import { type ChartPreferences } from '../../../hooks/useChartPreferences.ts';

export interface ChartSettingsDialogProps {
  open: boolean;
  onClose: () => void;
  prefs: ChartPreferences;
  isDark: boolean;
  activePlugins: string[];
  onTogglePlugin?: (id: string) => void;
  onOpenNewsConfig: () => void;
  hasAccount: boolean;
  /** Live MT5 terminal (`default` or instance ID) whose account levels apply. */
  challengeInstanceId?: string | null;
  /** Current balance, used to suggest an initial balance for new rules. */
  challengeBalance?: number;
  exchangeTimeZone?: string;
  symbol?: string;
  symbolPrice?: number;
  priceDigits?: number;
  onUpdatePreferences?: (patch: Partial<ChartPreferences>) => unknown;
}
