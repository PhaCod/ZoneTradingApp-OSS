import type * as MockModule0 from '../../../../src/features/terminal/pages/trading/drawingStyles.ts';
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
    ...(await importOriginal<typeof MockModule0>()),
    getTemplates: () => [],
    saveTemplate: vi.fn(),
    setTypeDefault: vi.fn(),
  }),
);
const initial: DrawingLine = {
  id: 'test',
  type: 'trendline',
  price: 100,
  price2: 105,
  time: 100,
  time2: 200,
  color: '#ff0000',
  extendRight: true,
};

function Harness() {
  const [drawing, setDrawing] = useState(initial);

  return (
    <>
      <DrawingSettingsDialog
        drawing={drawing}
        currentTf="5m"
        onUpdate={setDrawing}
        onRemove={() => {}}
        onClose={() => {}}
      />
      <output>{JSON.stringify(drawing)}</output>
    </>
  );
}

describe('trendline editor', () => {
  beforeEach(() => localStorage.clear());
  it('exposes pattern labels and neckline settings for Head and Shoulders', async () => {
    const user = userEvent.setup();
    const update = vi.fn();
    render(
      <DrawingSettingsDialog
        drawing={{ ...initial, type: 'path', pathPattern: 'head-and-shoulders' }}
        currentTf="5m"
        onUpdate={update}
        onRemove={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByRole('tab', { name: 'Text' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.click(screen.getByRole('tab', { name: 'Style' }));
    await user.click(screen.getByRole('checkbox', { name: 'Show neckline' }));
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({ pathPattern: 'head-and-shoulders', showNeckline: false }),
    );
    await user.click(screen.getByRole('checkbox', { name: 'Show pattern labels' }));
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({ showPatternLabels: false }),
    );
  });
  it("edits an Elliott path's precise line width from Style", async () => {
    const user = userEvent.setup();
    const update = vi.fn();
    render(
      <DrawingSettingsDialog
        drawing={{ ...initial, type: 'path', elliottPattern: 'impulse' }}
        currentTf="5m"
        onUpdate={update}
        onRemove={() => {}}
        onClose={() => {}}
      />,
    );
    await user.click(screen.getByRole('tab', { name: 'Style' }));
    const width = screen.getByRole('textbox', { name: 'Drawing line width' });
    fireEvent.change(width, { target: { value: '3.25' } });
    fireEvent.blur(width);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'path',
        elliottPattern: 'impulse',
        width: 3.25,
        time: 100,
        time2: 200,
      }),
    );
  });
  it.each([
    'trendline',
    'horizontal',
    'vertical',
    'channel',
    'arrow',
    'rectangle',
    'path',
  ] as const)(
    'defaults %s settings to Text and honors an explicit Style request',
    (type) => {
      const props = {
        drawing: { ...initial, type },
        currentTf: '5m',
        onUpdate: vi.fn(),
        onRemove: vi.fn(),
        onClose: vi.fn(),
      };
      const view = render(<DrawingSettingsDialog {...props} />);
      expect(screen.getByRole('tab', { name: 'Text' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      view.unmount();
      render(
        <DrawingSettingsDialog
          {...props}
          initialTab="Style"
        />,
      );
      expect(screen.getByRole('tab', { name: 'Style' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    },
  );
  it('edits stroke and rich text separately and enables following with 15 bars', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByRole('tab', { name: 'Text' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.click(screen.getByRole('tab', { name: 'Style' }));
    await user.click(screen.getByRole('checkbox', { name: 'Extend from current bar' }));
    expect(screen.getByLabelText('Extend bars')).toHaveValue(15);
    expect(screen.getByRole('checkbox', { name: 'Right' })).not.toBeChecked();
    fireEvent.change(screen.getByLabelText('Drawing line color'), {
      target: { value: '#00ff00' },
    });
    const width = screen.getByLabelText('Drawing line width');
    fireEvent.change(width, { target: { value: '0.01' } });
    fireEvent.blur(width);
    await user.click(screen.getByRole('button', { name: 'dash-dot' }));
    await user.click(screen.getByRole('tab', { name: 'Text' }));
    await user.type(screen.getByLabelText('Drawing text'), 'Session low\nTarget');
    fireEvent.change(screen.getByLabelText('Drawing text color'), {
      target: { value: '#0000ff' },
    });
    const size = screen.getByLabelText('Drawing font size');
    fireEvent.change(size, { target: { value: '9.5' } });
    fireEvent.blur(size);
    await user.click(screen.getByRole('button', { name: 'Bold' }));
    const rotate = screen.getByRole('checkbox', { name: 'Rotate text along line' });
    expect(rotate).toBeChecked();
    await user.click(rotate);
    expect(rotate).not.toBeChecked();
    await user.click(rotate);
    await user.click(screen.getByRole('button', { name: /(?:^| )Text position$/ }));
    await user.click(screen.getByRole('option', { name: 'below' }));
    const saved = JSON.parse(screen.getByRole('status', { hidden: true }).textContent!);
    expect(saved).toMatchObject({
      color: '#00ff00',
      textColor: '#0000ff',
      width: 0.01,
      lineStyle: 'dash-dot',
      text: 'Session low\nTarget',
      fontSize: 9.5,
      bold: true,
      textAlongLine: true,
      textPosition: 'below',
      extendFromCurrent: true,
      extendBars: 15,
      extendRight: false,
    });
    await user.click(screen.getByRole('tab', { name: 'Style' }));
    expect(screen.getByLabelText('Drawing line width')).toHaveValue(0.01);
  });
});
