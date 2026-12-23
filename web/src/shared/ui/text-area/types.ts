import type { Loadable } from '../types.ts';
import type { TextareaHTMLAttributes } from 'react';

export interface TextAreaProps extends Loadable {
  label: string;
  labelHidden?: boolean;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  description?: string;
  error?: string;
  isDisabled?: boolean;
  className?: string;
  inputProps?: Pick<
    TextareaHTMLAttributes<HTMLTextAreaElement>,
    | 'onKeyDown'
    | 'onScroll'
    | 'onSelect'
    | 'spellCheck'
    | 'autoCapitalize'
    | 'autoCorrect'
    | 'autoFocus'
    | 'onFocus'
    | 'onBlur'
    | 'rows'
    | 'style'
    | 'wrap'
  >;
}
