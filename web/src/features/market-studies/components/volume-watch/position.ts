export interface WatchPosition {
  x: number;
  y: number;
}

export function readWatchPosition(value: unknown): WatchPosition | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const { x, y } = value as Partial<WatchPosition>;

  return typeof x === 'number' &&
    typeof y === 'number' &&
    Number.isFinite(x) &&
    Number.isFinite(y)
    ? { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) }
    : null;
}

export function watchTravel(
  width: number,
  height: number,
  panelWidth: number,
  panelHeight: number,
) {
  return {
    x: Math.max(0, width - panelWidth),
    y: Math.max(0, height - panelHeight - 30),
  };
}

export function clampWatchPixels(
  x: number,
  y: number,
  travel: WatchPosition,
): WatchPosition {
  return { x: Math.min(travel.x, Math.max(0, x)), y: Math.min(travel.y, Math.max(0, y)) };
}
