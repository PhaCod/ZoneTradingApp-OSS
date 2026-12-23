// Code-only density: the number of cells across the unskewed logo.
export const DEFAULT_LOADER_COLUMNS = 88;
export const MIN_LOADER_COLUMNS = 48;
export const MAX_LOADER_COLUMNS = 480;

export function normalizeLoaderColumns(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(MIN_LOADER_COLUMNS, Math.min(MAX_LOADER_COLUMNS, Math.round(value)))
    : DEFAULT_LOADER_COLUMNS;
}
