/** Axis-aligned hairlines retain a full device-pixel core by default. */
export function strokeWidthPixels(
  cssWidth: number,
  pixelRatio: number,
  allowSubpixel = false,
): number {
  const physicalWidth =
    (Number.isFinite(cssWidth) ? Math.max(0, cssWidth) : 1) * pixelRatio;

  if (allowSubpixel) {
    return Math.max(0.5, physicalWidth);
  }

  return Math.max(1, Math.round(physicalWidth));
}

/** Quantize perpendicular thickness to physical pixels. Fractional coverage
 * below one device pixel blends the configured color with the background.
 */
export function segmentStrokeWidthPixels(
  cssWidth: number,
  hpr: number,
  vpr: number,
  dx: number,
  dy: number,
  allowSubpixel = false,
): number {
  if (dx === 0 || dy === 0) {
    return strokeWidthPixels(cssWidth, dx === 0 ? hpr : vpr, allowSubpixel);
  }
  const ratio = (hpr * vpr * Math.hypot(dx / hpr, dy / vpr)) / Math.hypot(dx, dy);

  return strokeWidthPixels(cssWidth, ratio, allowSubpixel);
}

type PixelPoint = { x: number; y: number };

/** Keep a full-color one-pixel core and soften just its neighbouring edge.
 * Unlike normal subpixel path coverage, smoothing never fades the core.
 * Edge coverage is capped at 35%, with no overlap between painted pixels.
 * Work is bounded by the viewport, even for long rays.
 * Dash phase stays anchored to the original endpoint when clipping/panning.
 * The caller's color alpha and globalAlpha are preserved unchanged.
 */
export function drawSmoothHairline(
  ctx: CanvasRenderingContext2D,
  a: PixelPoint,
  b: PixelPoint,
  widthPixels: number,
  bounds: { width: number; height: number },
  dash: readonly number[] = [],
): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (widthPixels !== 1 || dx === 0 || dy === 0) {
    return false;
  }
  if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) {
    return true;
  }
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  const start = horizontal ? a.x : a.y;
  const delta = horizontal ? dx : dy;
  const minor = horizontal ? a.y : a.x;
  const minorDelta = horizontal ? dy : dx;
  const majorLimit = horizontal ? bounds.width : bounds.height;
  const minorLimit = horizontal ? bounds.height : bounds.width;
  const first = Math.max(0, Math.floor(Math.min(start, start + delta)));
  const last = Math.min(majorLimit - 1, Math.floor(Math.max(start, start + delta)));
  const pattern = dash.length % 2 ? [...dash, ...dash] : dash;
  const period = pattern.reduce((sum, length) => sum + Math.max(0, length), 0);
  const length = Math.hypot(dx, dy);
  const visible = (t: number) => {
    if (!(period > 0)) {
      return true;
    }
    let phase = (Math.max(0, Math.min(1, t)) * length) % period;
    for (let k = 0; k < pattern.length; k++) {
      phase -= Math.max(0, pattern[k]!);
      if (phase < 0) {
        return k % 2 === 0;
      }
    }

    return true;
  };
  ctx.fillStyle = ctx.strokeStyle;
  const alpha = ctx.globalAlpha;
  const core = { start: 0, end: -1, cross: -1, coverage: 1 };
  const edge = { ...core };
  const flush = (run: typeof core) => {
    if (run.end < run.start) {
      return;
    }
    ctx.globalAlpha = alpha * run.coverage;
    if (horizontal) {
      ctx.fillRect(run.start, run.cross, run.end - run.start + 1, 1);
    } else {
      ctx.fillRect(run.cross, run.start, 1, run.end - run.start + 1);
    }
    run.end = -1;
  };
  const add = (run: typeof core, pixel: number, cross: number, coverage: number) => {
    if (cross < 0 || cross >= minorLimit || coverage <= 0) {
      flush(run);

      return;
    }
    if (
      run.end >= run.start &&
      run.cross === cross &&
      run.coverage === coverage &&
      run.end === pixel - 1
    ) {
      run.end = pixel;
    } else {
      flush(run);
      run.start = pixel;
      run.end = pixel;
      run.cross = cross;
      run.coverage = coverage;
    }
  };
  for (let pixel = first; pixel <= last; pixel++) {
    const t = Math.max(0, Math.min(1, (pixel + 0.5 - start) / delta));
    if (!visible(t)) {
      flush(core);
      flush(edge);
      continue;
    }
    const coordinate = minor + minorDelta * t;
    const cross = Math.floor(coordinate);
    const offset = coordinate - cross - 0.5;
    add(core, pixel, cross, 1);
    // Quantized edge coverage batches shallow runs while following subpixel
    // motion smoothly. The opposite side receives no extra halo.
    const coverage = (Math.round(Math.abs(offset) * 2 * 32) / 32) * 0.35;
    add(edge, pixel, cross + (offset < 0 ? -1 : 1), coverage);
  }
  flush(core);
  flush(edge);
  ctx.globalAlpha = alpha;

  return true;
}

/** Center an axis-aligned stroke on the device pixel grid. */
export function alignStrokePixel(coordinate: number, widthPixels: number): number {
  const offset = widthPixels % 2 ? 0.5 : 0;

  return Math.round(coordinate - offset) + offset;
}
