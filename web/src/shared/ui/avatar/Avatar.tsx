import { Avatar as HeroAvatar } from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { AvatarProps } from './types.ts';

export function Avatar({ name, skeleton, className }: AvatarProps) {
  return skeleton ? (
    <SkeletonBlock
      width={44}
      height={44}
    />
  ) : (
    <HeroAvatar className={className}>
      <HeroAvatar.Fallback>{name.slice(0, 2).toUpperCase()}</HeroAvatar.Fallback>
    </HeroAvatar>
  );
}
