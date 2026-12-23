import type { ReactNode } from 'react';

import type { Loadable } from '../types.ts';

export interface SelectOption {
  value: string;
  label: string;
  group?: string;
  caption?: string;
}

export interface SelectProps extends Loadable {
  label: string;
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  isDisabled?: boolean;
  labelHidden?: boolean;
  className?: string;
  triggerIcon?: ReactNode;
  triggerClassName?: string;
  popoverClassName?: string;
  showIndicator?: boolean;
  restoreFocus?: boolean;
  onArrowStep?: (direction: -1 | 1) => void;
}
