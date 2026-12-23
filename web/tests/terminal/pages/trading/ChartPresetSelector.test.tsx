import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { render, screen } from '@testing-library/react';

import { describe, expect, it, vi } from 'vitest';
import { ChartPresetSelector } from '../../../../src/features/terminal/pages/trading/chart-preset-selector/ChartPresetSelector.tsx';
import type { SymbolChartPreset } from '../../../../src/features/terminal/services/chartSymbolPresets.ts';

const presets: SymbolChartPreset[] = [
  {
    id: 'xau-one',
    name: 'XAUUSD 1',
    symbol: 'XAUUSD',
    chartType: 'candles',
    indicators: ['EMA'],
    preferences: {},
    indicatorSettings: {},
  },
  {
    id: 'xau-two',
    name: 'XAUUSD 2',
    symbol: 'XAUUSD',
    chartType: 'line',
    indicators: ['RSI'],
    preferences: {},
    indicatorSettings: {},
  },
];

describe('chart preset selector', () => {
  it('uses the chart menu style for switching presets and saving a new one', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onSave = vi.fn();
    render(
      <ChartPresetSelector
        symbol="XAUUSD"
        timeframe="15m"
        presets={presets}
        selectedId="xau-one"
        onSetDefault={vi.fn()}
        onSelect={onSelect}
        onSave={onSave}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Chart preset' });
    expect(trigger).not.toHaveClass('border', 'border-border');
    // The user's compact preset glyph owns its appearance in component CSS.
    const glyph = trigger.querySelector('svg');
    expect(glyph).toHaveClass('chart-preset-trigger-icon');
    expect(glyph).not.toHaveClass('bg-card', 'rounded-full');

    await user.click(trigger);
    await user.click(screen.getByRole('menuitemradio', { name: /XAUUSD 2/ }));
    expect(onSelect).toHaveBeenCalledWith('xau-two');

    await user.click(screen.getByRole('button', { name: 'Chart preset' }));
    await user.click(screen.getByRole('menuitem', { name: /Save current chart as/ }));
    expect(screen.getByRole('dialog', { name: 'Save chart preset' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Preset name' })).toHaveValue('XAUUSD 3');
    fireEvent.change(screen.getByRole('textbox', { name: 'Preset name' }), {
      target: { value: 'XAUUSD Night' },
    });
    await user.click(screen.getByRole('button', { name: 'Save preset' }));
    expect(onSave).toHaveBeenCalledWith('XAUUSD Night');
  });

  it('does not allow duplicate preset names', async () => {
    const user = userEvent.setup();
    render(
      <ChartPresetSelector
        symbol="XAUUSD"
        timeframe="15m"
        presets={presets}
        onSetDefault={() => {}}
        onSelect={() => {}}
        onSave={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Chart preset' }));
    await user.click(screen.getByRole('menuitem', { name: /Save current chart as/ }));
    const input = screen.getByRole('textbox', { name: 'Preset name' });
    fireEvent.change(input, { target: { value: 'xauusd 1' } });

    expect(screen.getByRole('alert')).toHaveTextContent('already exists');
    expect(screen.getByRole('button', { name: 'Save preset' })).toBeDisabled();
  });

  it('offers a timeframe-specific default for the selected preset', async () => {
    const user = userEvent.setup();
    const onSetDefault = vi.fn();
    render(
      <ChartPresetSelector
        symbol="XAUUSD"
        timeframe="1h"
        presets={presets}
        selectedId="xau-two"
        onSelect={() => {}}
        onSetDefault={onSetDefault}
        onSave={() => {}}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Chart preset' }));
    await user.click(
      screen.getByRole('menuitem', { name: 'Set as default for XAUUSD · 1h' }),
    );

    expect(onSetDefault).toHaveBeenCalledWith('xau-two');
  });

  it('keeps the preset-name dialog available while the tablet keyboard is open', async () => {
    const user = userEvent.setup();
    render(
      <ChartPresetSelector
        symbol="XAUUSD"
        timeframe="15m"
        presets={presets}
        onSetDefault={() => {}}
        onSelect={() => {}}
        onSave={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Chart preset' }));
    await user.click(screen.getByRole('menuitem', { name: /Save current chart as/ }));
    const input = screen.getByRole('textbox', { name: 'Preset name' });
    await user.clear(input);
    await user.type(input, 'Tablet preset');

    fireEvent(window, new Event('blur'));
    fireEvent(window, new Event('resize'));

    expect(screen.getByRole('dialog', { name: 'Save chart preset' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Preset name' })).toHaveValue(
      'Tablet preset',
    );
  });
});
