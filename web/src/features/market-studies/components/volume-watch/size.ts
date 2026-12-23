import { readWatchPosition, watchTravel, type WatchPosition } from './position.ts';

export interface WatchSize {
  width: number;
  height: number;
}

/** Smallest size a corner drag may reach (Volume Watch defaults). */
export interface WatchLimits {
  minWidth: number;
  minHeight: number;
}
export const WATCH_LIMITS: WatchLimits = { minWidth: 240, minHeight: 140 };

export const WATCH_CORNERS = ['nw', 'ne', 'sw', 'se'] as const;
export type WatchCorner = (typeof WATCH_CORNERS)[number];
export interface WatchFrame extends WatchSize, WatchPosition {}

/** Move the chosen edges while the diagonally opposite corner stays fixed. */
export function resizeWatchCorner(
  initial: WatchFrame,
  delta: WatchPosition,
  parent: WatchSize,
  corner: WatchCorner,
  limits: WatchLimits = WATCH_LIMITS,
): WatchFrame {
  const west = corner.endsWith('w');
  const north = corner.startsWith('n');
  const right = initial.x + initial.width;
  const bottom = initial.y + initial.height;
  const maxWidth = Math.max(
    0,
    Math.min(parent.width - 24, west ? right : parent.width - initial.x),
  );
  const maxHeight = Math.max(0, north ? bottom : parent.height - initial.y - 30);
  const width = Math.min(
    maxWidth,
    Math.max(
      Math.min(limits.minWidth, maxWidth),
      initial.width + delta.x * (west ? -1 : 1),
    ),
  );
  const height = Math.min(
    maxHeight,
    Math.max(
      Math.min(limits.minHeight, maxHeight),
      initial.height + delta.y * (north ? -1 : 1),
    ),
  );

  return {
    width,
    height,
    x: west ? right - width : initial.x,
    y: north ? bottom - height : initial.y,
  };
}

export function readWatchSize(
  value: unknown,
  limits: WatchLimits = WATCH_LIMITS,
): WatchSize | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const { width, height } = value as Partial<WatchSize>;
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return null;
  }

  return {
    width: Math.max(limits.minWidth, Math.min(2000, width)),
    height: Math.max(limits.minHeight, Math.min(1600, height)),
  };
}

export function resizeWatch(
  size: WatchSize,
  origin: WatchPosition,
  parent: WatchSize,
): WatchSize {
  const maxWidth = Math.max(0, Math.min(parent.width - 24, parent.width - origin.x));
  const maxHeight = Math.max(0, parent.height - origin.y - 30);

  return {
    width: Math.min(maxWidth, Math.max(Math.min(240, maxWidth), size.width)),
    height: Math.min(maxHeight, Math.max(Math.min(140, maxHeight), size.height)),
  };
}

export function watchPositionAfterResize(
  origin: WatchPosition,
  size: WatchSize,
  parent: WatchSize,
): WatchPosition {
  const travel = watchTravel(parent.width, parent.height, size.width, size.height);

  return readWatchPosition({
    x: travel.x ? origin.x / travel.x : 0,
    y: travel.y ? origin.y / travel.y : 0,
  })!;
}
