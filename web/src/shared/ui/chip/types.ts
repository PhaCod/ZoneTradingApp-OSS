import type { ReactNode } from 'react';
import type { ComponentProps } from 'react';
import type { Chip as HeroChip } from '@heroui/react';

import type { Loadable } from '../types.ts';

export interface ChipProps extends Loadable {
  children: ReactNode;
  color?: ComponentProps<typeof HeroChip>['color'];
}
