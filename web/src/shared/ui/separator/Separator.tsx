import { Separator as HeroSeparator } from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { SeparatorProps } from './types.ts';

export function Separator({ skeleton, className }: SeparatorProps) {
  return skeleton ? (
    <SkeletonBlock height={2} />
  ) : (
    <HeroSeparator className={className} />
  );
}
