import type { ComponentProps } from 'react';
import type { Link as HeroLink } from '@heroui/react';

import type { Loadable } from '../types.ts';

export type LinkProps = ComponentProps<typeof HeroLink> & Loadable;
