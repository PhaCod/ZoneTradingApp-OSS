import type { BrokerAction, ReplayOrder } from '../../../../services/replayBroker.ts';
import type { OverlayExecution, OverlayBook } from '../types.ts';
import type { Dispatch, SetStateAction } from 'react';

export interface Props {
  editItem: { item: ReplayOrder; pending: boolean } | null;
  book: OverlayBook | undefined;
  symbol: string;
  setEditItem: Dispatch<SetStateAction<{ item: ReplayOrder; pending: boolean } | null>>;
  execution: OverlayExecution | undefined;
  execute: (action: BrokerAction) => Promise<unknown>;
}
