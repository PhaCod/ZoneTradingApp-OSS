import type * as MockModule0 from '../../../../src/features/terminal/pages/trading/drawingStyles.ts';
import { userEvent } from '../../../hero-interactions.ts';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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

function Harness({ initial }: { initial: DrawingLine }) {
  const [drawing, setDrawing] = useState(initial);

  return (
    <>
      <DrawingSettingsDialog
        drawing={drawing}
        currentTf="5m"
        initialTab="Style"
        onUpdate={setDrawing}
        onRemove={() => {}}
        onClose={() => {}}
      />
      <output data-testid="drawing">{JSON.stringify(drawing)}</output>
    </>
  );
}

const saved = () => JSON.parse(screen.getByTestId('drawing').textContent!) as DrawingLine;

const trend: DrawingLine = {
  id: 'trend',
  type: 'trendline',
  price: 100,
  price2: 105,
  time: 100,
  time2: 200,
  color: '#ff0000',
};

describe('built-in drawing settings', () => {
  it('shows the trend line stats options and stores edits in toolOptions', async () => {
    const user = userEvent.setup();
    render(<Harness initial={trend} />);
    expect(screen.getByRole('heading', { name: 'Stats' })).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Always show stats' }));
    await user.click(screen.getByRole('checkbox', { name: 'Middle point' }));
    expect(saved().toolOptions).toEqual({ alwaysShowStats: true, middlePoint: true });
    await user.click(screen.getByRole('button', { name: 'Reset settings' }));
    expect(saved().toolOptions).toBeUndefined();
  });

  it('edits line end shapes through the existing arrow fields', async () => {
    const user = userEvent.setup();
    render(<Harness initial={trend} />);
    await user.click(screen.getByRole('button', { name: /(?:^| )Right end$/ }));
    await user.click(screen.getByRole('option', { name: 'Arrow' }));
    expect(saved().arrowEnd).toBe(true);
  });

  it('shows the arrow tool head as the default end shape', () => {
    render(<Harness initial={{ ...trend, id: 'arrow', type: 'arrow' }} />);
    expect(screen.getByRole('button', { name: /(?:^| )End$/ })).toHaveTextContent(
      'Arrow',
    );
  });

  it('offers channel middle line, extension and background options', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={{ ...trend, id: 'channel', type: 'channel', price3: 95, time3: 100 }}
      />,
    );
    await user.click(screen.getByRole('checkbox', { name: 'Show background' }));
    await user.click(screen.getByRole('checkbox', { name: 'Extend right' }));
    expect(saved().toolOptions).toMatchObject({
      showBackground: false,
      extendRight: true,
    });
  });

  it('edits fill opacity as a percentage instead of a range slider', () => {
    render(<Harness initial={{ ...trend, id: 'ellipse', type: 'ellipse' }} />);
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.getByLabelText('Drawing fill opacity')).toHaveValue(14);
    expect(screen.getByRole('checkbox', { name: 'Border' })).toBeChecked();
  });

  it('offers wrapping, alignment and font family for text', async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ ...trend, id: 'text', type: 'text', text: 'Hi' }} />);
    await user.click(screen.getByRole('checkbox', { name: 'Word wrap' }));
    expect(screen.getByLabelText('Max width (px)')).toHaveValue(200);
    await user.click(screen.getByRole('button', { name: /(?:^| )Font family$/ }));
    await user.click(screen.getByRole('option', { name: 'Serif' }));
    expect(saved()).toMatchObject({
      fontFamily: 'serif',
      toolOptions: { wordWrap: true },
    });
  });

  it('offers the price display choice and note border width for price notes', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={{
          ...trend,
          id: 'note',
          type: 'price-note',
          noteSettings: { showBorder: true },
        }}
      />,
    );
    expect(screen.getByLabelText('Note border width')).toHaveValue(1);
    await user.click(screen.getByRole('button', { name: /(?:^| )Show price$/ }));
    await user.click(screen.getByRole('option', { name: 'With text' }));
    expect(saved().toolOptions).toEqual({ priceDisplay: 'always' });
  });
});
