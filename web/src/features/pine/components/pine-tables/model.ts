import type { JsonObject } from '../../../../shared/types/json.ts';

/** A Pine `table` object as the runtime outputs it. */
export interface PineTableCell {
  c: number;
  r: number;
  text: string;
  width: number;
  height: number;
  textcolor: string | null;
  halign: string;
  valign: string;
  size: string | number;
  bgcolor: string | null;
  tooltip?: string;
  fontfamily: string;
  formatting: string;
}

export interface PineTableObject {
  id?: number;
  fo?: boolean;
  position: string;
  cols: number;
  rows: number;
  bgcolor: string | null;
  framecolor: string | null;
  framewidth: number;
  bordercolor: string | null;
  borderwidth: number;
  cells: PineTableCell[];
  merges: { c0: number; r0: number; c1: number; r1: number }[];
}

export interface PineTableGridCell {
  cell: PineTableCell | null;
  column: number;
  colSpan: number;
  rowSpan: number;
}

/** Saved user placement of one table, normalized like Volume Watch. */
export interface PineTablePlacement {
  floatingPosition?: { x: number; y: number };
  floatingSize?: { width: number; height: number };
}

/** Instance extension holding user placements keyed by {@link pineTableKey}. */
export const PINE_TABLES_EXTENSION = 'pineTables';

/** Transparent colors (alpha 00) are not painted. */
export const visibleColor = (color: string | null | undefined): color is string =>
  typeof color === 'string' && !!color && !/^#[0-9a-f]{6}00$/i.test(color);

/**
 * Stable key of each table: Pine ids change whenever a script recreates its
 * table, so the key is the position plus its order among tables there.
 */
export function pineTableKeys(tables: readonly PineTableObject[]): string[] {
  const seen = new Map<string, number>();

  return tables.map((table) => {
    const position = normalizePosition(table.position);
    const index = seen.get(position) ?? 0;
    seen.set(position, index + 1);

    return `${position}:${index}`;
  });
}

export function normalizePosition(position: string): string {
  const value = String(position).replace(/^position\./, '');

  return /^(top|middle|bottom)_(left|center|right)$/.test(value) ? value : 'top_right';
}

export const normalizeAlign = (value: string, fallback: string) =>
  String(value || fallback).replace(/^(text\.)?align_/, '');

/** Rows of cells with merges applied; covered positions are omitted. */
export function pineTableGrid(table: PineTableObject): PineTableGridCell[][] {
  const columns = Math.max(0, Math.min(100, Math.floor(table.cols)));
  const rows = Math.max(0, Math.min(500, Math.floor(table.rows)));
  const covered = new Set<string>();
  const spans = new Map<string, { columns: number; rows: number }>();
  for (const merge of table.merges) {
    const c0 = Math.max(0, Math.min(merge.c0, merge.c1));
    const r0 = Math.max(0, Math.min(merge.r0, merge.r1));
    const c1 = Math.min(columns - 1, Math.max(merge.c0, merge.c1));
    const r1 = Math.min(rows - 1, Math.max(merge.r0, merge.r1));
    if (c1 < c0 || r1 < r0 || covered.has(`${c0}:${r0}`)) {
      continue;
    }
    spans.set(`${c0}:${r0}`, { columns: c1 - c0 + 1, rows: r1 - r0 + 1 });
    for (let c = c0; c <= c1; c++) {
      for (let r = r0; r <= r1; r++) {
        if (c !== c0 || r !== r0) {
          covered.add(`${c}:${r}`);
        }
      }
    }
  }
  const cells = new Map(table.cells.map((cell) => [`${cell.c}:${cell.r}`, cell]));

  return Array.from({ length: rows }, (_, r) =>
    Array.from({ length: columns }, (_, c) => c)
      .filter((c) => !covered.has(`${c}:${r}`))
      .map((c) => {
        const span = spans.get(`${c}:${r}`) ?? { columns: 1, rows: 1 };

        return {
          cell: cells.get(`${c}:${r}`) ?? null,
          column: c,
          colSpan: span.columns,
          rowSpan: span.rows,
        };
      }),
  );
}

export function readPlacements(
  extensions: JsonObject | undefined,
): Record<string, PineTablePlacement> {
  const value = extensions?.[PINE_TABLES_EXTENSION];

  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, PineTablePlacement>)
    : {};
}

/** Extensions with `key` placed (or reset to the script's corner when `null`). */
export function withPlacement(
  extensions: JsonObject | undefined,
  key: string,
  placement: PineTablePlacement | null,
): JsonObject {
  const next = { ...readPlacements(extensions) };
  if (placement) {
    next[key] = { ...next[key], ...placement };
  } else {
    delete next[key];
  }

  return { ...extensions, [PINE_TABLES_EXTENSION]: next as unknown as JsonObject };
}
