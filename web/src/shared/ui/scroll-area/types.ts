import type { HTMLAttributes, Ref } from 'react';
import type { Loadable } from '../types.ts';

export interface ScrollbarPaddingOptions {
  autoPadding?: boolean;
  scrollbarGap?: number;
}

export interface ScrollAreaProps
  extends HTMLAttributes<HTMLDivElement>, Loadable, ScrollbarPaddingOptions {
  label: string;
  horizontal?: boolean;
  viewportRef?: Ref<HTMLElement | null>;
}
