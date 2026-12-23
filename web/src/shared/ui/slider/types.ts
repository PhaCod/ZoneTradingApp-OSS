import type { Loadable } from '../types.ts';

export interface SliderProps extends Loadable {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  isDisabled?: boolean;
  className?: string;
  trackClassName?: string;
}
