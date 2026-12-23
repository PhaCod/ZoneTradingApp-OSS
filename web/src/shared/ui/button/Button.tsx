import { Button as HeroButton } from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { ButtonProps } from './types.ts';
import { cn } from '../../lib/cn.ts';

import './button.css';

export function Button({ skeleton, className, ...props }: ButtonProps) {
  return skeleton ? (
    <SkeletonBlock width={120} />
  ) : (
    <HeroButton
      {...props}
      className={(state) =>
        cn('zt-button', typeof className === 'function' ? className(state) : className)
      }
    />
  );
}
