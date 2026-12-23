import { Drawer as HeroDrawer } from '@heroui/react';

import { useOverlayScrollbar } from '../scroll-area/useOverlayScrollbar.ts';
import { useScopedTheme } from '../../theme/theme-scope/useScopedTheme.ts';
import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import { Button } from '../button/Button.tsx';
import type { DrawerProps } from './types.ts';

export function Drawer({ label, title, children, closeLabel, skeleton }: DrawerProps) {
  const scrollbarRef = useOverlayScrollbar();
  const theme = useScopedTheme();

  return skeleton ? (
    <SkeletonBlock width={120} />
  ) : (
    <HeroDrawer>
      <Button variant="secondary">{label}</Button>
      <HeroDrawer.Backdrop>
        <HeroDrawer.Content placement="right">
          <HeroDrawer.Dialog data-theme={theme}>
            <HeroDrawer.CloseTrigger aria-label={closeLabel} />
            <HeroDrawer.Header>
              <HeroDrawer.Heading>{title}</HeroDrawer.Heading>
            </HeroDrawer.Header>
            <HeroDrawer.Body ref={scrollbarRef}>{children}</HeroDrawer.Body>
            <HeroDrawer.Footer>
              <Button
                slot="close"
                variant="secondary"
              >
                {closeLabel}
              </Button>
            </HeroDrawer.Footer>
          </HeroDrawer.Dialog>
        </HeroDrawer.Content>
      </HeroDrawer.Backdrop>
    </HeroDrawer>
  );
}
