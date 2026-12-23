import type { ComponentProps, ReactNode } from 'react';
import type { Tooltip as HeroTooltip } from '@heroui/react';

import type { Loadable } from '../types.ts';

export type TooltipPlacement = NonNullable<
  ComponentProps<typeof HeroTooltip.Content>['placement']
>;

export interface TooltipProps extends Loadable {
  content: string;
  children: ReactNode;

  placement?: TooltipPlacement;

  delay?: number;
  closeDelay?: number;
  offset?: number;

  showArrow?: boolean;
  isDisabled?: boolean;

  className?: string;

  wrapTrigger?: boolean;
  /** Wrap inline content (text, labels) in a shrinkable inline trigger. */
  inline?: boolean;
  triggerClassName?: string;
}
