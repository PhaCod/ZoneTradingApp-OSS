import type * as MockModule0 from '../../../../src/features/terminal/pages/trading/drawingStyles.ts';
import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';

import { describe, expect, it, vi } from 'vitest';
import { DrawingFloatingToolbar } from '../../../../src/features/terminal/pages/trading/drawing-floating-toolbar/DrawingFloatingToolbar.tsx';
import { DrawingSettingsDialog } from '../../../../src/features/terminal/pages/trading/drawing-settings-dialog/DrawingSettingsDialog.tsx';
import type { DrawingLine } from '../../../../src/features/terminal/pages/trading/constants.ts';

vi.mock(
  '../../../../src/features/terminal/pages/trading/drawingStyles.ts',
  async (importOriginal) => ({
    ...(await importOriginal<typeof MockModule0>()),
    getTemplates: () => [],
    saveTemplate: vi.fn(),
    setTypeDefault: vi.fn(),
    deleteTemplate: vi.fn(),
  }),
);
const initial: DrawingLine = {
  id: 'drawing',
  type: 'position',
  side: 'long',
  time: 100,
  time2: 200,
  price: 100,
  price2: 90,
  stopPrice: 90,
  targetPrice: 120,
  color: '#787b86',
  accountSize: 10000,
};

function Harness({
  drawing = initial,
  floating = false,
}: {
  drawing?: DrawingLine;
  floating?: boolean;
}) {
  const [value, setValue] = useState(drawing);
  const props = { drawing: value, onUpdate: setValue, onRemove: vi.fn() };

  return (
    <>
      {floating ? (
        <DrawingFloatingToolbar
          {...props}
          onClone={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      ) : (
        <DrawingSettingsDialog
          {...props}
          initialTab="Style"
          currentTf="5m"
          onClose={vi.fn()}
        />
      )}
      <pre data-testid="drawing-state">{JSON.stringify(value)}</pre>
    </>
  );
}

const saved = () =>
  JSON.parse(screen.getByTestId('drawing-state').textContent!) as DrawingLine;
const number = (label: string, value: string) => {
  const field = screen.getByLabelText(label);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};

describe('position and rectangle editors', () => {
  it('edits entry and locked brackets, mirrors short direction, and configures live projection', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const field = screen.getByLabelText('Entry price');
    await user.clear(field);
    await user.type(field, '150');
    expect(saved().price).toBe(100);
    await user.tab();
    expect(saved()).toMatchObject({ price: 150, targetPrice: 170, stopPrice: 140 });
    await user.click(screen.getByRole('button', { name: 'Set 3R target' }));
    await user.click(screen.getByRole('checkbox', { name: 'Lock R/R' }));
    number('Stop loss', '145');
    expect(saved().targetPrice).toBe(165);
    await user.click(screen.getByRole('radio', { name: 'Short' }));
    expect(saved()).toMatchObject({ side: 'short', targetPrice: 135, stopPrice: 155 });
    await user.click(screen.getByRole('tab', { name: 'Style' }));
    await user.click(screen.getByRole('checkbox', { name: 'Extend from current bar' }));
    number('Position projection bars', '30');
    expect(saved()).toMatchObject({
      extendFromCurrent: true,
      extendBars: 30,
      time2: 200,
    });
    await user.click(screen.getByRole('checkbox', { name: 'Extend position right' }));
    expect(saved().extendFromCurrent).toBe(false);
    expect(saved().positionSettings?.extendRight).toBe(true);
  });
  it('preserves independent zone colors and opacity, label style, and safe defaults', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('tab', { name: 'Style' }));
    fireEvent.change(screen.getByLabelText('Position profit color'), {
      target: { value: '#ff0000' },
    });
    const label = screen
      .getAllByRole('spinbutton')
      .map((e) => e.getAttribute('aria-label'));
    expect(label).toContain('Position profit opacity');
    number('Position profit opacity', '75');
    expect(saved().positionSettings?.profitOpacity).toBe(0.75);
    expect(saved().profitColor).toBe('#ff0000');
    await user.click(screen.getByRole('tab', { name: 'Labels' }));
    number('Position label padding', '19');
    await user.click(screen.getByRole('button', { name: 'Reset position style' }));
    expect(saved()).toMatchObject({
      price: 100,
      stopPrice: 90,
      targetPrice: 120,
      accountSize: 10000,
      positionSettings: { labelPadding: 6 },
    });
  });
  it('edits rectangle fill, text and extension and resets appearance without erasing text', async () => {
    const user = userEvent.setup();
    render(<Harness drawing={{ ...initial, type: 'rectangle' }} />);
    fireEvent.change(screen.getByLabelText('Rectangle fill color'), {
      target: { value: '#0000ff' },
    });
    number('Rectangle fill opacity', '80');
    await user.click(screen.getByRole('checkbox', { name: 'Extend from current bar' }));
    number('Rectangle projection bars', '21');
    await user.click(screen.getByRole('tab', { name: 'Text' }));
    await user.type(screen.getByLabelText('Rectangle text'), 'Demand\nKeep this note');
    await user.click(screen.getByRole('checkbox', { name: 'Bold rectangle text' }));
    fireEvent.change(screen.getByLabelText('Rectangle text color'), {
      target: { value: '#ffffff' },
    });
    expect(saved()).toMatchObject({
      fillColor: '#0000ff',
      fillOpacity: 0.8,
      extendFromCurrent: true,
      extendBars: 21,
      text: 'Demand\nKeep this note',
      bold: true,
      textColor: '#ffffff',
    });
    await user.click(screen.getByRole('button', { name: 'Reset rectangle style' }));
    expect(saved()).toMatchObject({
      text: 'Demand\nKeep this note',
      time: 100,
      price: 100,
      bold: false,
      fillColor: '#2962ff',
      rectangleSettings: { wrapText: true },
    });
  });
  it.each(['trendline', 'fibonacci', 'fibextension', 'rectangle', 'position'] as const)(
    'toggles current-bar extension from the quick toolbar for %s',
    async (type) => {
      const user = userEvent.setup();
      render(
        <Harness
          floating
          drawing={{ ...initial, type }}
        />,
      );
      const toggle = screen.getByRole('button', { name: 'Extend from current bar' });
      expect(
        screen.getByRole('group', { name: 'Current bar extension' }).textContent,
      ).toBe('');
      expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await user.click(toggle);
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      number('Projection bars', '32');
      expect(
        screen.getByRole('group', { name: 'Current bar extension' }),
      ).not.toHaveTextContent(/Follow bar|\+|bars/);
      const value = saved();
      expect(
        type.startsWith('fib') ? value.fibSettings?.extendBars : value.extendBars,
      ).toBe(32);
      await user.click(toggle);
      expect(toggle).toHaveAttribute('aria-pressed', 'false');
      expect(screen.queryByLabelText('Projection bars')).toBeNull();
      expect(saved()).toMatchObject({ time: 100, time2: 200, price: 100 });
    },
  );
  it('omits live extension for drawing types without that option', () => {
    render(
      <Harness
        floating
        drawing={{ ...initial, type: 'horizontal' }}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Extend from current bar' })).toBeNull();
  });
});
