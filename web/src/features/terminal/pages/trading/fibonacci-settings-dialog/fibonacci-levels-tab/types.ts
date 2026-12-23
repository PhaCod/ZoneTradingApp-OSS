import type {
  FibLevel,
  FibSettings,
} from '../../../../lib/chart-plugins/drawing-tools/fibonacci.ts';
import type { DrawingLine } from '../../constants.ts';
import type { Dispatch, SetStateAction } from 'react';

export interface Props {
  text: (label: string) => string;
  search: string;
  setSearch: Dispatch<SetStateAction<string>>;
  config: (p: Partial<FibSettings>) => void;
  settings: FibSettings;
  add: () => void;
  drawing: DrawingLine;
  price: (value: number) => string;
  expanded: string | null;
  setExpanded: Dispatch<SetStateAction<string | null>>;
  levelPatch: (id: string, p: Partial<FibLevel>) => void;
  bulk: string;
  setBulk: Dispatch<SetStateAction<string>>;
  attempt: (fn: () => void) => void;
  status: (message: string) => void;
}
