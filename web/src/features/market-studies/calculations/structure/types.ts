import type { Direction, Pivot } from '../series.ts';

export interface StructureBreak {
  index: number;
  time: number;
  anchor: Pivot;
  direction: Direction;
  kind: 'MSS' | 'MSB';
  displacement: number;
  swept: boolean;
}

export interface Sweep {
  index: number;
  target: Pivot;
}

/** Includes filtered breaks so validation can inspect every change of bias. */
export interface StructureTransition extends StructureBreak {
  previousDirection: Direction | 0;
  qualified: boolean;
  threshold: number;
  protection: Pivot;
}

export interface StructureAnalysis {
  events: StructureBreak[];
  transitions: StructureTransition[];
  direction: Direction | 0;
}
