import { ProgressBar as HeroProgressBar, Label as HeroLabel } from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { ProgressProps } from './types.ts';

export function Progress({ label, value, skeleton }: ProgressProps) {
  if (skeleton) {
    return <SkeletonBlock height={48} />;
  }

  return (
    <HeroProgressBar value={value}>
      <div className="flex justify-between">
        <HeroLabel>{label}</HeroLabel>
        <HeroProgressBar.Output />
      </div>
      <HeroProgressBar.Track>
        <HeroProgressBar.Fill />
      </HeroProgressBar.Track>
    </HeroProgressBar>
  );
}
