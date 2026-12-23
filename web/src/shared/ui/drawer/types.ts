import type { ReactNode } from 'react';

import type { Loadable } from '../types.ts';

export interface DrawerProps extends Loadable {
  label: string;
  title: string;
  children: ReactNode;
  closeLabel: string;
}
