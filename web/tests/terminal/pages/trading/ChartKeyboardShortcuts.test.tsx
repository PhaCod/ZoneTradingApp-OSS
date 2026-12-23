import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { act, render, screen, waitFor } from '@testing-library/react';

import { describe, expect, it, vi } from 'vitest';
import { ChartKeyboardShortcuts } from '../../../../src/features/terminal/pages/trading/chart-keyboard-shortcuts/ChartKeyboardShortcuts.tsx';
import { parseTimeframeInput } from '../../../../src/features/terminal/pages/trading/timeframeInput.ts';
import { getCandleBucketTime } from '../../../../src/features/terminal/pages/trading/utils.ts';
import { setShortcutBinding } from '../../../../src/features/keyboard-shortcuts/store.ts';

describe('chart interval input', () => {
  it.each([
    ['1', '1m'],
    ['5', '5m'],
    ['15', '15m'],
    ['M15', '15m'],
    ['h1', '1h'],
    ['1H', '1h'],
    ['H4', '4h'],
    ['60', '1h'],
    ['240', '4h'],
    ['30S', '30s'],
    ['S30', '30s'],
    ['S1', '1s'],
    ['5s', '5s'],
    ['15s', '15s'],
    ['D', '1d'],
    ['7D', '1w'],
    ['W1', '1w'],
    ['0', null],
    ['-1', null],
    ['2m', '2m'],
    ['M20', '20m'],
    ['H8', '8h'],
    ['7m', null],
    ['1.5', null],
    ['foo', null],
    ['', null],
  ])('parses %s as %s', (input, expected) =>
    expect(parseTimeframeInput(input!)).toBe(expected),
  );

  it('aligns live quotes to their real second buckets', () => {
    expect(getCandleBucketTime(65_123, '30s')).toBe(60);
    expect(getCandleBucketTime(65_123, '15s')).toBe(60);
    expect(getCandleBucketTime(65_123, '5s')).toBe(65);
    expect(getCandleBucketTime(65_123, '1s')).toBe(65);
  });

  it('aligns H4 live quotes with New York broker boundaries across DST', () => {
    const seconds = (value: string) => Date.parse(value) / 1000;
    expect(getCandleBucketTime(Date.parse('2026-01-15T19:30:00Z'), '4h')).toBe(
      seconds('2026-01-15T18:00:00Z'),
    );
    expect(getCandleBucketTime(Date.parse('2026-01-15T22:00:00Z'), '4h')).toBe(
      seconds('2026-01-15T22:00:00Z'),
    );
    expect(getCandleBucketTime(Date.parse('2026-03-08T07:30:00Z'), '4h')).toBe(
      seconds('2026-03-08T06:00:00Z'),
    );
    expect(getCandleBucketTime(Date.parse('2026-03-08T09:00:00Z'), '4h')).toBe(
      seconds('2026-03-08T09:00:00Z'),
    );
    expect(getCandleBucketTime(Date.parse('2026-11-01T05:30:00Z'), '4h')).toBe(
      seconds('2026-11-01T05:00:00Z'),
    );
    expect(getCandleBucketTime(Date.parse('2026-11-01T06:30:00Z'), '4h')).toBe(
      seconds('2026-11-01T05:00:00Z'),
    );
  });
});

describe('chart keyboard controls', () => {
  it('toggles F back to the previous chart type, ignores repeats, and leaves typing alone', async () => {
    const user = userEvent.setup();
    const onType = vi.fn();
    render(
      <>
        <ChartKeyboardShortcuts
          chartType="line"
          label="EURUSD"
          onChartTypeChange={onType}
          onTimeframeChange={vi.fn()}
        />
        <input aria-label="Notes" />
      </>,
    );
    await user.keyboard('ff');
    expect(onType.mock.calls).toEqual([['footprint'], ['line']]);
    onType.mockClear();
    fireEvent.keyDown(window, { key: 'f', repeat: true });
    expect(onType).not.toHaveBeenCalled();
    await user.click(screen.getByLabelText('Notes'));
    await user.keyboard('F');
    expect(onType).not.toHaveBeenCalled();
  });
  it('accepts the first Enter even before the popup can mount and take focus', () => {
    const onTimeframe = vi.fn();
    render(
      <ChartKeyboardShortcuts
        label="EURUSD"
        onChartTypeChange={vi.fn()}
        onTimeframeChange={onTimeframe}
      />,
    );
    act(() => {
      for (const key of ['h', '4', 'Enter']) {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
        );
      }
    });
    expect(onTimeframe).toHaveBeenCalledTimes(1);
    expect(onTimeframe).toHaveBeenCalledWith('4h');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it("uses the input's current value on Enter without requiring an implicit form submit", async () => {
    const user = userEvent.setup();
    const onTimeframe = vi.fn();
    render(
      <ChartKeyboardShortcuts
        label="EURUSD"
        onChartTypeChange={vi.fn()}
        onTimeframeChange={onTimeframe}
      />,
    );
    await user.keyboard('1');
    const input = screen.getByRole('textbox', {
      name: 'Chart interval',
    }) as HTMLInputElement;
    // Composition can change the DOM value before React's change state commits.
    input.value = '15';
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onTimeframe).toHaveBeenCalledTimes(1);
    expect(onTimeframe).toHaveBeenCalledWith('15m');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('switches C/L without consuming text entry or modified shortcuts', async () => {
    const user = userEvent.setup();
    const onType = vi.fn();
    render(
      <>
        <ChartKeyboardShortcuts
          label="EURUSD · 5m"
          onChartTypeChange={onType}
          onTimeframeChange={vi.fn()}
        />
        <input aria-label="Order notes" />
        <div
          contentEditable
          suppressContentEditableWarning
          data-testid="editor"
        />
      </>,
    );
    await user.keyboard('lc');
    expect(onType.mock.calls).toEqual([['line'], ['candles']]);
    onType.mockClear();
    await user.keyboard('{Control>}c{/Control}{Alt>}h{/Alt}');
    await user.click(screen.getByLabelText('Order notes'));
    await user.keyboard('lc15h');
    await user.click(screen.getByTestId('editor'));
    await user.keyboard('lc');
    expect(onType).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the first key, accepts prefix/suffix units, validates and cancels', async () => {
    const user = userEvent.setup();
    const onTimeframe = vi.fn();
    render(
      <ChartKeyboardShortcuts
        label="EURUSD · 5m"
        onChartTypeChange={vi.fn()}
        onTimeframeChange={onTimeframe}
      />,
    );
    await user.keyboard('1');
    expect(screen.getByRole('textbox', { name: 'Chart interval' })).toHaveValue('1');
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Chart interval' })).toHaveFocus(),
    );
    await user.keyboard('5{Enter}');
    expect(onTimeframe).toHaveBeenLastCalledWith('15m');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.keyboard('h1{Enter}');
    expect(onTimeframe).toHaveBeenLastCalledWith('1h');
    await user.keyboard('30s{Enter}');
    expect(onTimeframe).toHaveBeenLastCalledWith('30s');
    await user.keyboard('7{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('supported interval');
    expect(onTimeframe).toHaveBeenCalledTimes(3);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onTimeframe).toHaveBeenCalledTimes(3);
  });

  it('leaves open menus and settings dialogs in control of the keyboard', () => {
    const onType = vi.fn();
    render(
      <>
        <ChartKeyboardShortcuts
          label="EURUSD"
          onChartTypeChange={onType}
          onTimeframeChange={vi.fn()}
        />
        <div
          role="dialog"
          aria-modal="true"
        />
      </>,
    );
    fireEvent.keyDown(window, { key: 'l' });
    fireEvent.keyDown(window, { key: '1' });
    expect(onType).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('opens symbol search on any unassigned letter and Enter selects the first match', () => {
    const onSymbolChange = vi.fn();
    render(
      <ChartKeyboardShortcuts
        label="EURUSD · 5m"
        symbols={[
          { name: 'EURUSD', displayName: 'Euro / US Dollar' },
          { name: 'GBPUSD', displayName: 'Pound / US Dollar' },
          { name: 'GOLD', displayName: 'Gold' },
        ]}
        onSymbolChange={onSymbolChange}
        onChartTypeChange={vi.fn()}
        onTimeframeChange={vi.fn()}
      />,
    );

    act(() =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'g', bubbles: true, cancelable: true }),
      ),
    );
    expect(screen.getByRole('dialog', { name: 'Change symbol' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Search symbol' })).toHaveValue('G');
    act(() =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      ),
    );

    expect(onSymbolChange).toHaveBeenCalledWith('GBPUSD');
    expect(
      screen.queryByRole('dialog', { name: 'Change symbol' }),
    ).not.toBeInTheDocument();
  });

  it('follows rebinding: freed letters search symbols and bound letters stay out of search', () => {
    setShortcutBinding('chart.typeCandles', [{ code: 'KeyK' }]);
    setShortcutBinding('drawing.tool.ray', [{ code: 'KeyG' }]);
    const onType = vi.fn();
    const onSymbolChange = vi.fn();
    render(
      <ChartKeyboardShortcuts
        label="EURUSD"
        symbols={[{ name: 'CADJPY' }, { name: 'GBPUSD' }]}
        onSymbolChange={onSymbolChange}
        onChartTypeChange={onType}
        onTimeframeChange={vi.fn()}
      />,
    );
    const press = (code: string, key: string) =>
      act(() => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { code, key, bubbles: true, cancelable: true }),
        );
      });

    press('KeyK', 'k');
    expect(onType).toHaveBeenCalledWith('candles');
    // G is bound to a drawing tool, so it never starts type-to-search.
    press('KeyG', 'g');
    expect(
      screen.queryByRole('dialog', { name: 'Change symbol' }),
    ).not.toBeInTheDocument();
    // C is free again and searches symbols.
    press('KeyC', 'c');
    expect(screen.getByRole('textbox', { name: 'Search symbol' })).toHaveValue('C');
    expect(onType).toHaveBeenCalledTimes(1);
  });

  it('lets S/M/H/D/W search symbols when symbol search is available', () => {
    const onTimeframe = vi.fn();
    const onSymbolChange = vi.fn();
    render(
      <ChartKeyboardShortcuts
        label="EURUSD"
        symbols={[{ name: 'SPX500' }]}
        onSymbolChange={onSymbolChange}
        onChartTypeChange={vi.fn()}
        onTimeframeChange={onTimeframe}
      />,
    );
    const press = (key: string) =>
      act(() => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
        );
      });
    press('s');
    expect(screen.getByRole('textbox', { name: 'Search symbol' })).toHaveValue('S');
    expect(
      screen.queryByRole('textbox', { name: 'Chart interval' }),
    ).not.toBeInTheDocument();
    press('p');
    press('Enter');
    expect(onSymbolChange).toHaveBeenCalledWith('SPX500');
    // A prefix-unit interval typed into symbol search still changes the interval.
    for (const key of ['s', '1', '5', 'Enter']) {
      press(key);
    }
    expect(onTimeframe).toHaveBeenCalledWith('15s');
  });

  it('keeps symbol search open through mobile keyboard blur and viewport resize', async () => {
    const user = userEvent.setup();
    render(
      <ChartKeyboardShortcuts
        label="EURUSD · 5m"
        symbols={[{ name: 'EURUSD' }, { name: 'GBPUSD' }]}
        onSymbolChange={vi.fn()}
        onChartTypeChange={vi.fn()}
        onTimeframeChange={vi.fn()}
      />,
    );
    await user.keyboard('e');
    fireEvent(window, new Event('blur'));
    fireEvent(window, new Event('resize'));
    await user.type(screen.getByRole('textbox', { name: 'Search symbol' }), 'ur');

    expect(screen.getByRole('dialog', { name: 'Change symbol' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Search symbol' })).toHaveValue('EUR');
  });
});
