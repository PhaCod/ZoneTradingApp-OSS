import type { GridGeometry, LogoCell, LogoMask } from './types.ts';

let maskPromise: Promise<LogoMask> | undefined;

/** Keep the full artwork resolution, and reuse its mask across routes and previews. */
export function loadLogoMask(): Promise<LogoMask> {
  maskPromise ??= decodeLogoMask().catch((error: unknown) => {
    maskPromise = undefined;
    throw error;
  });

  return maskPromise;
}

async function decodeLogoMask(): Promise<LogoMask> {
  const image = new Image();
  image.src = '/branding/zonet-logo.png';
  await image.decode();

  const size = Math.max(image.naturalWidth, image.naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');

  if (!context) {
    throw new Error('Logo canvas is unavailable.');
  }

  context.drawImage(image, 0, 0);

  const imageData = context.getImageData(0, 0, size, size).data;
  const pixels = new Uint8Array(size * size);

  for (let index = 0; index < pixels.length; index++) {
    const channel = index * 4;
    const alpha = imageData[channel + 3]!;
    const luminance =
      (imageData[channel]! + imageData[channel + 1]! + imageData[channel + 2]!) / 3;
    pixels[index] = alpha > 90 && luminance < 140 ? 1 : 0;
  }

  return createLogoMask(pixels, size);
}

/** A summed-area table lets every cell include thin strokes anywhere in its footprint. */
export function createLogoMask(pixels: Uint8Array, size: number): LogoMask {
  const stride = size + 1;
  const summedArea = new Uint32Array(stride * stride);
  let left = size;
  let right = 0;
  let top = size;
  let bottom = 0;

  for (let y = 0; y < size; y++) {
    let rowTotal = 0;

    for (let x = 0; x < size; x++) {
      const ink = pixels[y * size + x]!;
      rowTotal += ink;
      summedArea[(y + 1) * stride + x + 1] = summedArea[y * stride + x + 1]! + rowTotal;

      if (ink) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
  }

  return {
    summedArea,
    size,
    centerX: (left + right + 1) / 2,
    centerY: (top + bottom + 1) / 2,
  };
}

/** Bilinear integration keeps fractional cell edges accurate without point-sampling gaps. */
function sampleIntegral(mask: LogoMask, x: number, y: number): number {
  const clampedX = Math.max(0, Math.min(mask.size, x));
  const clampedY = Math.max(0, Math.min(mask.size, y));
  const left = Math.floor(clampedX);
  const top = Math.floor(clampedY);
  const right = Math.min(mask.size, left + 1);
  const bottom = Math.min(mask.size, top + 1);
  const fractionX = clampedX - left;
  const fractionY = clampedY - top;
  const stride = mask.size + 1;
  const upper =
    mask.summedArea[top * stride + left]! * (1 - fractionX) +
    mask.summedArea[top * stride + right]! * fractionX;
  const lower =
    mask.summedArea[bottom * stride + left]! * (1 - fractionX) +
    mask.summedArea[bottom * stride + right]! * fractionX;

  return upper * (1 - fractionY) + lower * fractionY;
}

/** Every size uses the same logical cells; only their on-screen dimensions change. */
export function createLogoCells(mask: LogoMask, grid: GridGeometry): LogoCell[] {
  if (grid.logoSize === 0) {
    return [];
  }

  const pitch = mask.size / grid.columns;
  const extent = Math.ceil(grid.columns / 2);
  const cells: LogoCell[] = [];

  for (let row = -extent; row <= extent; row++) {
    for (let column = -extent; column <= extent; column++) {
      const left = mask.centerX + (column - 0.5) * pitch;
      const top = mask.centerY + (row - 0.5) * pitch;
      const right = left + pitch;
      const bottom = top + pitch;
      const ink =
        sampleIntegral(mask, right, bottom) -
        sampleIntegral(mask, left, bottom) -
        sampleIntegral(mask, right, top) +
        sampleIntegral(mask, left, top);
      const coverage = Math.max(0, Math.min(1, ink / (pitch * pitch)));

      if (coverage > 0.001) {
        cells.push({
          column,
          row,
          coverage,
          fillThreshold: (column + row + extent * 2) / (extent * 4),
        });
      }
    }
  }

  return cells;
}
