import type { Loadable } from '../types.ts';
import type { SelectOption } from '../select/types.ts';

export interface RadioGroupProps extends Loadable {
  label: string;
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  isDisabled?: boolean;
}
