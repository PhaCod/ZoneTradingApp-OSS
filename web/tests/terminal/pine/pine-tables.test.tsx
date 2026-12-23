import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PineTables } from '../../../src/features/pine/components/pine-tables/PineTables.tsx';

import {
  pineTableGrid,
  pineTableKeys,
  readPlacements,
  withPlacement,
  type PineTableObject,
} from '../../../src/features/pine/components/pine-tables/model.ts';

const cell = (c: number, r: number, text: string) => ({
  c,
  r,
  text,
  width: 0,
  height: 0,
  textcolor: '#ffffff',
  halign: 'center',
  valign: 'center',
  size: 'normal',
  bgcolor: null,
  fontfamily: 'default',
  formatting: 'none',
});

const table = (
  position: string,
  extra: Partial<PineTableObject> = {},
): PineTableObject => ({
  position,
  cols: 2,
  rows: 2,
  bgcolor: null,
  framecolor: null,
  framewidth: 0,
  bordercolor: null,
  borderwidth: 0,
  cells: [cell(0, 0, 'A'), cell(1, 0, 'B'), cell(0, 1, 'Merged')],
  merges: [],
  ...extra,
});

describe('Pine table panels', () => {
  it('draws nothing for a table no cell was set on, like TradingView', () => {
    const { container } = render(
      <PineTables
        tables={[
          table('top_center', { cols: 1, rows: 1, bgcolor: '#ffffff', cells: [] }),
          table('top_right'),
        ]}
        placements={{}}
        onPlace={() => undefined}
        title="Script"
        insets={{ right: 0, bottom: 0 }}
      />,
    );
    expect(container.querySelectorAll('table')).toHaveLength(1);
  });

  it('keys tables by position and order, not by runtime id', () => {
    expect(
      pineTableKeys([
        table('top_right', { id: 9 }),
        table('bottom_left'),
        table('top_right', { id: 3 }),
        table('nonsense'),
      ]),
    ).toEqual(['top_right:0', 'bottom_left:0', 'top_right:1', 'top_right:2']);
  });

  it('applies merges as spans and omits covered cells', () => {
    const grid = pineTableGrid(
      table('top_right', { merges: [{ c0: 1, r0: 1, c1: 0, r1: 1 }] }),
    );

    expect(grid).toHaveLength(2);
    expect(grid[0]!.map((entry) => entry.cell?.text)).toEqual(['A', 'B']);
    expect(grid[1]).toHaveLength(1);
    expect(grid[1]![0]).toMatchObject({ colSpan: 2, rowSpan: 1, column: 0 });
    expect(grid[1]![0]!.cell?.text).toBe('Merged');
  });

  it('saves placements beside other extensions and resets one table', () => {
    const extensions = { pine: { source: 'x' } };
    const placed = withPlacement(extensions, 'top_right:0', {
      floatingPosition: { x: 0.5, y: 0.25 },
    });
    const sized = withPlacement(placed, 'top_right:0', {
      floatingSize: { width: 200, height: 80 },
    });

    expect(sized.pine).toEqual({ source: 'x' });
    expect(readPlacements(sized)['top_right:0']).toEqual({
      floatingPosition: { x: 0.5, y: 0.25 },
      floatingSize: { width: 200, height: 80 },
    });
    expect(readPlacements(withPlacement(sized, 'top_right:0', null))).toEqual({});
  });
});
