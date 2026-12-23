import { createGridBackground } from './gridBackground.ts';
import { createGridGeometry, getCellBounds, getPointerCell } from './gridGeometry.ts';
import { createLogoCells, loadLogoMask } from './logoMask.ts';
import type { GridCell, LogoAnimationOptions, LogoCell, LogoMask } from './types.ts';

interface HoverCell extends GridCell {
  opacity: number;
}

/** The grid, logo, and hover cells share one transform and one coordinate system. */
export function createLogoAnimation(
  canvas: HTMLCanvasElement,
  options: LogoAnimationOptions,
): () => void {
  const context = canvas.getContext('2d');

  if (!context) {
    return () => {};
  }

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let appearance = options.getAppearance();
  const hoverCells = new Map<string, HoverCell>();
  let grid = createGridGeometry(0, 0);
  let background: HTMLCanvasElement | null = null;
  let logoMask: LogoMask | null = null;
  let logoCells: LogoCell[] = [];
  let pointerKey: string | null = null;
  let active = true;
  let completed = false;
  let frameId = 0;
  let displayedProgress = 0;
  let previousTime = performance.now();
  let lastPaintedProgress = -1;
  let needsPaint = true;

  void loadLogoMask()
    .then((mask) => {
      if (active) {
        logoMask = mask;
        logoCells = createLogoCells(mask, grid);
        needsPaint = true;
      }
    })
    .catch(() => {
      // Route readiness owns resource errors and the retry interface.
    });

  const resize = () => {
    const bounds = canvas.getBoundingClientRect();
    const pixelRatio = Math.min(3, Math.max(2, devicePixelRatio || 1));
    const columns = options.getColumns();
    const width = Math.round(bounds.width * pixelRatio);
    const height = Math.round(bounds.height * pixelRatio);

    // ResizeObserver also fires after initial setup. Resetting an unchanged canvas
    // clears its current frame and can flash blank before the next animation frame.
    if (
      grid.width === bounds.width &&
      grid.height === bounds.height &&
      grid.columns === columns &&
      canvas.width === width &&
      canvas.height === height
    ) {
      return;
    }

    grid = createGridGeometry(bounds.width, bounds.height, columns);
    if (canvas.width !== width) {
      canvas.width = width;
    }
    if (canvas.height !== height) {
      canvas.height = height;
    }
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    background = createGridBackground(grid, pixelRatio, appearance.theme);
    logoCells = logoMask ? createLogoCells(logoMask, grid) : [];
    hoverCells.clear();
    pointerKey = null;
    needsPaint = true;
  };

  const movePointer = (event: PointerEvent) => {
    const bounds = canvas.getBoundingClientRect();
    const cell = getPointerCell(
      grid,
      event.clientX - bounds.left,
      event.clientY - bounds.top,
    );
    pointerKey = `${cell.column}:${cell.row}`;

    if (!hoverCells.has(pointerKey)) {
      hoverCells.set(pointerKey, { ...cell, opacity: 0 });
    }
  };

  const leavePointer = () => {
    pointerKey = null;
  };

  const paintCell = (cell: GridCell, color: string, opacity: number) => {
    const bounds = getCellBounds(grid, cell);
    const inset = grid.cellSize * 0.1;
    context.fillStyle = color;
    context.globalAlpha = opacity;
    context.fillRect(
      bounds.x + inset,
      bounds.y + inset,
      bounds.size - inset * 2,
      bounds.size - inset * 2,
    );
  };

  const paint = () => {
    context.clearRect(0, 0, grid.width, grid.height);

    if (background && grid.width > 0 && grid.height > 0) {
      context.drawImage(background, 0, 0, grid.width, grid.height);
    }

    context.save();
    context.translate(grid.width / 2, grid.height / 2);
    context.transform(1, grid.slope, 0, 1, 0, 0);

    for (const cell of hoverCells.values()) {
      paintCell(cell, appearance.accent, cell.opacity * 0.24);
    }

    for (const cell of logoCells) {
      const fill =
        displayedProgress === 100
          ? 1
          : Math.max(
              0,
              Math.min(1, (displayedProgress / 100 - cell.fillThreshold) * 12 + 0.65),
            );
      const inkOpacity = Math.min(1, Math.sqrt(cell.coverage) * 1.25);
      paintCell(
        cell,
        fill > 0.1
          ? appearance.accent
          : appearance.theme === 'dark'
            ? '#fafafa'
            : '#27272a',
        (0.1 + fill * 0.9) * inkOpacity,
      );
    }

    context.restore();
    lastPaintedProgress = displayedProgress;
    needsPaint = false;
  };

  const draw = (time: number) => {
    if (!active) {
      return;
    }

    const nextAppearance = options.getAppearance();

    if (nextAppearance !== appearance) {
      const themeChanged = appearance.theme !== nextAppearance.theme;
      appearance = nextAppearance;

      if (themeChanged && background) {
        background = createGridBackground(
          grid,
          canvas.width / grid.width,
          appearance.theme,
        );
      }

      needsPaint = true;
    }

    if (grid.columns !== options.getColumns()) {
      resize();
    }

    const elapsed = Math.min(50, time - previousTime);
    const target = options.getProgress();
    previousTime = time;
    displayedProgress = reducedMotion
      ? target
      : displayedProgress + (target - displayedProgress) * (1 - Math.exp(-elapsed / 95));

    if (Math.abs(displayedProgress - target) < 0.05) {
      displayedProgress = target;
    }

    for (const [key, cell] of hoverCells) {
      const previousOpacity = cell.opacity;
      const targetOpacity = key === pointerKey ? 1 : 0;
      cell.opacity = reducedMotion
        ? targetOpacity
        : cell.opacity + (targetOpacity - cell.opacity) * (1 - Math.exp(-elapsed / 100));

      if (Math.abs(cell.opacity - targetOpacity) < 0.001) {
        cell.opacity = targetOpacity;
      }

      if (previousOpacity !== cell.opacity) {
        needsPaint = true;
      }

      if (cell.opacity === 0 && key !== pointerKey) {
        hoverCells.delete(key);
      }
    }

    // Dense artwork only repaints when progress, hover, geometry, or the mask changes.
    if (needsPaint || displayedProgress !== lastPaintedProgress) {
      paint();
    }

    if (!completed && displayedProgress === 100 && logoCells.length > 0) {
      completed = true;
      options.onComplete();
    }

    frameId = requestAnimationFrame(draw);
  };

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  canvas.addEventListener('pointermove', movePointer);
  canvas.addEventListener('pointerleave', leavePointer);
  resize();
  frameId = requestAnimationFrame(draw);

  return () => {
    active = false;
    cancelAnimationFrame(frameId);
    observer.disconnect();
    canvas.removeEventListener('pointermove', movePointer);
    canvas.removeEventListener('pointerleave', leavePointer);
  };
}
