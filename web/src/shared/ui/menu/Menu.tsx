import { Dropdown as HeroDropdown, Label as HeroLabel } from '@heroui/react';
import { ChevronDown } from 'lucide-react';

import { useOverlayScrollbar } from '../scroll-area/useOverlayScrollbar.ts';
import { useScopedTheme } from '../../theme/theme-scope/useScopedTheme.ts';
import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import { Button } from '../button/Button.tsx';
import type { MenuProps } from './types.ts';
import { cn } from '../../lib/cn.ts';
import '../popover/popover.css';

export function Menu({
  label,
  items,
  skeleton,
  isDisabled,
  className,
  popoverClassName,
}: MenuProps) {
  const scrollbarRef = useOverlayScrollbar();
  const theme = useScopedTheme();
  if (skeleton) {
    return <SkeletonBlock width={150} />;
  }

  return (
    <HeroDropdown>
      <Button
        variant="secondary"
        isDisabled={isDisabled}
        aria-label={label}
        className={className}
      >
        {label}
        <ChevronDown size={14} />
      </Button>
      <HeroDropdown.Popover
        ref={scrollbarRef}
        data-theme={theme}
        className={cn('popover zt-popover', popoverClassName)}
      >
        <HeroDropdown.Menu aria-label={label}>
          {items.map((item) => (
            <HeroDropdown.Item
              id={item.id}
              key={item.id}
              textValue={item.label}
              onAction={item.onAction}
              isDisabled={item.disabled}
            >
              <HeroLabel>{item.label}</HeroLabel>
            </HeroDropdown.Item>
          ))}
        </HeroDropdown.Menu>
      </HeroDropdown.Popover>
    </HeroDropdown>
  );
}
