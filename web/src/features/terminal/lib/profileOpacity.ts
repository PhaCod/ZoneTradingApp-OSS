/** Absolute histogram opacity; color-picker alpha and contrast never compound it. */
export function profileColorWithOpacity(color: string, percent: number): string {
  const opacity = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 100;

  return (
    color.slice(0, 7) +
    Math.round((opacity / 100) * 255)
      .toString(16)
      .padStart(2, '0')
  );
}
