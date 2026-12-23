import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { storage as localStorage } from '../../../terminal-storage.ts';
import { render, screen } from '@testing-library/react';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartSettingsDialog } from '../../../../src/features/terminal/pages/trading/chart-settings-dialog/ChartSettingsDialog.tsx';
import {
  getChartPreferencesFromStorage,
  TEMPLATE_PREF_KEYS,
  updateChartPreferences,
  useChartPreferences,
} from '../../../../src/features/terminal/hooks/useChartPreferences.ts';
import { getSymbolPriceOffset } from '../../../../src/features/terminal/services/symbolPriceOffsets.ts';

vi.mock('../../../../src/features/terminal/services/store/store.tsx', () => {
  const state = { user: null };

  return {
    useAuthStore: Object.assign(
      (select: (state: { user: null }) => unknown) => select(state),
      { getState: () => state },
    ),
  };
});

function Settings({ isDark = true, symbol }: { isDark?: boolean; symbol?: string }) {
  const prefs = useChartPreferences();

  return (
    <ChartSettingsDialog
      open
      onClose={() => {}}
      prefs={prefs}
      isDark={isDark}
      symbol={symbol}
      symbolPrice={20000}
      priceDigits={2}
      activePlugins={prefs.activePlugins}
      onTogglePlugin={(id) => {
        const active = getChartPreferencesFromStorage().activePlugins;
        updateChartPreferences({
          activePlugins: active.includes(id)
            ? active.filter((value) => value !== id)
            : [...active, id],
        });
      }}
      onOpenNewsConfig={() => {}}
      hasAccount={false}
    />
  );
}

describe('chart settings', () => {
  beforeEach(() => localStorage.clear());

  it('previews a per-symbol price adjustment, applies only on confirmation and resets independently of chart styles', async () => {
    const user = userEvent.setup();
    const mounted = render(<Settings symbol="USSTEC" />);
    await user.click(screen.getByRole('tab', { name: 'Price lines' }));
    const field = screen.getByLabelText('Price offset for USSTEC');
    fireEvent.change(field, { target: { value: '-25.5' } });
    expect(screen.getByLabelText('Price offset preview')).toHaveTextContent(
      'Broker 20000.00 → Chart 19974.50',
    );
    expect(getSymbolPriceOffset('USSTEC')).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(getSymbolPriceOffset('USSTEC')).toBe(-25.5);
    await user.click(screen.getByRole('button', { name: 'Reset tab' }));
    expect(getSymbolPriceOffset('USSTEC')).toBe(-25.5);
    fireEvent.change(field, { target: { value: '+' } });
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    mounted.rerender(<Settings symbol="XAUUSD" />);
    expect(screen.getByLabelText('Price offset for XAUUSD')).toHaveValue('0');
    mounted.rerender(<Settings symbol="USSTEC" />);
    expect(screen.getByLabelText('Price offset for USSTEC')).toHaveValue('-25.5');
    await user.click(screen.getByRole('button', { name: 'Reset offset' }));
    expect(getSymbolPriceOffset('USSTEC')).toBe(0);
    expect(TEMPLATE_PREF_KEYS).not.toContain('symbolPriceOffsets');
  });

  it('saves session breaks visibility, color and width and resets the session tab independently', async () => {
    const user = userEvent.setup();
    updateChartPreferences({ colorBackground: '#112233' });
    render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'Sessions & news' }));
    await user.click(screen.getByRole('switch', { name: /^Session breaks$/ }));
    fireEvent.change(screen.getByLabelText('Session break color'), {
      target: { value: '#ca1234' },
    });
    await user.click(screen.getByRole('button', { name: /(?:^| )Session break width$/ }));
    await user.click(screen.getByRole('option', { name: '3 px' }));
    expect(getChartPreferencesFromStorage()).toMatchObject({
      activePlugins: ['session-breaks'],
      colorSessionBreaks: '#ca1234',
      sessionBreakWidth: '3',
    });
    expect(TEMPLATE_PREF_KEYS).toContain('colorSessionBreaks');
    expect(TEMPLATE_PREF_KEYS).toContain('sessionBreakWidth');
    await user.click(screen.getByRole('button', { name: /(?:^| )Session break width$/ }));
    await user.click(screen.getByRole('option', { name: '0.5 px' }));
    await user.click(screen.getByRole('button', { name: /(?:^| )Session break style$/ }));
    await user.click(screen.getByRole('option', { name: /Dot ·/ }));
    expect(getChartPreferencesFromStorage()).toMatchObject({
      sessionBreakWidth: '0.5',
      sessionBreakStyle: 'dotted',
    });
    await user.click(screen.getByRole('button', { name: 'Reset tab' }));
    expect(getChartPreferencesFromStorage()).toMatchObject({
      activePlugins: [],
      colorSessionBreaks: '',
      sessionBreakWidth: '1',
      colorBackground: '#112233',
    });
    expect(screen.getByRole('switch', { name: /^Session breaks$/ })).not.toBeChecked();
  });

  it('stores line color and width together and resets only the active tab', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    expect(screen.getByRole('tab', { name: 'Chart' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const input = screen.getByLabelText('Line chart color');
    fireEvent.change(input, { target: { value: '#ab12ef' } });
    fireEvent.click(screen.getByRole('radio', { name: '4 px' }));
    expect(input).toHaveValue('#ab12ef');
    const saved = getChartPreferencesFromStorage();
    expect(saved.colorChartLine).toBe('#ab12ef');
    expect(saved.chartLineWidth).toBe('4');
    // Theme-following (hollow) candle bodies are stored as empty values.
    expect(saved.candleUpColor).toBe('');
    expect(saved.colorCurrentPriceLine).toBe('');
    expect(TEMPLATE_PREF_KEYS).toContain('colorChartLine');
    expect(TEMPLATE_PREF_KEYS).toContain('chartLineWidth');
    await user.click(screen.getByRole('tab', { name: 'Canvas' }));
    fireEvent.change(screen.getByLabelText('Background color'), {
      target: { value: '#112233' },
    });
    await user.click(screen.getByRole('tab', { name: 'Chart' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset tab' }));
    expect(getChartPreferencesFromStorage().colorChartLine).toBe('');
    expect(getChartPreferencesFromStorage().chartLineWidth).toBe('2');
    expect(getChartPreferencesFromStorage().colorBackground).toBe('#112233');
    expect(screen.getByLabelText('Line chart color')).toHaveValue('#17b890');
  });

  it('places quote visibility beside price colors and keeps drawing controls in their own tab', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'Price lines' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Bid line' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Ask line' }));
    // Quote lines default off, so the switches turn them on.
    expect(getChartPreferencesFromStorage().showBidLine).toBe(true);
    expect(getChartPreferencesFromStorage().showAskLine).toBe(true);
    expect(screen.getByLabelText('Current price line color')).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Drawing tools' }));
    expect(screen.getByRole('radiogroup', { name: 'Dock position' })).toBeVisible();
    fireEvent.click(screen.getByRole('switch', { name: 'Dock to chart' }));
    expect(screen.getByRole('radiogroup', { name: 'Toolbar orientation' })).toBeVisible();
    expect(
      screen.queryByRole('radiogroup', { name: 'Dock position' }),
    ).not.toBeInTheDocument();
  });

  it('persists current price label size and keeps current-price settings out of chart templates', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'Price lines' }));
    fireEvent.change(screen.getByLabelText('Price label text size'), {
      target: { value: '18' },
    });
    expect(getChartPreferencesFromStorage().currentPriceLabelFontSize).toBe('18');
    expect(TEMPLATE_PREF_KEYS).not.toContain('currentPriceLabelFontSize');
    expect(TEMPLATE_PREF_KEYS).not.toContain('colorCurrentPriceLine');
    expect(TEMPLATE_PREF_KEYS).not.toContain('currentPriceLabelPaddingLeft');
    fireEvent.click(screen.getByRole('button', { name: 'Reset tab' }));
    expect(getChartPreferencesFromStorage().currentPriceLabelFontSize).toBe('11');
  });

  it('sets price scale decimal precision independently and includes it in chart templates', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'Price lines' }));
    await user.click(
      screen.getByRole('button', { name: /(?:^| )Price scale decimals$/ }),
    );
    await user.click(screen.getByRole('option', { name: '3 decimals' }));
    expect(getChartPreferencesFromStorage().priceScaleDecimals).toBe('3');
    expect(TEMPLATE_PREF_KEYS).toContain('priceScaleDecimals');
    await user.click(screen.getByRole('button', { name: 'Reset tab' }));
    expect(getChartPreferencesFromStorage().priceScaleDecimals).toBe('auto');
  });

  it('routes chart settings edits through a pane-specific preference updater', async () => {
    const user = userEvent.setup();
    const updatePreferences = vi.fn();
    const prefs = getChartPreferencesFromStorage();
    render(
      <ChartSettingsDialog
        open
        onClose={() => {}}
        prefs={prefs}
        isDark
        activePlugins={[]}
        onOpenNewsConfig={() => {}}
        hasAccount={false}
        onUpdatePreferences={updatePreferences}
      />,
    );
    await user.click(screen.getByRole('tab', { name: 'Price lines' }));
    await user.click(
      screen.getByRole('button', { name: /(?:^| )Price scale decimals$/ }),
    );
    await user.click(screen.getByRole('option', { name: '4 decimals' }));
    expect(updatePreferences).toHaveBeenCalledWith({ priceScaleDecimals: '4' });
    expect(getChartPreferencesFromStorage().priceScaleDecimals).not.toBe('4');
  });

  it('persists the shared crosshair time-label style and resets its own settings tab', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'Crosshair' }));
    fireEvent.change(screen.getByLabelText('Time label background'), {
      target: { value: '#123456' },
    });
    fireEvent.change(screen.getByLabelText('Time label text'), {
      target: { value: '#fedcba' },
    });
    fireEvent.change(screen.getByLabelText('Time label text size'), {
      target: { value: '18' },
    });
    fireEvent.change(screen.getByLabelText('Bottom margin'), { target: { value: '9' } });

    expect(getChartPreferencesFromStorage()).toMatchObject({
      colorCrosshairTimeLabelBg: '#123456',
      colorCrosshairTimeLabelText: '#fedcba',
      crosshairTimeLabelFontSize: '18',
      crosshairTimeLabelMarginBottom: '9',
    });
    for (const key of [
      'colorCrosshairTimeLabelBg',
      'colorCrosshairTimeLabelText',
      'crosshairTimeLabelFontSize',
      'crosshairTimeLabelMarginBottom',
    ]) {
      expect(TEMPLATE_PREF_KEYS).toContain(key);
    }

    await user.click(screen.getByRole('button', { name: 'Reset tab' }));
    expect(getChartPreferencesFromStorage()).toMatchObject({
      colorCrosshairTimeLabelBg: '',
      colorCrosshairTimeLabelText: '',
      crosshairTimeLabelFontSize: '11',
      crosshairTimeLabelMarginBottom: '4',
    });
  });

  it('uses account padding over obsolete workspace padding and edits both sides independently', async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      'trader_prefs',
      JSON.stringify({ currentPriceLabelPaddingX: '13' }),
    );
    render(<Settings />);
    expect(getChartPreferencesFromStorage()).toMatchObject({
      currentPriceLabelPaddingLeft: '6',
      currentPriceLabelPaddingRight: '6',
    });

    await user.click(screen.getByRole('tab', { name: 'Price lines' }));
    fireEvent.change(screen.getByLabelText('Left padding'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Right padding'), { target: { value: '17' } });
    expect(getChartPreferencesFromStorage()).toMatchObject({
      currentPriceLabelPaddingLeft: '4',
      currentPriceLabelPaddingRight: '17',
    });
  });

  it('persists the device-local live and replay order label margin without adding it to chart templates', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'Trading' }));
    fireEvent.change(screen.getByLabelText('Order level label left margin'), {
      target: { value: '16' },
    });
    expect(getChartPreferencesFromStorage().orderLevelLabelMarginLeft).toBe('16');
    expect(TEMPLATE_PREF_KEYS).not.toContain('orderLevelLabelMarginLeft');
    await user.click(screen.getByRole('button', { name: 'Reset tab' }));
    expect(getChartPreferencesFromStorage().orderLevelLabelMarginLeft).toBe('8');
  });

  it('persists and resets countdown text size, top padding and color', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'Price lines' }));
    fireEvent.change(screen.getByLabelText('Countdown text size'), {
      target: { value: '9' },
    });
    fireEvent.change(screen.getByLabelText('Countdown top padding'), {
      target: { value: '1.5' },
    });
    fireEvent.change(screen.getByLabelText('Countdown text color'), {
      target: { value: '#123abc' },
    });

    expect(getChartPreferencesFromStorage()).toMatchObject({
      currentPriceCountdownFontSize: '9',
      currentPriceCountdownPaddingTop: '1.5',
      colorCurrentPriceCountdown: '#123abc',
    });
    expect(TEMPLATE_PREF_KEYS).not.toContain('currentPriceCountdownFontSize');
    expect(TEMPLATE_PREF_KEYS).not.toContain('currentPriceCountdownPaddingTop');
    expect(TEMPLATE_PREF_KEYS).not.toContain('colorCurrentPriceCountdown');

    fireEvent.click(screen.getByRole('button', { name: 'Reset tab' }));
    expect(getChartPreferencesFromStorage()).toMatchObject({
      currentPriceCountdownFontSize: '',
      currentPriceCountdownPaddingTop: '1.5',
      colorCurrentPriceCountdown: '',
    });
  });

  it('persists the per-chart future time-axis extension toggle', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'Time zone' }));

    await user.click(screen.getByRole('switch', { name: 'Extend time to the right' }));

    // Chart shift is on by default, so the switch turns it off.
    expect(getChartPreferencesFromStorage().extendTimeScale).toBe(false);
    expect(TEMPLATE_PREF_KEYS).toContain('extendTimeScale');

    fireEvent.click(screen.getByRole('button', { name: 'Reset tab' }));
    expect(getChartPreferencesFromStorage().extendTimeScale).toBe(true);
  });

  it('normalizes unsupported stored widths before applying them to the chart', () => {
    localStorage.setItem('trader_prefs', JSON.stringify({ chartLineWidth: '99' }));
    expect(getChartPreferencesFromStorage().chartLineWidth).toBe('2');
  });

  it('persists the drawing toolbar grouping option and resets it with the drawing tab', async () => {
    const user = userEvent.setup();
    updateChartPreferences({ colorBackground: '#112233' });
    const mounted = render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'Drawing tools' }));
    expect(
      screen.getByRole('switch', { name: 'Group tools into dropdowns' }),
    ).toBeChecked();
    await user.click(screen.getByRole('switch', { name: 'Group tools into dropdowns' }));
    expect(getChartPreferencesFromStorage().drawingToolbarGrouped).toBe(false);
    expect(TEMPLATE_PREF_KEYS).toContain('drawingToolbarGrouped');
    mounted.unmount();
    render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'Drawing tools' }));
    expect(
      screen.getByRole('switch', { name: 'Group tools into dropdowns' }),
    ).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Reset tab' }));
    expect(getChartPreferencesFromStorage()).toMatchObject({
      drawingToolbarGrouped: true,
      colorBackground: '#112233',
    });
  });

  it('persists a city time zone and resets it through the time settings tab', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'Time zone' }));
    await user.click(screen.getByRole('button', { name: /(?:^| )Chart time zone$/ }));
    await user.click(screen.getByRole('option', { name: /Bangkok/ }));
    expect(getChartPreferencesFromStorage().timeZone).toBe('Asia/Bangkok');
    expect(
      screen.getByRole('button', { name: /(?:^| )Chart time zone$/ }),
    ).toHaveTextContent('Bangkok');
    fireEvent.click(screen.getByRole('button', { name: 'Reset tab' }));
    expect(getChartPreferencesFromStorage().timeZone).toBe('UTC');
  });

  it("previews the light theme's shorthand crosshair color correctly", async () => {
    const user = userEvent.setup();
    render(<Settings isDark={false} />);
    await user.click(screen.getByRole('tab', { name: 'Crosshair' }));
    expect(screen.getByLabelText('Default crosshair color')).toHaveValue('#999999');
    fireEvent.change(screen.getByLabelText('Cursor color'), {
      target: { value: '#ffaa22' },
    });
    expect(getChartPreferencesFromStorage().colorCrosshairCursor).toBe('#ffaa22');
    expect(TEMPLATE_PREF_KEYS).toContain('colorCrosshairCursor');
  });
});
