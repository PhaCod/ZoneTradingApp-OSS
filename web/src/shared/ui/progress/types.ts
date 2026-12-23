import type { Loadable } from '../types.ts';

export interface ProgressProps extends Loadable {
  label: string;
  value: number;
}
