import { getErrorMessage } from '../errors.ts';
import type {
  CreateJournalEntryInput,
  UpdateJournalEntryInput,
} from '../../../services/api/journal.ts';
import { toast } from '../../../services/toast.ts';
import { BottomPanel } from '../../trading/bottom-panel/BottomPanel.tsx';
import type { Props } from './types.ts';

export function TradingBottomPanel({
  bottomTab,
  showBottomPanel,
  setShowBottomPanel,
  setBottomTab,
  positions,
  orders,
  activeAccountId,
  setModifyingPosition,
  setModifyingOrder,
  setSelectedSymbol,
  aiTraderEnabled,
  bottomPanelHeight,
  isFeedConnected,
  mt5Account,
  mt5Positions,
  mt5History,
  selectedSymbol,
  replaySourceCandles,
  timeframe,
  replayPickerActive,
  setReplayPickerActive,
  toggleReplay,
  chartLayout,
  stepReplay,
  stepMultiReplay,
  fineTimeline,
  selectReplayStart,
  selectRandomReplayStart,
  startMultiReplay,
  journalData,
  journalLoading,
  createJournal,
  text,
  updateJournal,
  deleteJournal,
}: Props) {
  return (
    <div className="shrink-0">
      <BottomPanel
        tab={bottomTab}
        expanded={showBottomPanel}
        onToggle={() => setShowBottomPanel((visible) => !visible)}
        onTabChange={(tab) => {
          setBottomTab(tab);
          setShowBottomPanel(true);
        }}
        positions={positions}
        orders={orders}
        accountId={activeAccountId}
        onModifyPosition={setModifyingPosition}
        onModifyOrder={setModifyingOrder}
        onSelectPositionSymbol={setSelectedSymbol}
        onSelectOrderSymbol={setSelectedSymbol}
        aiTraderEnabled={aiTraderEnabled?.enabled ?? false}
        height={bottomPanelHeight}
        isFeedConnected={isFeedConnected}
        mt5Account={mt5Account}
        mt5Positions={mt5Positions}
        mt5History={mt5History}
        newsSymbol={selectedSymbol}
        replayCandles={replaySourceCandles}
        replayTimeframe={timeframe}
        replayPickerActive={replayPickerActive}
        onToggleReplayPicker={() => setReplayPickerActive((active) => !active)}
        onExitReplay={toggleReplay}
        onReplayStep={chartLayout === '1' ? stepReplay : stepMultiReplay}
        replayTimeline={fineTimeline ?? undefined}
        onSelectReplayStart={selectReplayStart}
        onRandomReplayStart={selectRandomReplayStart}
        onStartReplay={chartLayout === '1' ? undefined : startMultiReplay}
        journalEntries={journalData?.entries || []}
        journalLoading={journalLoading}
        onCreateJournal={(data: CreateJournalEntryInput) =>
          createJournal.mutate(data, {
            onSuccess: () => toast.success(text('Journal'), text('Entry saved')),
            onError: (err: unknown) =>
              toast.error(
                text('Journal'),
                getErrorMessage(err) || text('Failed to save'),
              ),
          })
        }
        onUpdateJournal={(id: string, data: UpdateJournalEntryInput) =>
          updateJournal.mutate(
            { id, accountId: activeAccountId!, ...data },
            {
              onSuccess: () => toast.success(text('Journal'), text('Entry updated')),
              onError: (err: unknown) =>
                toast.error(
                  text('Journal'),
                  getErrorMessage(err) || text('Failed to update'),
                ),
            },
          )
        }
        onDeleteJournal={(id: string) =>
          deleteJournal.mutate(
            { id, accountId: activeAccountId! },
            {
              onSuccess: () => toast.success(text('Journal'), text('Entry deleted')),
              onError: (err: unknown) =>
                toast.error(
                  text('Journal'),
                  getErrorMessage(err) || text('Failed to delete'),
                ),
            },
          )
        }
      />
    </div>
  );
}
