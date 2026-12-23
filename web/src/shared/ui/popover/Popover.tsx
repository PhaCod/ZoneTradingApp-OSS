import { Popover as HeroPopover } from '@heroui/react';

import { useOverlayScrollbar } from '../scroll-area/useOverlayScrollbar.ts';
import { useScopedTheme } from '../../theme/theme-scope/useScopedTheme.ts';
import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import { Button } from '../button/Button.tsx';
import { Tooltip } from '../tooltip/Tooltip.tsx';

import type { PopoverProps } from './types.ts';
import { cn } from '../../lib/cn.ts';

import './popover.css';

export function Popover({
  label,
  children,
  skeleton,
  isDisabled,

  triggerIcon,
  triggerContent,

  className,
  triggerClassName,
  contentClassName,

  placement,
  isOpen,
  onOpenChange,

  headingHidden = false,

  tooltipPlacement = 'left',
  tooltipDisabled = false,
}: PopoverProps) {
  const scrollbarRef = useOverlayScrollbar();
  const theme = useScopedTheme();

  const trigger = (
    <Button
      variant="secondary"
      isIconOnly={Boolean(triggerIcon)}
      isDisabled={isDisabled}
      className={cn(triggerIcon && 'zt-icon-trigger', triggerClassName)}
      aria-label={label}
    >
      {triggerIcon ? (
        <span aria-hidden="true">{triggerIcon}</span>
      ) : (
        (triggerContent ?? label)
      )}
    </Button>
  );

  if (skeleton) {
    return (
      <SkeletonBlock
        width={triggerIcon ? 36 : 120}
        height={triggerIcon ? 36 : undefined}
      />
    );
  }

  return (
    <HeroPopover
      isOpen={isOpen}
      onOpenChange={onOpenChange}
    >
      {triggerIcon && !tooltipDisabled ? (
        <Tooltip
          content={label}
          placement={tooltipPlacement}
          isDisabled={isOpen === true}
        >
          {trigger}
        </Tooltip>
      ) : (
        trigger
      )}

      <HeroPopover.Content
        ref={scrollbarRef}
        data-theme={theme}
        className={cn('popover zt-popover zt-dialog-popover', className)}
        placement={placement ?? (triggerIcon ? 'left top' : 'bottom')}
      >
        <HeroPopover.Dialog className={cn('zt-popover-dialog', contentClassName)}>
          <HeroPopover.Heading className={headingHidden ? 'sr-only' : undefined}>
            {label}
          </HeroPopover.Heading>

          {children}
        </HeroPopover.Dialog>
      </HeroPopover.Content>
    </HeroPopover>
  );
}
