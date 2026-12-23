import {
  RadioGroup as HeroRadioGroup,
  Label as HeroLabel,
  Radio as HeroRadio,
} from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { RadioGroupProps } from './types.ts';

export function RadioGroup({
  label,
  value,
  options,
  onChange,
  skeleton,
  isDisabled,
}: RadioGroupProps) {
  if (skeleton) {
    return <SkeletonBlock height={106} />;
  }

  return (
    <HeroRadioGroup
      value={value}
      onChange={onChange}
      isDisabled={isDisabled}
      aria-label={label}
    >
      <HeroLabel>{label}</HeroLabel>
      {options.map((option) => (
        <HeroRadio
          key={option.value}
          value={option.value}
        >
          <HeroRadio.Content>
            <HeroRadio.Control>
              <HeroRadio.Indicator />
            </HeroRadio.Control>
            <HeroLabel>{option.label}</HeroLabel>
          </HeroRadio.Content>
        </HeroRadio>
      ))}
    </HeroRadioGroup>
  );
}
