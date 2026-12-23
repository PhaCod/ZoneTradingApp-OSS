import type { ReactNode } from 'react';

import type { Loadable } from '../types.ts';

export interface TabsProps extends Loadable {
  label: string;
  value: string;
  onChange: (value: string) => void;
  items: readonly { id: string; label: string; icon?: ReactNode; content?: ReactNode }[];
  /** Vertical lists stack their tabs (side navigation). Default horizontal. */
  orientation?: 'horizontal' | 'vertical';
  className?: string;
}
