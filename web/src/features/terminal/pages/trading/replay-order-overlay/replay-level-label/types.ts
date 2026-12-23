import type { PointerEvent as ReactPointerEvent, Dispatch, SetStateAction } from 'react';
import type {
  BrokerAction,
  ReplayOrder,
  ReplayPosition,
} from '../../../../services/replayBroker.ts';
import type { submitReplayAction } from '../../../../services/replayTradingStore.ts';
import type {
  OverlayBook,
  OverlayExecution,
  Level,
  EditField,
  DragState,
} from '../types.ts';

export interface Props {
  level: Level;
  y: number | undefined;
  labelMarginLeft: number;
  ready: boolean;
  committing: boolean;
  mode: 'paper' | 'live' | 'replay';
  beginDrag: (
    event: ReactPointerEvent<HTMLButtonElement>,
    level: Level,
    mode: DragState['mode'],
  ) => void;
  finishDrag: (cancel?: boolean) => void;
  setTpEdit: Dispatch<SetStateAction<{ key: string; value: string } | null>>;
  displayPrice: (price: number) => string;
  tpEdit: { key: string; value: string } | null;
  currentPreview: {
    key: string;
    price: number;
    field: EditField;
    level: Level;
    draft: boolean;
  } | null;
  invalidPreview: string | null;
  projected: number | null;
  money: (value: number) => string;
  item: ReplayOrder | undefined;
  applyTpEdit: (level: Level, item: ReplayOrder | undefined) => void;
  execution: OverlayExecution | undefined;
  priceOffset: number;
  book: OverlayBook | undefined;
  symbol: string;
  execute: (action: BrokerAction) => Promise<unknown>;
  setEditItem: Dispatch<SetStateAction<{ item: ReplayOrder; pending: boolean } | null>>;
  p: ReplayPosition | undefined;
  breakEven: (level: Level) => void;
  act: (action: Parameters<typeof submitReplayAction>[1]) => Promise<void>;
}
