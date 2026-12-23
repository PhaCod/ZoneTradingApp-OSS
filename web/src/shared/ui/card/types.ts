import type { ReactNode } from 'react';

import type { Loadable } from '../types.ts';

export interface CardProps extends Loadable {
  title?: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
}
