/** Screen-space angle, kept upright even when the anchors are reversed. */
export function lineTextAngle(dx: number, dy: number): number {
  const angle = Math.atan2(dy, dx);

  return angle > Math.PI / 2
    ? angle - Math.PI
    : angle < -Math.PI / 2
      ? angle + Math.PI
      : angle;
}
