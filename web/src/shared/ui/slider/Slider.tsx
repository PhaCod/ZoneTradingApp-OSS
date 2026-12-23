import { Slider as HeroSlider, Label as HeroLabel } from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { SliderProps } from './types.ts';

export function Slider({
  label,
  value,
  onChange,
  min = 0,
  max = 100,
  step = 1,
  skeleton,
  isDisabled,
  className,
  trackClassName,
}: SliderProps) {
  if (skeleton) {
    return <SkeletonBlock height={60} />;
  }

  return (
    <HeroSlider
      className={className}
      value={value}
      onChange={(next) => {
        if (typeof next === 'number') {
          onChange(next);
        }
      }}
      minValue={min}
      maxValue={max}
      step={step}
      isDisabled={isDisabled}
    >
      <div className="flex items-center justify-between gap-3">
        <HeroLabel>{label}</HeroLabel>
        <HeroSlider.Output />
      </div>
      <HeroSlider.Track className={trackClassName}>
        <HeroSlider.Fill />
        <HeroSlider.Thumb />
      </HeroSlider.Track>
    </HeroSlider>
  );
}
