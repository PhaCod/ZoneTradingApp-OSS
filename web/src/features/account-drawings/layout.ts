import type { LayoutDocument } from '../workspaces/types.ts';
import { accountDrawingEntries } from './store.ts';
import { importAccountDrawings } from './sync.ts';
import type { DrawingLine } from './model.ts';

/** Export the drawings actually visible to this account, without mutating a layout. */
export function snapshotAccountDrawings(
  layout: LayoutDocument,
  owner?: string,
): LayoutDocument {
  const snapshot = structuredClone(layout);
  if (!owner) {
    return snapshot;
  }
  const entries = accountDrawingEntries(owner);
  for (const pane of snapshot.panes) {
    const current = entries.find((entry) => entry.symbol === pane.symbol);
    if (current) {
      pane.drawings = structuredClone(current.view);
      pane.drawingSets = { ...pane.drawingSets, [pane.symbol]: pane.drawings };
    }
    for (const symbol of Object.keys(pane.drawingSets ?? {})) {
      const entry = entries.find((item) => item.symbol === symbol);
      if (entry) {
        pane.drawingSets![symbol] = structuredClone(entry.view);
      }
    }
  }

  return snapshot;
}

/** An explicit template/import adds drawings; opening a workspace never replaces them. */
export async function importLayoutDrawings(layout: LayoutDocument, owner: string) {
  const symbols = new Map<string, Map<string, DrawingLine>>();
  for (const pane of layout.panes) {
    for (const [symbol, drawings] of Object.entries({
      ...pane.drawingSets,
      [pane.symbol]: pane.drawings,
    })) {
      const collection = symbols.get(symbol) ?? new Map<string, DrawingLine>();
      for (const drawing of drawings) {
        collection.set(drawing.id, drawing);
      }
      symbols.set(symbol, collection);
    }
  }
  await Promise.all(
    [...symbols.entries()]
      .filter(([, drawings]) => drawings.size)
      .map(([symbol, drawings]) =>
        importAccountDrawings(owner, symbol, [...drawings.values()]),
      ),
  );
}
