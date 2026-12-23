import { X } from 'lucide-react';
import { TechnicalAnalysisPanel } from '../../../components/technical-analysis-panel/TechnicalAnalysisPanel.tsx';
import { AiTraderPanel } from '../../ai-trader-page/AiTraderPage.tsx';
import { DOMPanel } from '../../trading/dom-panel/DOMPanel.tsx';
import { ForexFactoryNewsPanel } from '../../trading/forex-factory-news-panel/ForexFactoryNewsPanel.tsx';
import { LiveOrderTicket } from '../../trading/live-order-ticket/LiveOrderTicket.tsx';
import { ReplayOrderTicket } from '../../trading/replay-order-ticket/ReplayOrderTicket.tsx';
import { WatchlistPanel } from '../../trading/watchlist-panel/WatchlistPanel.tsx';
import { Button } from '../../../../../shared/ui/index.ts';
import { RightPanelNavigation } from '../../trading/right-panel-navigation/RightPanelNavigation.tsx';
import type { Props } from './types.ts';

export function TradingRightPanel({
  isNarrowScreen,
  mobileRightPanel,
  text,
  showRightPanel,
  setMobileRightPanel,
  rightPanelVisible,
  rightPanel,
  aiTraderEnabled,
  setRightPanel,
  isReplaying,
  replayOrderSymbol,
  replayOrderSymbolInfo,
  chartLayout,
  focusedReplayChart,
  selectedSymbol,
  tick,
  symbols,
  setSelectedSymbol,
  activeAccountId,
  isFeedConnected,
  timeframe,
  candles,
  pipDigits,
  candlesPending,
  candlesArePlaceholder,
  candleError,
}: Props) {
  return (
    <div
      role={isNarrowScreen && mobileRightPanel ? 'dialog' : undefined}
      aria-label={isNarrowScreen && mobileRightPanel ? text('Panels') : undefined}
      className={
        isNarrowScreen
          ? mobileRightPanel
            ? 'right-panel-sheet flex flex-col bg-card overflow-hidden'
            : 'hidden'
          : `hidden md:flex flex-col bg-card overflow-hidden shrink-0 md:max-h-none transition-[width,opacity,transform] duration-300 ease-out ${showRightPanel ? 'w-full md:w-[280px] xl:w-[320px] translate-y-0 border-t md:border-t-0 md:border-l border-border opacity-100' : 'w-0 -translate-y-full border-0 opacity-0 pointer-events-none'}`
      }
    >
      {isNarrowScreen && mobileRightPanel && (
        <div className="right-panel-sheet-header">
          <span
            className="right-panel-sheet-handle"
            aria-hidden="true"
          />
          <Button
            variant="ghost"
            isIconOnly
            className="right-panel-sheet-close"
            aria-label={text('Hide panel')}
            onPress={() => setMobileRightPanel(false)}
          >
            <X
              size={16}
              strokeWidth={1.8}
            />
          </Button>
        </div>
      )}
      {rightPanelVisible && (
        <RightPanelNavigation
          activePanel={rightPanel}
          showAiTrader={aiTraderEnabled?.enabled ?? false}
          onSelect={(panel) => setRightPanel(panel)}
        />
      )}
      {rightPanel === 'order' &&
        (isReplaying ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <ReplayOrderTicket
              symbol={replayOrderSymbol}
              symbolInfo={replayOrderSymbolInfo}
              enabled={chartLayout === '1' || focusedReplayChart.replay}
            />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <LiveOrderTicket
              symbol={replayOrderSymbol}
              symbolInfo={replayOrderSymbolInfo}
            />
          </div>
        ))}
      {rightPanel === 'dom' && (
        <DOMPanel
          symbol={selectedSymbol}
          tick={tick}
        />
      )}
      {rightPanel === 'watchlist' && (
        <WatchlistPanel
          symbols={symbols}
          selectedSymbol={selectedSymbol}
          onSelect={setSelectedSymbol}
          oneClick={false}
          accountId={activeAccountId}
          isFeedConnected={isFeedConnected}
        />
      )}
      {rightPanel === 'news' && (
        <div className="flex-1 overflow-y-auto space-y-2">
          <ForexFactoryNewsPanel symbol={selectedSymbol} />
        </div>
      )}
      {rightPanel === 'ai-trader' && (
        <div className="flex-1 overflow-hidden">
          <AiTraderPanel accountId={activeAccountId} />
        </div>
      )}
      {rightPanel === 'tv-analysis' && (
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
          <TechnicalAnalysisPanel
            symbol={selectedSymbol}
            timeframe={timeframe}
            candles={candles}
            digits={pipDigits}
            loading={candlesPending || candlesArePlaceholder}
            error={candleError?.message}
            isReplaying={isReplaying}
          />
        </div>
      )}
    </div>
  );
}
