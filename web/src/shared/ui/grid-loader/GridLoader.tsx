import { useEffect, useRef } from 'react';

import { useI18n } from '../../i18n/useI18n.ts';
import { useAppearance } from '../../theme/appearance.ts';
import { useScopedTheme } from '../../theme/theme-scope/useScopedTheme.ts';
import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import { createLogoAnimation } from './createLogoAnimation.ts';
import type { GridLoaderProps } from './types.ts';
import { normalizeLoaderColumns } from './config.ts';

import './grid-loader.css';

export function GridLoader({
  progress,
  columns,
  onComplete,
  inline = false,
  contained = false,
  background,
  exiting = false,
  skeleton = false,
}: GridLoaderProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const progressRef = useRef(progress);
  const completeRef = useRef(onComplete);
  const resolvedColumns = normalizeLoaderColumns(columns);
  const columnsRef = useRef(resolvedColumns);
  const { accent } = useAppearance();
  const theme = useScopedTheme();
  const appearanceRef = useRef({ accent, theme });
  const { t } = useI18n();

  useEffect(() => {
    progressRef.current = Math.max(0, Math.min(100, progress));
    completeRef.current = onComplete;
    columnsRef.current = resolvedColumns;
  }, [progress, onComplete, resolvedColumns]);

  useEffect(() => {
    appearanceRef.current = { accent, theme };
  }, [accent, theme]);

  useEffect(() => {
    if (skeleton || !canvasRef.current) {
      return;
    }

    return createLogoAnimation(canvasRef.current, {
      getAppearance: () => appearanceRef.current,
      getProgress: () => progressRef.current,
      getColumns: () => columnsRef.current,
      onComplete: () => completeRef.current?.(),
    });
  }, [skeleton]);

  if (skeleton) {
    return <SkeletonBlock height={380} />;
  }

  return (
    <div
      className={`grid-loader ${inline ? 'grid-loader--inline' : ''} ${contained ? 'grid-loader--contained' : ''}`}
      style={contained && background ? { background } : undefined}
      data-theme={theme}
      data-exiting={exiting}
      data-testid={contained ? 'chart-loader' : 'route-loader'}
      role="progressbar"
      aria-label={t('loading')}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progress)}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
      />
    </div>
  );
}
