import {
  TextField as HeroTextField,
  Label as HeroLabel,
  TextArea as HeroTextArea,
  Description as HeroDescription,
  FieldError as HeroFieldError,
} from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { TextAreaProps } from './types.ts';

import './text-area.css';

export function TextArea({
  skeleton,
  label,
  labelHidden,
  error,
  description,
  placeholder,
  className = '',
  inputProps,
  ...props
}: TextAreaProps) {
  if (skeleton) {
    return <SkeletonBlock height={120} />;
  }

  return (
    <HeroTextField
      {...props}
      isInvalid={!!error}
      className={`zt-field ${className}`}
    >
      <HeroLabel className={labelHidden ? 'sr-only' : undefined}>{label}</HeroLabel>
      <HeroTextArea
        {...inputProps}
        placeholder={placeholder}
        rows={inputProps?.rows ?? 4}
      />
      {description && <HeroDescription>{description}</HeroDescription>}
      {error && <HeroFieldError>{error}</HeroFieldError>}
    </HeroTextField>
  );
}
