import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { storage as localStorage } from '../../../terminal-storage.ts';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getFibSettings,
  exportFibConfig,
} from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/fibonacci.ts';
import type { DrawingLine } from '../../../../src/features/terminal/pages/trading/constants.ts';
import { DrawingFloatingToolbar } from '../../../../src/features/terminal/pages/trading/drawing-floating-toolbar/DrawingFloatingToolbar.tsx';
import { DrawingSettingsDialog } from '../../../../src/features/terminal/pages/trading/drawing-settings-dialog/DrawingSettingsDialog.tsx';
import {
  getStyleDefaults,
  getTemplates,
} from '../../../../src/features/terminal/pages/trading/drawingStyles.ts';

vi.mock('../../../../src/features/terminal/services/store/store.tsx', () => ({
  useAuthStore: { getState: () => ({ user: { id: 'fib-user' } }) },
}));
const initial: DrawingLine = {
  id: 'test-fib',
  type: 'fibonacci',
  price: 100,
  price2: 200,
  time: 100,
  time2: 200,
  color: '#2196f3',
};

function Harness({ initialDrawing = initial }: { initialDrawing?: DrawingLine }) {
  const [drawing, setDrawing] = useState(initialDrawing);

  return (
    <>
      <DrawingSettingsDialog
        drawing={drawing}
        currentTf="5m"
        onUpdate={setDrawing}
        onRemove={() => {}}
        onClose={() => {}}
      />
      <output data-testid="fib-json">{JSON.stringify(drawing)}</output>
    </>
  );
}

const stored = (): DrawingLine => JSON.parse(screen.getByTestId('fib-json').textContent!);
const number = (label: string, value: string) => {
  const field = screen.getByLabelText(label);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};

describe('Fibonacci editor', () => {
  beforeEach(() => localStorage.clear());

  it.each(['fibonacci', 'fibextension'] as const)(
    'preserves a custom red %s level when the master changes from black to gray',
    async (type) => {
      const user = userEvent.setup();
      render(<Harness initialDrawing={{ ...initial, type }} />);
      await user.click(screen.getByRole('tab', { name: 'Style' }));
      fireEvent.change(screen.getByLabelText('Master Fibonacci color'), {
        target: { value: '#000000' },
      });
      await user.click(
        screen.getByRole('checkbox', { name: 'Use master color as default' }),
      );
      await user.click(screen.getByRole('tab', { name: 'Levels' }));
      expect(screen.getByLabelText('Level 1 color')).toHaveValue('#000000');
      fireEvent.change(screen.getByLabelText('Level 5 color'), {
        target: { value: '#ff0000' },
      });
      expect(stored().fibSettings?.levels[4]).toMatchObject({
        color: '#ff0000',
        colorMode: 'custom',
      });
      await user.click(screen.getByRole('tab', { name: 'Style' }));
      fireEvent.change(screen.getByLabelText('Master Fibonacci color'), {
        target: { value: '#333333' },
      });
      await user.click(screen.getByRole('tab', { name: 'Levels' }));
      expect(screen.getByLabelText('Level 1 color')).toHaveValue('#333333');
      expect(screen.getByLabelText('Level 5 color')).toHaveValue('#ff0000');
      await user.click(screen.getByRole('button', { name: 'Level 5 settings' }));
      await user.click(screen.getByRole('checkbox', { name: 'Level 5 use base color' }));
      expect(screen.getByLabelText('Level 5 color')).toHaveValue('#333333');
    },
  );

  it('gives a three-point extension the same styles, labels, templates and coordinate controls', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initialDrawing={{ ...initial, type: 'fibextension', price3: 150, time3: 300 }}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Fib Extension' })).toBeVisible();
    number('Level 5 width', '2.5');
    await user.click(screen.getByRole('tab', { name: 'Coordinates' }));
    number('Anchor 3 price', '160');
    number('Anchor 3 Unix time', '330');
    expect(stored()).toMatchObject({
      price3: 160,
      time3: 330,
      price: 100,
      price2: 200,
      time: 100,
      time2: 200,
    });
    await user.click(screen.getByRole('tab', { name: 'Style' }));
    await user.click(screen.getByRole('button', { name: /(?:^| )Band style$/ }));
    await user.click(screen.getByRole('option', { name: 'gradient' }));
    await user.click(screen.getByRole('tab', { name: 'Labels' }));
    await user.click(screen.getByRole('checkbox', { name: 'Label background' }));
    await user.click(screen.getByRole('button', { name: 'Set as default' }));
    expect(getStyleDefaults().fibextension?.fibSettings).toMatchObject({
      fillStyle: 'gradient',
      labelBackground: true,
    });
    expect(getStyleDefaults().fibextension).not.toHaveProperty('price3');
    await user.click(screen.getByRole('tab', { name: 'Presets' }));
    await user.click(screen.getByRole('button', { name: 'Export JSON' }));
    const json = JSON.parse(
      (screen.getByLabelText('Fibonacci configuration JSON') as HTMLTextAreaElement)
        .value,
    );
    expect(json.settings.levels[4].width).toBe(2.5);
    await user.click(screen.getByRole('button', { name: 'Import JSON' }));
    expect(stored()).toMatchObject({ price3: 160, time3: 330, type: 'fibextension' });
  });

  it('keeps old extension anchors unchanged until explicitly enabling three-point projection', async () => {
    const user = userEvent.setup();
    render(<Harness initialDrawing={{ ...initial, type: 'fibextension' }} />);
    await user.click(screen.getByRole('tab', { name: 'Coordinates' }));
    expect(screen.queryByLabelText('Anchor 3 price')).not.toBeInTheDocument();
    expect(stored().price3).toBeUndefined();
    await user.click(screen.getByRole('button', { name: 'Enable 3-point extension' }));
    expect(screen.getByLabelText('Anchor 3 price')).toHaveValue(200);
    expect(stored()).toMatchObject({
      price: 100,
      price2: 200,
      price3: 200,
      time: 100,
      time2: 200,
      time3: 4700,
    });
  });

  it('edits individual level strokes, text, band gradients and visibility without changing anchors', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByRole('dialog', { name: 'Fib Retracement' })).toBeVisible();
    number('Level 5 width', '2.5');
    await user.type(screen.getByLabelText('Level 5 text'), 'Golden pocket');
    await user.click(screen.getByRole('button', { name: /(?:^| )Level 5 line style$/ }));
    await user.click(screen.getByRole('option', { name: 'dash-dot' }));
    await user.click(screen.getByRole('button', { name: 'Level 5 settings' }));
    number('Level 5 opacity', '45');
    number('Level 5 band opacity', '25');
    fireEvent.change(screen.getByLabelText('Level 5 band color'), {
      target: { value: '#123456' },
    });
    await user.click(screen.getByRole('button', { name: /(?:^| )Level 5 band style$/ }));
    await user.click(screen.getByRole('option', { name: 'gradient' }));
    await user.click(screen.getByRole('checkbox', { name: 'Level 1 enabled' }));
    expect(stored().fibSettings?.levels[4]).toMatchObject({
      value: 0.618,
      width: 2.5,
      lineStyle: 'dash-dot',
      text: 'Golden pocket',
      opacity: 0.45,
      fillOpacity: 0.25,
      fillColor: '#123456',
      fillStyle: 'gradient',
    });
    expect(stored().fibSettings?.levels[0]?.enabled).toBe(false);
    expect(stored()).toMatchObject({
      id: initial.id,
      time: 100,
      time2: 200,
      price: 100,
      price2: 200,
    });
    await user.click(
      screen.getByRole('button', { name: 'Reset overrides to master style' }),
    );
    expect(stored().fibSettings?.levels[4]).not.toHaveProperty('width');
    expect(stored().fibSettings?.levels[4]?.text).toBe('Golden pocket');
  });

  it('edits calculation, live extensions, label templates and explicit timeframe visibility', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('tab', { name: 'Style' }));
    await user.click(screen.getByRole('checkbox', { name: 'Reverse levels' }));
    await user.click(screen.getByRole('checkbox', { name: 'Extend right' }));
    await user.click(screen.getByRole('checkbox', { name: 'Follow current bar' }));
    expect(screen.getByRole('checkbox', { name: 'Extend right' })).not.toBeChecked();
    number('Fibonacci extension bars', '23');
    await user.click(
      screen.getByRole('button', { name: /(?:^| )Fibonacci calculation$/ }),
    );
    await user.click(screen.getByRole('option', { name: 'log' }));
    await user.click(screen.getByRole('tab', { name: 'Labels' }));
    fireEvent.change(screen.getByLabelText('Custom Fibonacci label format'), {
      target: { value: '{text}\n{percent} | {price}' },
    });
    await user.click(screen.getByRole('checkbox', { name: 'Label background' }));
    await user.click(screen.getByRole('tab', { name: 'Visibility' }));
    await user.click(screen.getByRole('checkbox', { name: 'All timeframes' }));
    await user.click(screen.getByRole('checkbox', { name: '5m' }));
    expect(stored().fibSettings).toMatchObject({
      reverse: true,
      scale: 'log',
      extendRight: false,
      extendFromCurrent: true,
      extendBars: 23,
      labelFormat: '{text}\n{percent} | {price}',
      labelBackground: true,
      restrictTimeframes: true,
      timeframes: [],
    });
    await user.click(screen.getByRole('checkbox', { name: '1h' }));
    expect(stored().fibSettings?.timeframes).toEqual(['1h']);
  });

  it('validates bulk entry, supports 64 levels, and lets users add, duplicate and remove rows', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    fireEvent.change(screen.getByLabelText('Bulk Fibonacci ratios'), {
      target: { value: '0, broken, 1' },
    });
    await user.click(screen.getByRole('button', { name: 'Replace ratios' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Every ratio must be a number');
    expect(stored().fibSettings).toBeUndefined();
    fireEvent.change(screen.getByLabelText('Bulk Fibonacci ratios'), {
      target: { value: Array.from({ length: 64 }, (_, i) => String(i / 32)).join(',') },
    });
    await user.click(screen.getByRole('button', { name: 'Replace ratios' }));
    expect(stored().fibSettings?.levels).toHaveLength(64);
    await user.click(screen.getByRole('button', { name: 'Duplicate level 1' }));
    expect(stored().fibSettings?.levels).toHaveLength(65);
    await user.click(screen.getByRole('button', { name: 'Delete level 1' }));
    await user.click(screen.getByRole('button', { name: 'Add level' }));
    expect(stored().fibSettings?.levels).toHaveLength(65);
    expect(new Set(stored().fibSettings?.levels.map((l) => l.id)).size).toBe(65);
  }, 15000);

  it('applies presets, saves deep style templates/defaults and imports only configuration', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('tab', { name: 'Presets' }));
    await user.click(screen.getByRole('button', { name: 'Apply Golden pocket preset' }));
    expect(
      stored()
        .fibSettings?.levels.filter((l) => l.fillVisible)
        .map((l) => l.value),
    ).toEqual([0.618]);
    await user.type(screen.getByLabelText('Fibonacci template name'), 'My golden zone');
    await user.click(screen.getByRole('button', { name: 'Save style' }));
    await user.click(screen.getByRole('button', { name: 'Set as default' }));
    expect(getTemplates()[0]?.style.fibSettings?.levels[3]?.text).toBe('Golden pocket');
    expect(getStyleDefaults().fibonacci?.fibSettings?.levels[3]?.text).toBe(
      'Golden pocket',
    );
    await user.click(screen.getByRole('button', { name: 'Export JSON' }));
    const exported = JSON.parse(
      (screen.getByLabelText('Fibonacci configuration JSON') as HTMLTextAreaElement)
        .value,
    );
    expect(exported.settings.levels[3].text).toBe('Golden pocket');
    const incoming = {
      ...initial,
      color: '#112233',
      fibSettings: {
        ...getFibSettings(initial),
        reverse: true,
        fillStyle: 'gradient' as const,
      },
    };
    fireEvent.change(screen.getByLabelText('Fibonacci configuration JSON'), {
      target: { value: exportFibConfig(incoming) },
    });
    await user.click(screen.getByRole('button', { name: 'Import JSON' }));
    expect(stored()).toMatchObject({
      color: '#112233',
      fibSettings: { reverse: true, fillStyle: 'gradient' },
      price: 100,
      price2: 200,
      time: 100,
      time2: 200,
    });
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(stored().fibSettings?.levels[3]?.text).toBe('Golden pocket');
  });
});

function FloatingHarness() {
  const settings = getFibSettings(initial);
  settings.singleColor = false;
  settings.levels[4] = { ...settings.levels[4]!, color: '#ff0000', colorMode: 'custom' };
  const [drawing, setDrawing] = useState<DrawingLine>({
    ...initial,
    fibSettings: settings,
  });

  return (
    <>
      <DrawingFloatingToolbar
        drawing={drawing}
        onUpdate={setDrawing}
        onClone={() => {}}
        onRemove={() => {}}
        onOpenSettings={() => {}}
      />
      <output data-testid="fib-json">{JSON.stringify(drawing)}</output>
    </>
  );
}

it('does not switch to one-color mode or change custom colors when using the floating palette', async () => {
  const user = userEvent.setup();
  render(<FloatingHarness />);
  await user.click(screen.getByRole('button', { name: 'Drawing color palette' }));
  fireEvent.change(screen.getByLabelText('Custom drawing color'), {
    target: { value: '#000000' },
  });
  expect(stored().color).toBe('#000000');
  expect(stored().fibSettings).toMatchObject({
    singleColor: false,
    levels: expect.arrayContaining([
      expect.objectContaining({ color: '#ff0000', colorMode: 'custom' }),
    ]),
  });
});
