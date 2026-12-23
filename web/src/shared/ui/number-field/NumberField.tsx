import { NumberField as HeroNumberField, Label as HeroLabel } from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { NumberFieldProps } from './types.ts';
import { cn } from '../../lib/cn.ts';

import './number-field.css';

export function NumberField({
  label,
  value,
  onChange,
  min = 1,
  max = 200,
  step = 1,
  skeleton,
  isDisabled,
  className,
  inputClassName,
  labelHidden = false,
}: NumberFieldProps) {
  if (skeleton) {
    return <SkeletonBlock height={66} />;
  }

  return (
    <HeroNumberField
      className={cn('zt-number', className)}
      value={value}
      onChange={onChange}
      minValue={min}
      maxValue={max}
      step={step}
      isDisabled={isDisabled}
    >
      <HeroLabel className={labelHidden ? 'sr-only' : undefined}>{label}</HeroLabel>
      <HeroNumberField.Group>
        <HeroNumberField.DecrementButton />
        <HeroNumberField.Input className={inputClassName} />
        <HeroNumberField.IncrementButton />
      </HeroNumberField.Group>
    </HeroNumberField>
  );
}
