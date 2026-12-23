import {
  TextField as HeroTextField,
  Label as HeroLabel,
  Input as HeroInput,
  Description as HeroDescription,
  FieldError as HeroFieldError,
} from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { InputProps } from './types.ts';

import './input.css';

export function Input({
  skeleton,
  label,
  error,
  description,
  placeholder,
  className = '',
  type = 'text',
  autoComplete,
  labelHidden = false,
  inputProps,
  ...props
}: InputProps) {
  if (skeleton) {
    return <SkeletonBlock height={66} />;
  }

  return (
    <HeroTextField
      {...props}
      isInvalid={!!error}
      className={`zt-field ${className}`}
    >
      <HeroLabel className={labelHidden ? 'sr-only' : undefined}>{label}</HeroLabel>
      <HeroInput
        {...inputProps}
        placeholder={placeholder}
        type={type}
        autoComplete={autoComplete}
      />
      {description && <HeroDescription>{description}</HeroDescription>}
      {error && <HeroFieldError>{error}</HeroFieldError>}
    </HeroTextField>
  );
}
