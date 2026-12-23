import { useCallback, useRef, useState } from 'react';
import { useTradeSound } from '../../hooks/useTradeSound.ts';
import { posthog } from '../../lib/posthog.ts';
import type { Order, Position } from '../../services/schemas.ts';

type ConfirmOrderState = {
  symbol: string;
  side: 'BUY' | 'SELL';
  type: string;
  quantity: number;
  price?: number;
  stopPrice?: number;
  takeProfit?: number;
  stopLoss?: number;
  _submit: () => Promise<unknown>;
} | null;

export function useOrderDialogs() {
  const hasTrackedFirstTrade = useRef(false);

  const handleFirstTrade = useCallback(() => {
    if (!hasTrackedFirstTrade.current) {
      hasTrackedFirstTrade.current = true;
      posthog.capture('funnel.trade.first_executed', {
        sessionId: posthog.get_session_id?.(),
      });
    }
  }, []);

  // Trade sound effect
  const { playTradeSound } = useTradeSound();

  // (#6) Position modify dialog
  const [modifyingPosition, setModifyingPosition] = useState<Position | null>(null);

  // (#30) Order modify dialog
  const [modifyingOrder, setModifyingOrder] = useState<Order | null>(null);

  // (#7) Order confirmation dialog
  const [confirmOrder, setConfirmOrder] = useState<ConfirmOrderState>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);

  const handleConfirmOrder = () => {
    if (confirmOrder?._submit) {
      setConfirmLoading(true);
      confirmOrder
        ._submit()
        .then(() => {
          playTradeSound();
          handleFirstTrade();
        })
        .finally(() => {
          setConfirmLoading(false);
          setConfirmOrder(null);
        });
    }
  };

  return {
    modifyingPosition,
    setModifyingPosition,
    modifyingOrder,
    setModifyingOrder,
    confirmOrder,
    setConfirmOrder,
    confirmLoading,
    handleConfirmOrder,
  };
}
