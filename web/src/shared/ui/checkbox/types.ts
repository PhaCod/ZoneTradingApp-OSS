import type { Loadable } from '../types.ts';

export interface CheckboxProps extends Loadable {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  isDisabled?: boolean;
}
