import type { Loadable } from '../types.ts';

export interface MenuProps extends Loadable {
  label: string;
  items: readonly {
    id: string;
    label: string;
    onAction: () => void;
    disabled?: boolean;
  }[];
  isDisabled?: boolean;
  className?: string;
  popoverClassName?: string;
}
