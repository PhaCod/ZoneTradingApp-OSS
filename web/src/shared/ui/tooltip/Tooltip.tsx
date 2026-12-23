import { Tooltip as HeroTooltip } from '@heroui/react';

import { useScopedTheme } from '../../theme/theme-scope/useScopedTheme.ts';
import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';

import type { TooltipProps } from './types.ts';
import { cn } from '../../lib/cn.ts';
import './tooltip.css';

export function Tooltip({
  content,
  children,
  skeleton,

  placement = 'top',

  delay = 180,
  closeDelay = 0,
  offset = 6,

  showArrow = false,
  isDisabled = false,

  className,

  wrapTrigger = false,
  inline = false,
  triggerClassName,
}: TooltipProps) {
  const theme = useScopedTheme();

  if (skeleton) {
    return <SkeletonBlock width={120} />;
  }

  if (isDisabled) {
    return <>{children}</>;
  }

  return (
    <HeroTooltip
      delay={delay}
      closeDelay={closeDelay}
    >
      {wrapTrigger || inline ? (
        <HeroTooltip.Trigger
          className={cn(inline && 'zt-tooltip-inline', triggerClassName)}
          role="group"
          tabIndex={-1}
        >
          {children}
        </HeroTooltip.Trigger>
      ) : (
        children
      )}

      <HeroTooltip.Content
        data-theme={theme}
        placement={placement}
        offset={offset}
        showArrow={showArrow}
        className={className}
      >
        {showArrow && <HeroTooltip.Arrow />}

        {content}
      </HeroTooltip.Content>
    </HeroTooltip>
  );
}
