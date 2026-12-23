/** One open stroke wraps both concave feet and the rounded tab top. */
export function workspaceTabPath(width: number, height: number): string {
  const left = 8.5;
  const right = Math.max(left + 1, width - 8.5);
  const bottom = Math.max(0.5, height - 0.5);
  const foot = Math.min(8, bottom / 2);
  const radius = Math.max(0, Math.min(12, (right - left) / 2, bottom - foot));

  return [
    `M0.5 ${bottom}`,
    `A${foot} ${foot} 0 0 0 ${left} ${bottom - foot}`,
    `V${radius + 0.5}`,
    `Q${left} 0.5 ${left + radius} 0.5`,
    `H${right - radius}`,
    `Q${right} 0.5 ${right} ${radius + 0.5}`,
    `V${bottom - foot}`,
    `A${foot} ${foot} 0 0 0 ${width - 0.5} ${bottom}`,
  ].join(' ');
}
