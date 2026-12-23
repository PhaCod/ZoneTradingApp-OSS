import { Chip as HeroChip } from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { ChipProps } from './types.ts';

export function Chip({ children, color = 'accent', skeleton }: ChipProps) {
  return skeleton ? (
    <SkeletonBlock
      width={76}
      height={26}
    />
  ) : (
    <HeroChip
      color={color}
      size="sm"
    >
      {children}
    </HeroChip>
  );
}
