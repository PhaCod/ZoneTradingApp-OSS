import type { ReactNode } from 'react';

import type { Loadable } from '../types.ts';

export interface AlertProps extends Loadable {
  title: string;
  children: ReactNode;
  status?: 'default' | 'accent' | 'success' | 'warning' | 'danger';
  className?: string;
  action?: { label: string; onPress: () => void };
  onDismiss?: () => void;
  dismissLabel?: string;
}
