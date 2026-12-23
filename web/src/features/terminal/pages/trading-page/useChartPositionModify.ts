import { useCallback } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../../services/api.ts';
import { sendLiveTrade, useLiveTradingStore } from '../../services/liveTrading.ts';
import { submitReplayAction } from '../../services/replayTradingStore.ts';
import { useTradingStore } from '../../services/store/store.tsx';
import { toast } from '../../services/toast.ts';
import { getErrorMessage } from './errors.ts';

interface Options {
  activeAccountId: string | null;
  queryClient: QueryClient;
  isFeedConnected: boolean;
  selectedSymbol: string;
}

export function useChartPositionModify({
  activeAccountId,
  queryClient,
  isFeedConnected,
  selectedSymbol,
}: Options) {
  // Handler for chart drag-to-edit SL/TP levels
  const handleChartModifyPosition = useCallback(
    async (
      positionId: string,
      mods: { takeProfit?: number | null; stopLoss?: number | null },
    ) => {
      if (useTradingStore.getState().isReplaying) {
        try {
          submitReplayAction(selectedSymbol, {
            type: 'modify',
            id: positionId,
            changes: mods,
          });
        } catch (error) {
          toast.error('Replay order', getErrorMessage(error));
        }

        return;
      }
      if (!isFeedConnected) {
        toast.warning(
          'No Data Feed',
          'Cannot modify positions while disconnected from the data feed',
        );
        if (activeAccountId) {
          queryClient.invalidateQueries({
            queryKey: ['positions', activeAccountId],
          });
        }

        return;
      }
      try {
        const liveAccount = useLiveTradingStore.getState().account;
        if (liveAccount) {
          await sendLiveTrade(
            {
              action: 'modify-position',
              ticket: Number(positionId),
              ...mods,
            },
            {
              login: liveAccount.login,
              server: liveAccount.server,
              instanceId: liveAccount.instanceId,
            },
          );
        } else {
          await api.modifyPosition(positionId, mods);
        }
        const field = mods.takeProfit !== undefined ? 'TP' : 'SL';
        const price = mods.takeProfit !== undefined ? mods.takeProfit : mods.stopLoss;
        toast.success(`${field} Updated`, `${field} set to ${price}`);
        if (activeAccountId) {
          queryClient.invalidateQueries({
            queryKey: ['positions', activeAccountId],
          });
        }
      } catch (err: unknown) {
        toast.error('Modify Failed', getErrorMessage(err));
        // Refetch to revert price line to original value
        if (activeAccountId) {
          queryClient.invalidateQueries({
            queryKey: ['positions', activeAccountId],
          });
        }
      }
    },
    [activeAccountId, queryClient, isFeedConnected, selectedSymbol],
  );

  return handleChartModifyPosition;
}
