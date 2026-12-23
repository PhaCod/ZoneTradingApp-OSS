import type { ReactNode } from 'react';
import type { Loadable } from '../types.ts';

export interface NotchedSliderProps extends Loadable {
  label: string;
  /** Important values, evenly spaced along the track (at least two). */
  notches: readonly number[];
  value: number;
  onChange: (value: number) => void;
  /** Granularity of values between notches (e.g. a lot step); 0 = continuous. */
  step?: number;
  format?: (value: number) => string;
  /** Replaces the formatted value shown beside the label. */
  output?: ReactNode;
  /** Label of a notch (defaults to `format`). */
  markLabel?: (value: number, index: number, count: number) => string;
  /** Hides the value beside the label (e.g. when a field already shows it). */
  hideOutput?: boolean;
  /** Keeps the label for assistive technology only. */
  hideLabel?: boolean;
  isDisabled?: boolean;
  className?: string;
}
