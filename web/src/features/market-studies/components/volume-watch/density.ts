export type WatchDensity = 'normal' | 'compact' | 'dense';

/** A small, bounded type reduction precedes overflow; text never shrinks without limit. */
export function watchDensity(
  width: number,
  height: number,
  rows: number,
  fixedSize: boolean,
): WatchDensity {
  const naturalHeight = 92 + rows * 27;
  if (width < 320 || (fixedSize && height < naturalHeight * 0.92)) {
    return 'dense';
  }
  if (width < 385 || (fixedSize && height < naturalHeight)) {
    return 'compact';
  }

  return 'normal';
}
