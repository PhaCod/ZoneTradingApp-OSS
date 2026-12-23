import { Skeleton } from '@heroui/react';
import type { CSSProperties } from 'react';

import { useI18n } from '../../i18n/useI18n.ts';

import './skeleton-block.css';
import { cn } from '../../lib/cn.ts';

export function SkeletonBlock({
  width = '100%',
  height = 36,
  label,
  className,
}: {
  width?: number | string;
  height?: number | string;
  label?: string;
  className?: string;
}) {
  const { t } = useI18n();
  const style: CSSProperties & {
    '--skeleton-width': string;
    '--skeleton-height': string;
  } = {
    '--skeleton-width': typeof width === 'number' ? `${width}px` : width,
    '--skeleton-height': typeof height === 'number' ? `${height}px` : height,
  };

  return (
    <div
      className={cn('zt-skeleton-container', className)}
      role="status"
      aria-label={label ?? t('loading')}
      aria-busy="true"
      data-testid="component-skeleton"
      style={style}
    >
      <Skeleton
        className="zt-skeleton"
        animationType="shimmer"
      />
    </div>
  );
}
