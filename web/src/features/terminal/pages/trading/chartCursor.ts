/** A 13px pointer with its hotspot at the center of the small plus. */
export function makeChartCursor(color: string): string {
  const stroke = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color)
    ? color
    : '#64748b';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 13 13"><path d="M6.5 1.5v10M1.5 6.5h10" fill="none" stroke="${stroke}" stroke-width="1"/></svg>`;

  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 6 6, crosshair`;
}
