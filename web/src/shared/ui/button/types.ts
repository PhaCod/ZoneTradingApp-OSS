import type { ComponentProps } from 'react';
import type { Button as HeroButton } from '@heroui/react';

import type { Loadable } from '../types.ts';

export type ButtonProps = ComponentProps<typeof HeroButton> & Loadable;

export type ButtonVariant = NonNullable<ButtonProps['variant']>;
