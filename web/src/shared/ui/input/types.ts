import type { ComponentProps } from 'react';
import type { Input as HeroInput } from '@heroui/react';
import type { Loadable } from '../types.ts';

export interface InputProps extends Loadable {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  description?: string;
  error?: string;
  isDisabled?: boolean;
  className?: string;
  type?: 'text' | 'email' | 'password';
  autoComplete?: string;
  labelHidden?: boolean;
  inputProps?: Omit<ComponentProps<typeof HeroInput>, 'value' | 'onChange'>;
}
