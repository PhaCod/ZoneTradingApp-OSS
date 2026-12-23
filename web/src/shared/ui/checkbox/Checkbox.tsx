import { Checkbox as HeroCheckbox, Label as HeroLabel } from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { CheckboxProps } from './types.ts';
import './checkbox.css';

export function Checkbox({
  label,
  checked,
  onChange,
  skeleton,
  isDisabled,
}: CheckboxProps) {
  if (skeleton) {
    return (
      <SkeletonBlock
        width={210}
        height={28}
      />
    );
  }

  return (
    <HeroCheckbox
      isSelected={checked}
      onChange={onChange}
      isDisabled={isDisabled}
    >
      <HeroCheckbox.Content>
        <HeroCheckbox.Control>
          <HeroCheckbox.Indicator />
        </HeroCheckbox.Control>
        <HeroLabel>{label}</HeroLabel>
      </HeroCheckbox.Content>
    </HeroCheckbox>
  );
}
