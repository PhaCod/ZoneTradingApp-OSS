import type { Loadable } from '../types.ts';

export interface AvatarProps extends Loadable {
  className?: string;
  name: string;
}
