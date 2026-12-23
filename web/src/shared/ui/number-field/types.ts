import type { Loadable } from '../types.ts';

export interface NumberFieldProps extends Loadable {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  isDisabled?: boolean;
  className?: string;
  inputClassName?: string;
  labelHidden?: boolean;
}
