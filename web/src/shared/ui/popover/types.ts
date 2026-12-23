import type { ReactNode } from 'react';
import type { TooltipPlacement } from '../tooltip/types.ts';
import type { Loadable } from '../types.ts';

export interface PopoverProps extends Loadable {
  label: string;
  children: ReactNode;
  isDisabled?: boolean;
  triggerIcon?: ReactNode;
  triggerContent?: ReactNode;
  className?: string;
  triggerClassName?: string;
  contentClassName?: string;
  placement?: 'left top' | 'right top' | 'bottom' | 'bottom start' | 'bottom end';
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  headingHidden?: boolean;
  tooltipPlacement?: TooltipPlacement;
  tooltipDisabled?: boolean;
}
