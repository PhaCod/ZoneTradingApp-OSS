import { useEffect, useRef, useState } from 'react';
import type { Mt5Account } from '../../../services/liveTrading.ts';
import type { BatchResult } from '../../../services/orderBatch.ts';
import type { ReplayOrderInput } from '../../../services/replayTradingStore.ts';
import type { ResolveResponse } from '../../../../copy-trading/types.ts';

export type GridBatchReviewState = {
  inputs: ReplayOrderInput[];
  account: Mt5Account;
  priceOffset: number;
  mapping?: ResolveResponse;
};

/**
 * Paper/live grid confirmation. Every grid needs this explicit review, even
 * with one-click market orders enabled; legs are then sent one at a time.
 */
export function useGridBatchReview(
  run: (
    inputs: ReplayOrderInput[],
    account: Mt5Account,
    mapping?: ResolveResponse,
  ) => Promise<BatchResult>,
) {
  const [review, setReview] = useState<GridBatchReviewState | null>(null);
  const [sending, setSending] = useState(false);
  const pending = useRef<{
    resolve: (value: BatchResult) => void;
    reject: (error: Error) => void;
  } | null>(null);
  useEffect(
    () => () => {
      pending.current?.reject(new Error('Order panel closed.'));
      pending.current = null;
    },
    [],
  );
  const request = (
    inputs: ReplayOrderInput[],
    account: Mt5Account | null,
    priceOffset: number,
    mapping?: ResolveResponse,
  ) => {
    if (!account) {
      return Promise.reject(new Error('MT5 account unavailable.'));
    }
    pending.current?.reject(new Error('Order cancelled.'));
    setReview({ inputs, account, priceOffset, mapping });

    return new Promise<BatchResult>((resolve, reject) => {
      pending.current = { resolve, reject };
    });
  };
  const cancel = () => {
    if (sending) {
      return;
    }
    pending.current?.reject(new Error('Order cancelled.'));
    pending.current = null;
    setReview(null);
  };
  const confirm = async () => {
    if (!review || sending) {
      return;
    }
    setSending(true);
    try {
      const result = await run(review.inputs, review.account, review.mapping);
      pending.current?.resolve(result);
    } catch (error) {
      pending.current?.reject(
        error instanceof Error ? error : new Error('Order failed', { cause: error }),
      );
    } finally {
      pending.current = null;
      setReview(null);
      setSending(false);
    }
  };

  return { review, sending, request, cancel, confirm };
}
