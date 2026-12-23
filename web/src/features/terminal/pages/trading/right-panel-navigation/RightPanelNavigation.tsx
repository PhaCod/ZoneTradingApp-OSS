import {
  ArrowUpDown,
  BookOpen,
  Bot,
  ChartNoAxesCombined,
  ListFilter,
  Newspaper,
} from 'lucide-react';
import { Button, Tooltip } from '../../../../../shared/ui/index.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import type { RightPanelTab } from './rightPanelTabs.ts';
import './right-panel-navigation.css';

export function RightPanelNavigation({
  activePanel,
  showAiTrader,
  onSelect,
}: {
  activePanel: RightPanelTab;
  showAiTrader: boolean;
  onSelect: (panel: RightPanelTab) => void;
}) {
  const text = useTerminalText();
  const tabs: Array<{
    key: RightPanelTab;
    label: string;
    icon: typeof ListFilter;
  }> = [
    {
      key: 'order',
      label: 'Orders',
      icon: ArrowUpDown,
    },
    {
      key: 'watchlist',
      label: 'Watchlist',
      icon: ListFilter,
    },
    {
      key: 'news',
      label: 'News',
      icon: Newspaper,
    },
    {
      key: 'dom',
      label: 'DOM',
      icon: BookOpen,
    },
    {
      key: 'tv-analysis',
      label: 'Analysis',
      icon: ChartNoAxesCombined,
    },
    ...(showAiTrader
      ? [
          {
            key: 'ai-trader' as RightPanelTab,
            label: 'AI Trader',
            icon: Bot,
          },
        ]
      : []),
  ];

  return (
    <nav
      className="right-panel-navigation"
      aria-label={text('Right panel navigation')}
    >
      <div className="right-panel-navigation__tabs">
        {tabs.map(({ key, label: source, icon: Icon }) => {
          const active = activePanel === key;
          const label = text(source);

          return (
            <div
              key={key}
              className="right-panel-navigation__item"
              data-active={active}
            >
              <Tooltip
                content={label}
                placement="bottom"
                offset={6}
                delay={180}
                closeDelay={0}
                isDisabled={active}
              >
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={label}
                  aria-pressed={active}
                  data-active={active}
                  className="right-panel-navigation__tab"
                  onPress={() => onSelect(key)}
                >
                  <Icon
                    className="right-panel-navigation__icon"
                    size={14}
                    strokeWidth={1.7}
                    aria-hidden="true"
                  />

                  {active && (
                    <span className="right-panel-navigation__label">{label}</span>
                  )}
                </Button>
              </Tooltip>
            </div>
          );
        })}
      </div>
    </nav>
  );
}
