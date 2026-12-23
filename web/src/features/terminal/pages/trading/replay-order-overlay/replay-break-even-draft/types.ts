import type {
  PointerEvent as ReactPointerEvent,
  RefObject,
  Dispatch,
  SetStateAction,
} from 'react';
import type { Level } from '../types.ts';

export interface Props {
  beDraft: { level: Level; price: number };
  beDraftY: number;
  colors:
    | {
        positionLong: string;
        positionShort: string;
        orderLine: string;
        tpLine: string;
        slLine: string;
      }
    | undefined;
  ready: boolean;
  committing: boolean;
  mode: 'paper' | 'live' | 'replay';
  beDrag: RefObject<number | null>;
  moveBeDraft: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  displayPrice: (price: number) => string;
  beDraftPnl: number | null;
  money: (value: number) => string;
  beDraftInvalid: string | null;
  applyBeDraft: () => void;
  setBeDraft: Dispatch<SetStateAction<{ level: Level; price: number } | null>>;
}
