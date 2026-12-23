import type { Theme } from '../../theme/theme.ts';
import type { Loadable } from '../types.ts';

export interface GridLoaderProps extends Loadable {
  progress: number;
  columns?: number;
  onComplete?: () => void;
  inline?: boolean;
  /** Fills its positioned parent (e.g. one chart frame) instead of the viewport. */
  contained?: boolean;
  /** Surface behind the grid in contained mode (defaults to the theme's). */
  background?: string;
  exiting?: boolean;
}

export interface GridCell {
  column: number;
  row: number;
}

export interface LogoCell extends GridCell {
  fillThreshold: number;
  coverage: number;
}

export interface LogoMask {
  summedArea: Uint32Array;
  size: number;
  centerX: number;
  centerY: number;
}

export interface GridGeometry {
  columns: number;
  width: number;
  height: number;
  cellSize: number;
  slope: number;
  logoSize: number;
}

export interface LogoAnimationOptions {
  getAppearance: () => { accent: string; theme: Theme };
  getProgress: () => number;
  getColumns: () => number;
  onComplete: () => void;
}
