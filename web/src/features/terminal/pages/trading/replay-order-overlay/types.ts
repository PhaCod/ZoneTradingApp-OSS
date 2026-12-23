import type {
  BrokerAction,
  ReplayBook,
  ReplayInstrument,
  ReplaySide,
} from '../../../services/replayBroker.ts';
import type { BracketField } from '../replayBracketDrag.ts';

export type OverlayBook = Pick<ReplayBook, 'positions' | 'orders' | 'quotes'>;

export type OverlayExecution = {
  mode?: 'paper' | 'live';
  book: OverlayBook;
  readBook: () => OverlayBook;
  ready: boolean;
  currency: string;
  execute: (action: BrokerAction) => Promise<unknown>;
};

export type Level = {
  key: string;
  id: string;
  price: number;
  field: 'price' | 'stopLoss' | 'takeProfit' | 'breakEvenTrigger' | 'entry';
  title: string;
  color: string;
  instrument: ReplayInstrument;
  pending: boolean;
  side: ReplaySide;
  entryPrice: number;
  partialId?: string;
};

export type EditField = 'price' | 'breakEvenTrigger' | BracketField;

export type DragState = {
  level: Level;
  offset: number;
  startY: number;
  price: number;
  field: EditField | null;
  mode: 'move' | 'auto' | 'breakEvenTrigger' | BracketField;
  moved: boolean;
  pointerId: number;
  target: HTMLButtonElement;
};
