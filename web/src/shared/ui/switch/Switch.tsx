import { Switch as HeroSwitch, Label as HeroLabel } from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { SwitchProps } from './types.ts';
import './switch.css';

export function Switch({
  label,
  checked,
  onChange,
  skeleton,
  isDisabled,
  className,
  labelHidden = false,
}: SwitchProps) {
  if (skeleton) {
    return (
      <SkeletonBlock
        width={190}
        height={28}
      />
    );
  }

  return (
    <HeroSwitch
      aria-label={label}
      className={className}
      isSelected={checked}
      onChange={onChange}
      isDisabled={isDisabled}
    >
      <HeroSwitch.Content>
        <HeroSwitch.Control>
          <HeroSwitch.Thumb />
        </HeroSwitch.Control>
        <HeroLabel className={labelHidden ? 'sr-only' : undefined}>{label}</HeroLabel>
      </HeroSwitch.Content>
    </HeroSwitch>
  );
}
