import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearAccountDrawingMemory,
  drawingEntry,
  setDrawingView,
} from '../../../src/features/account-drawings/store.ts';
import { snapshotAccountDrawings } from '../../../src/features/account-drawings/layout.ts';
import { createLayout } from '../../../src/features/workspaces/model.ts';

beforeEach(() => {
  localStorage.clear();
  clearAccountDrawingMemory();
});

describe('account drawing snapshots for templates', () => {
  it('exports the account drawing set rather than a stale workspace snapshot', () => {
    const layout = createLayout();
    const pane = layout.panes[0]!;
    pane.drawings = [{ id: 'stale', type: 'horizontal', price: 1, color: '#123456' }];
    const entry = drawingEntry('account', pane.symbol);
    const actual = {
      id: 'actual',
      type: 'horizontal' as const,
      price: 2,
      color: '#abcdef',
    };
    setDrawingView(entry, [actual]);
    const snapshot = snapshotAccountDrawings(layout, 'account');
    expect(snapshot.panes[0]?.drawings).toEqual([actual]);
    expect(layout.panes[0]?.drawings[0]?.id).toBe('stale');
    expect(snapshot.panes[0]?.drawingSets?.[pane.symbol]).toEqual([actual]);
  });
  it('does not export another account drawings or change guest template semantics', () => {
    const layout = createLayout();
    setDrawingView(drawingEntry('private', layout.panes[0]!.symbol), [
      { id: 'private', type: 'horizontal', price: 2, color: '#123456' },
    ]);
    expect(snapshotAccountDrawings(layout, 'other').panes[0]?.drawings).toEqual([]);
    expect(snapshotAccountDrawings(layout).panes[0]?.drawings).toEqual([]);
  });
});
