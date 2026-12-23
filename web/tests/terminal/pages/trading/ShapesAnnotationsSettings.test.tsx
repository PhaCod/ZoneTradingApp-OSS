import type * as StylesModule from '../../../../src/features/terminal/pages/trading/drawingStyles.ts';
import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { storage as localStorage } from '../../../terminal-storage.ts';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DrawingLine } from '../../../../src/features/terminal/pages/trading/constants.ts';
import { DrawingSettingsDialog } from '../../../../src/features/terminal/pages/trading/drawing-settings-dialog/DrawingSettingsDialog.tsx';

vi.mock(
  '../../../../src/features/terminal/pages/trading/drawingStyles.ts',
  async (importOriginal) => ({
    ...(await importOriginal<typeof StylesModule>()),
    getTemplates: () => [],
    saveTemplate: vi.fn(),
    setTypeDefault: vi.fn(),
  }),
);

let latest: DrawingLine;

function Harness({ initial }: { initial: DrawingLine }) {
  const [drawing, setDrawing] = useState(initial);

  return (
    <DrawingSettingsDialog
      drawing={drawing}
      currentTf="5m"
      onUpdate={(next) => {
        latest = next;
        setDrawing(next);
      }}
      onRemove={() => {}}
      onClose={() => {}}
    />
  );
}

const base = {
  price: 100,
  price2: 110,
  price3: 95,
  time: 1_700_000_000,
  time2: 1_700_003_600,
  time3: 1_700_001_800,
  width: 1.5,
  createdTf: '5m',
};

describe('shapes and annotations settings dialog', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('edits rotated rectangle style options and shape text alignment', async () => {
    const user = userEvent.setup();
    const initial: DrawingLine = {
      ...base,
      id: 'r',
      type: 'rotated-rectangle',
      color: '#9c27b0',
      fillOpacity: 0.14,
    };
    latest = initial;
    render(<Harness initial={initial} />);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toContain('Text');
    await user.click(screen.getByLabelText('Show background'));
    expect(latest.toolOptions).toEqual({ background: false });
    await user.click(screen.getByLabelText('Extend right'));
    expect(latest.toolOptions).toEqual({ background: false, extendRight: true });

    await user.click(screen.getByRole('tab', { name: 'Text' }));
    fireEvent.change(screen.getByLabelText('Drawing text'), {
      target: { value: 'Zone' },
    });
    expect(latest.text).toBe('Zone');
    expect(screen.getByText('Vertical alignment')).toBeTruthy();
    expect(screen.getByText('Horizontal alignment')).toBeTruthy();
    await user.click(screen.getByLabelText('Wrap text'));
    expect(latest.toolOptions).toMatchObject({ wrap: true });
  });

  it('shows border and wrap options for comments without the line row', async () => {
    const user = userEvent.setup();
    const initial: DrawingLine = {
      ...base,
      id: 'n',
      type: 'comment',
      color: '#2962ff',
      text: 'Note',
    };
    latest = initial;
    render(<Harness initial={initial} />);
    expect(screen.queryByLabelText('Drawing line width')).toBeNull();
    expect(screen.getByLabelText('Drawing fill color')).toBeTruthy();
    expect(screen.getByText('Label box')).toBeTruthy();
    expect(screen.getByText('Border')).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: 'Text' }));
    expect(screen.queryByLabelText('Max width (px)')).toBeNull();
    await user.click(screen.getByLabelText('Wrap text'));
    expect(screen.getByLabelText('Max width (px)')).toBeTruthy();
  });

  it('shows the colours old label drawings actually render', async () => {
    const user = userEvent.setup();
    const comment: DrawingLine = {
      ...base,
      id: 'c',
      type: 'comment',
      color: '#123456',
      text: 'Old',
    };
    latest = comment;
    const { unmount } = render(<Harness initial={comment} />);
    const value = (label: string | RegExp) =>
      (screen.getByLabelText(label) as HTMLInputElement).value;
    expect(value('Drawing fill color')).toBe('#ffffff');
    expect(value(/^Border.*Color$/)).toBe('#123456');
    await user.click(screen.getByRole('tab', { name: 'Text' }));
    expect(value('Drawing text color')).toBe('#131722');
    unmount();

    for (const type of ['callout', 'price-label', 'signpost'] as const) {
      const old: DrawingLine = { ...base, id: type, type, color: '#123456' };
      latest = old;
      const view = render(<Harness initial={old} />);
      await user.click(screen.getByRole('tab', { name: 'Text' }));
      expect(value('Drawing text color'), type).toBe('#ffffff');
      view.unmount();
    }
    const plain: DrawingLine = {
      ...base,
      id: 's',
      type: 'signpost',
      color: '#123456',
      toolOptions: { plate: false },
    };
    render(<Harness initial={plain} />);
    await user.click(screen.getByRole('tab', { name: 'Text' }));
    expect(value('Drawing text color')).toBe('#123456');
  });
});
