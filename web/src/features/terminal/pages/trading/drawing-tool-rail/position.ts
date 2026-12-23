export interface RailPosition {
  x: number;
  y: number;
}

interface RailSize {
  width: number;
  height: number;
}

/** Keep the whole floating toolbar inside its own chart, including after resize. */
export function constrainRailPosition(
  position: RailPosition,
  rail: RailSize,
  parent: RailSize,
): RailPosition {
  const insetX = Math.min(4, Math.max(0, (parent.width - rail.width) / 2));
  const insetY = Math.min(4, Math.max(0, (parent.height - rail.height) / 2));

  return {
    x: Math.max(insetX, Math.min(position.x, parent.width - rail.width - insetX)),
    y: Math.max(insetY, Math.min(position.y, parent.height - rail.height - insetY)),
  };
}
