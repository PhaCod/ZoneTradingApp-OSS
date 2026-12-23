import { Link as HeroLink } from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { LinkProps } from './types.ts';

export function Link({ skeleton, ...props }: LinkProps) {
  return skeleton ? (
    <SkeletonBlock
      width={100}
      height={24}
    />
  ) : (
    <HeroLink {...props} />
  );
}
