import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';

import { describe, expect, it, vi } from 'vitest';
import { DrawingFloatingToolbar } from '../../../../src/features/terminal/pages/trading/drawing-floating-toolbar/DrawingFloatingToolbar.tsx';
import { DrawingNumber } from '../../../../src/features/terminal/pages/trading/drawing-number-input/DrawingNumberInput.tsx';
import {
  TIMEFRAMES,
  type DrawingLine,
  type DrawingType,
} from '../../../../src/features/terminal/pages/trading/constants.ts';
import { drawingProjection } from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawingProjection.ts';
import {
  drawingVisibleOnTimeframe,
  timeframesAtOrBelow,
} from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawingVisibility.ts';
import { getFibSettings } from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/fibonacci.ts';
import { getPositionSettings } from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/positionSettings.ts';
import { getRectangleSettings } from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/rectangleSettings.ts';

vi.mock('../../../../src/features/terminal/services/store/store.tsx', () => ({
  useAuthStore: { getState: () => ({ user: { id: 'quick-controls' } }) },
}));
const initial: DrawingLine = {
  id: 'test',
  type: 'trendline',
  color: '#ff0000',
  time: 100,
  time2: 200,
  price: 100,
  price2: 120,
  stopPrice: 90,
  targetPrice: 130,
  text: 'NWOG',
  extendFromCurrent: true,
  extendBars: 15,
};
const types: DrawingType[] = [
  'trendline',
  'horizontal',
  'vertical',
  'channel',
  'rectangle',
  'ellipse',
  'triangle',
  'arrow',
  'path',
  'text',
  'note',
  'price-note',
  'fibonacci',
  'fibextension',
  'position',
];
const state = () => JSON.parse(screen.getByTestId('drawing').textContent!) as DrawingLine;

function Harness({
  drawing = initial,
  saved = () => {},
}: {
  drawing?: DrawingLine;
  saved?: (d: DrawingLine) => void;
}) {
  const [current, update] = useState(drawing);
  const [selected, select] = useState(true);

  return (
    <>
      {selected && (
        <DrawingFloatingToolbar
          drawing={current}
          onUpdate={(next) => {
            update(next);
            saved(next);
          }}
          onClone={() => {}}
          onRemove={() => select(false)}
          onOpenSettings={() => {}}
        />
      )}
      <button onPointerDown={() => select(false)}>Chart</button>
      <pre data-testid="drawing">{JSON.stringify(current)}</pre>
    </>
  );
}

async function choose(label: string, option: string) {
  const user = userEvent.setup();
  if (label === 'Quick text alignment' || label === 'Quick text position') {
    await user.click(
      within(screen.getByRole('group', { name: label })).getByRole('button', {
        name: option,
      }),
    );

    return;
  }
  await user.click(screen.getByRole('button', { name: new RegExp(label + '$') }));
  await user.click(screen.getByRole('option', { name: option }));
}

describe('drawing quick settings', () => {
  it('edits Head and Shoulders width and text offsets while preserving its anchors', async () => {
    const user = userEvent.setup();
    const pathPoints = Array.from({ length: 7 }, (_, index) => ({
      time: 100 + index * 60,
      price: 100 + (index % 2) * 10,
    }));
    render(
      <Harness
        drawing={{
          ...initial,
          type: 'path',
          pathPattern: 'head-and-shoulders',
          pathPoints,
        }}
      />,
    );
    const width = screen.getByRole('textbox', { name: 'Drawing line width' });
    await user.click(width);
    fireEvent.change(width, { target: { value: '3.25' } });
    await user.click(
      screen.getByRole('textbox', { name: 'Pattern text horizontal offset' }),
    );
    expect(state().width).toBe(3.25);
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Pattern text horizontal offset' }),
      { target: { value: '12' } },
    );
    await user.click(
      screen.getByRole('textbox', { name: 'Pattern text vertical offset' }),
    );
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Pattern text vertical offset' }),
      { target: { value: '-8' } },
    );
    await user.click(screen.getByRole('button', { name: 'Chart' }));
    expect(state()).toMatchObject({
      pathPattern: 'head-and-shoulders',
      pathPoints,
      width: 3.25,
      textOffsetX: 12,
      textOffsetY: -8,
    });
  });
  it('edits Elliott line width and label offsets without changing pivots or losing earlier edits', async () => {
    const user = userEvent.setup();
    const pathPoints = [
      { time: 100, price: 100 },
      { time: 200, price: 120 },
      { time: 300, price: 110 },
      { time: 400, price: 130 },
    ];
    render(
      <Harness
        drawing={{ ...initial, type: 'path', elliottPattern: 'correction', pathPoints }}
      />,
    );
    await user.click(screen.getByRole('button', { name: '4px' }));
    expect(state().width).toBe(4);
    const width = screen.getByRole('textbox', { name: 'Drawing line width' });
    await user.click(width);
    fireEvent.change(width, { target: { value: '2,75' } });
    const x = screen.getByRole('textbox', { name: 'Elliott text horizontal offset' });
    await user.click(x);
    expect(state().width).toBe(2.75);
    fireEvent.change(x, { target: { value: '18' } });
    const y = screen.getByRole('textbox', { name: 'Elliott text vertical offset' });
    await user.click(y);
    expect(state().textOffsetX).toBe(18);
    fireEvent.change(y, { target: { value: '-12' } });
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Chart' }));
    expect(state()).toMatchObject({
      width: 2.75,
      textOffsetX: 18,
      textOffsetY: -12,
      elliottPattern: 'correction',
      pathPoints,
    });
  });
  it('can restore automatic above/below pivot labels after changing Elliott text placement', async () => {
    render(<Harness drawing={{ ...initial, type: 'path', elliottPattern: 'impulse' }} />);
    expect(
      within(screen.getByRole('group', { name: 'Quick text position' })).getByRole(
        'button',
        { name: 'Auto' },
      ),
    ).toHaveAttribute('aria-pressed', 'true');
    await choose('Quick text position', 'Below');
    expect(state().textPosition).toBe('below');
    await choose('Quick text position', 'Auto');
    expect(state().textPosition).toBeUndefined();
    expect(state().elliottPattern).toBe('impulse');
  });
  it('uses a plain size field, accepts decimal commas, and shows no TF chevron', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const size = screen.getByRole('textbox', { name: 'Quick text size' });
    await user.click(size);
    fireEvent.change(size, { target: { value: '6,5' } });
    await user.tab();
    expect(state().fontSize).toBe(6.5);
    expect(
      screen
        .getByRole('button', { name: /(?:^| )Quick timeframe visibility$/ })
        .querySelector('svg'),
    ).toBeNull();
    expect(
      within(screen.getByRole('group', { name: 'Quick text alignment' })).getByRole(
        'button',
        { name: 'Center' },
      ),
    ).toHaveAttribute('aria-pressed', 'true');
  });
  it.each(['trendline', 'rectangle', 'fibonacci', 'fibextension', 'position'] as const)(
    'saves %s projection before chart pointerdown unmounts the input',
    async (type) => {
      const saved = vi.fn();
      const user = userEvent.setup();
      const drawing = { ...initial, type };
      if (type === 'fibonacci' || type === 'fibextension') {
        drawing.fibSettings = {
          ...getFibSettings(drawing),
          extendFromCurrent: true,
          extendBars: 15,
        };
      }
      if (type === 'position') {
        drawing.positionSettings = getPositionSettings(drawing);
      }
      render(
        <Harness
          drawing={drawing}
          saved={saved}
        />,
      );
      const input = screen.getByLabelText('Projection bars');
      await user.click(input);
      fireEvent.change(input, { target: { value: '37' } });
      expect(saved).not.toHaveBeenCalled();
      // Pointerdown removes the toolbar before any browser blur/change event.
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Chart' }));
      expect(
        screen.queryByRole('toolbar', { name: 'Drawing quick settings' }),
      ).not.toBeInTheDocument();
      expect(drawingProjection(state()).bars).toBe(37);
      expect(saved).toHaveBeenCalledOnce();
    },
  );
  it('commits on Enter only once, clamps values, and restores an empty draft', async () => {
    const change = vi.fn();
    const user = userEvent.setup();
    render(
      <DrawingNumber
        label="Bars"
        value={15}
        min={0}
        max={5000}
        onChange={change}
      />,
    );
    const input = screen.getByLabelText('Bars');
    await user.click(input);
    fireEvent.change(input, { target: { value: '6000' } });
    await user.keyboard('{Enter}');
    expect(change).toHaveBeenCalledOnce();
    expect(change).toHaveBeenCalledWith(5000);
    await user.click(input);
    fireEvent.change(input, { target: { value: '' } });
    await user.tab();
    expect(input).toHaveValue(15);
    expect(change).toHaveBeenCalledOnce();
  });
  it.each(types)('applies the quick visibility ceiling to %s', async (type) => {
    render(<Harness drawing={{ ...initial, type }} />);
    await choose('Quick timeframe visibility', '15m and below');
    expect(state().visibleTimeframes).toEqual([
      '1s',
      '5s',
      '15s',
      '30s',
      '1m',
      '2m',
      '3m',
      '4m',
      '5m',
      '6m',
      '10m',
      '12m',
      '15m',
    ]);
    for (const tf of TIMEFRAMES) {
      expect(drawingVisibleOnTimeframe(state(), tf)).toBe(
        timeframesAtOrBelow('15m').includes(tf),
      );
    }
    expect(state()).toMatchObject({ time: 100, time2: 200, price: 100, price2: 120 });
    await choose('Quick timeframe visibility', 'All timeframes');
    expect(state().visibleTimeframes).toBeNull();
  });
  it.each(['1s', '1h', '1w'])(
    'includes the ceiling %s itself and every smaller TF',
    async (tf) => {
      render(<Harness />);
      await choose('Quick timeframe visibility', tf + ' and below');
      expect(state().visibleTimeframes).toEqual(
        TIMEFRAMES.slice(0, TIMEFRAMES.indexOf(tf as (typeof TIMEFRAMES)[number]) + 1),
      );
    },
  );
  it('preserves a custom exact subset until a new ceiling is selected', () => {
    const saved = vi.fn();
    render(
      <Harness
        drawing={{ ...initial, visibleTimeframes: ['5m', '1h'] }}
        saved={saved}
      />,
    );
    expect(
      screen.getByRole('button', { name: /(?:^| )Quick timeframe visibility$/ }),
    ).toHaveTextContent('Custom TF');
    expect(saved).not.toHaveBeenCalled();
    expect(state().visibleTimeframes).toEqual(['5m', '1h']);
  });
  it.each([
    'trendline',
    'horizontal',
    'vertical',
    'arrow',
    'channel',
    'ellipse',
    'triangle',
    'path',
  ] as const)('edits %s text directly and leaves anchors intact', async (type) => {
    render(<Harness drawing={{ ...initial, type }} />);
    fireEvent.change(screen.getByLabelText('Quick text color'), {
      target: { value: '#123456' },
    });
    await choose('Quick text alignment', 'Right');
    await choose('Quick text position', 'Middle');
    expect(state()).toMatchObject({
      textColor: '#123456',
      textAlign: 'right',
      textPosition: 'middle',
      text: 'NWOG',
      time: 100,
      price: 100,
      time2: 200,
      price2: 120,
    });
    expect(screen.queryByLabelText(/padding/i)).not.toBeInTheDocument();
  });
  it('uses rectangle placement without replacing CE or fill options', async () => {
    const drawing = { ...initial, type: 'rectangle' as const };
    drawing.rectangleSettings = {
      ...getRectangleSettings(drawing),
      showCenterLine: true,
      showFill: false,
      textPadding: 17,
    };
    render(<Harness drawing={drawing} />);
    await choose('Quick text position', 'Bottom');
    expect(state().rectangleSettings).toMatchObject({
      textPlacement: 'inside',
      textVertical: 'bottom',
      showCenterLine: true,
      showFill: false,
      textPadding: 17,
    });
    await choose('Quick text position', 'Below');
    expect(state().rectangleSettings?.textPlacement).toBe('below');
  });
  it.each(['fibonacci', 'fibextension'] as const)(
    'updates the %s label settings used by its renderer',
    async (type) => {
      render(<Harness drawing={{ ...initial, type }} />);
      await choose('Quick text alignment', 'Outside right');
      await choose('Quick text position', 'Below');
      fireEvent.change(screen.getByLabelText('Quick text size'), {
        target: { value: '18' },
      });
      fireEvent.blur(screen.getByLabelText('Quick text size'));
      expect(state().fibSettings).toMatchObject({
        labelHorizontal: 'outside-right',
        labelVertical: 'below',
        fontSize: 18,
      });
    },
  );
  it.each(['position', 'note', 'price-note', 'text'] as const)(
    'maps %s text color and alignment to its own renderer',
    async (type) => {
      render(<Harness drawing={{ ...initial, type }} />);
      fireEvent.change(screen.getByLabelText('Quick text color'), {
        target: { value: '#123456' },
      });
      await choose('Quick text alignment', 'Right');
      const d = state();
      if (type === 'position') {
        expect(d.positionSettings).toMatchObject({
          textColor: '#123456',
          labelPosition: 'right',
        });
      } else if (type === 'text') {
        expect(d).toMatchObject({ color: '#123456', textAlign: 'right' });
      } else {
        expect(d.noteSettings).toMatchObject({
          textColor: '#123456',
          textAlign: 'right',
        });
      }
      expect(screen.queryByLabelText('Quick text position')).not.toBeInTheDocument();
    },
  );
});
