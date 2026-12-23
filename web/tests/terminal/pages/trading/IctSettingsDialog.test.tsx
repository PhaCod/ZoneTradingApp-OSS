import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { storage as localStorage } from '../../../terminal-storage.ts';
import { render, screen } from '@testing-library/react';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useIctSettings } from '../../../../src/features/terminal/hooks/useIctSettings.ts';
import { IctSettingsDialog } from '../../../../src/features/terminal/pages/trading/ict-settings-dialog/IctSettingsDialog.tsx';
import type { ComponentProps } from 'react';

vi.mock('../../../../src/features/terminal/services/store/store.tsx', () => ({
  useAuthStore: Object.assign(
    (select: (s: { user: null }) => unknown) => select({ user: null }),
    { getState: () => ({ user: null }) },
  ),
}));

function Settings({
  scope = 'single',
  lines = false,
  symbols = ['XAUUSDm', 'XAGUSDm'],
}: {
  scope?: string;
  lines?: boolean;
  symbols?: ComponentProps<typeof IctSettingsDialog>['symbols'];
}) {
  const { settings, update } = useIctSettings(scope);

  return (
    <IctSettingsDialog
      open
      initialTab={lines ? 'lines' : 'inputs'}
      onClose={() => {}}
      settings={settings}
      update={update}
      symbols={symbols}
    />
  );
}

describe('ICT settings', () => {
  beforeEach(() => localStorage.clear());
  it('gives duplicated controls one home and preserves saved values while navigating', async () => {
    const user = userEvent.setup();
    const stored = {
      inputs: { bslColor: '#abcdef', bslText: 'Saved BSL', liqPivotLookback: 12 },
      appearance: { lines: { pdh: { lineWidth: 0.3 } } },
    };
    localStorage.setItem('opencharts:ict:local:single', JSON.stringify(stored));
    render(<Settings />);
    expect(screen.getByLabelText('Swing Pivot Lookback (liqPivotLookback)')).toHaveValue(
      12,
    );
    expect(screen.queryByLabelText('Line Color (bslColor)')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('BSL Text (bslText)')).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'lines' }));
    await user.click(screen.getByRole('button', { name: 'Edit PDH text and position' }));
    expect(screen.getAllByLabelText('PDH line width')).toHaveLength(1);
    expect(screen.queryByLabelText('Line width (px)')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Text size (px)')).not.toBeInTheDocument();
    expect(
      screen.getAllByRole('checkbox', { name: 'Merge overlapping lines' }),
    ).toHaveLength(1);
    await user.click(screen.getByRole('tab', { name: 'style' }));
    expect(
      screen.queryByRole('checkbox', { name: 'Merge coincident liquidity levels' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Line Color (bslColor)')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /(?:^| )ICT style group$/ }));
    expect(screen.queryByRole('option', { name: 'PDH' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'HTF levels' })).toBeVisible();
    expect(JSON.parse(localStorage.getItem('opencharts:ict:local:single')!)).toEqual(
      stored,
    );
  });
  it('resets shared appearance defaults without deleting individual line overrides', async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      'opencharts:ict:local:single',
      JSON.stringify({
        inputs: { bslColor: '#abcdef', liqPivotLookback: 12 },
        appearance: {
          base: { fontSize: 14 },
          groups: { SMT: { fontSize: 10 } },
          lines: { pdh: { fontSize: 9 } },
          mergeLiquidity: false,
        },
      }),
    );
    render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'style' }));
    await user.click(screen.getByRole('button', { name: 'Reset tab' }));
    const saved = JSON.parse(localStorage.getItem('opencharts:ict:local:single')!);
    expect(saved.inputs.bslColor).toBe('#000000');
    expect(saved.inputs.liqPivotLookback).toBe(12);
    expect(saved.appearance.base.fontSize).toBe(0);
    expect(saved.appearance.groups).toEqual({});
    expect(saved.appearance.lines.pdh.fontSize).toBe(9);
    expect(saved.appearance.mergeLiquidity).toBe(false);
  });
  it('searches SMT symbols by description, survives mobile blur, and cancels without changing the saved selection', async () => {
    const user = userEvent.setup();
    const symbols = [
      { name: 'XAGUSDm', displayName: 'Silver', category: 'metals' },
      { name: 'USSTEC', displayName: 'Nasdaq 100', category: 'indices' },
    ];
    render(<Settings symbols={symbols} />);
    await user.click(screen.getByRole('button', { name: '6. SMT Divergence' }));
    const trigger = screen.getByRole('button', { name: 'Correlated Asset (smtTicker)' });
    await user.click(trigger);
    await user.type(screen.getByRole('textbox', { name: 'Search symbol' }), 'nasdaq');
    fireEvent(window, new Event('blur'));
    fireEvent(window, new Event('resize'));
    expect(screen.getByRole('button', { name: 'Symbol USSTEC' })).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Symbol XAGUSDm' }),
    ).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: 'Select SMT symbol' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'ICT' })).toBeVisible();
    expect(trigger).toHaveFocus();
    expect(localStorage.getItem('opencharts:ict:local:single')).toBeNull();
    await user.click(trigger);
    await user.type(screen.getByRole('textbox', { name: 'Search symbol' }), 'indices');
    await user.click(screen.getByRole('button', { name: 'Symbol USSTEC' }));
    expect(
      JSON.parse(localStorage.getItem('opencharts:ict:local:single')!).inputs.smtTicker,
    ).toBe('USSTEC');
    expect(screen.getByRole('dialog', { name: 'ICT' })).toBeVisible();
  });
  it('persists rectangle-style FVG controls independently and restores them on reopen', async () => {
    const user = userEvent.setup();
    const mounted = render(<Settings lines />);
    const edit = (label: string) =>
      user.click(screen.getByRole('button', { name: `Edit ${label} text and position` }));
    await edit('Bull FVG');
    await user.click(screen.getByRole('checkbox', { name: 'Show box background' }));
    await user.click(screen.getByRole('checkbox', { name: 'Show box border' }));
    const ce = screen.getByRole('checkbox', { name: 'Show CE midline' });
    if (!(ce as HTMLInputElement).checked) {
      await user.click(ce);
    }
    fireEvent.change(screen.getByLabelText('Custom box text'), {
      target: { value: 'Demand\nCE' },
    });
    fireEvent.change(screen.getByLabelText('Box background color'), {
      target: { value: '#123456' },
    });
    fireEvent.change(screen.getByLabelText('Bull FVG border color'), {
      target: { value: '#abcdef' },
    });
    const width = screen.getByLabelText('CE midline width (px)');
    fireEvent.change(width, { target: { value: '0.3' } });
    fireEvent.blur(width);
    await user.click(
      screen.getByRole('button', { name: /(?:^| )Box horizontal alignment$/ }),
    );
    await user.click(screen.getByRole('option', { name: 'Center' }));
    await user.click(
      screen.getByRole('button', { name: /(?:^| )Box vertical alignment$/ }),
    );
    await user.click(screen.getByRole('option', { name: 'Bottom' }));
    const saved = JSON.parse(localStorage.getItem('opencharts:ict:local:single')!);
    expect(saved.appearance.lines.fvgBull).toMatchObject({
      labelText: 'Demand\nCE',
      textAlign: 'center',
      box: {
        fillColor: '#123456',
        borderColor: '#abcdef',
        rectangleSettings: {
          showFill: false,
          showBorder: true,
          showCenterLine: true,
          centerLineWidth: 0.3,
          textVertical: 'bottom',
        },
      },
    });
    expect(saved.appearance.lines.ifvgBull).toBeUndefined();
    mounted.unmount();
    render(<Settings lines />);
    await edit('Bull FVG');
    expect(
      screen.getByRole('checkbox', { name: 'Show box background' }),
    ).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Show box border' })).toBeChecked();
    expect(screen.getByLabelText('Custom box text')).toHaveValue('Demand\nCE');
    expect(
      screen.getByRole('button', { name: /(?:^| )Box vertical alignment$/ }),
    ).toHaveTextContent('Bottom');
    await edit('Bull IFVG');
    expect(screen.getByRole('checkbox', { name: 'Show box background' })).toBeChecked();
    await edit('Bull FVG');
    await user.click(screen.getByRole('button', { name: 'Inherit parent' }));
    expect(screen.getByLabelText('Custom box text')).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: 'Show box background' })).toBeChecked();
  });
  it('saves separate high/low SMT label sides and distances and can inherit the shared distance', async () => {
    const user = userEvent.setup();
    const mounted = render(<Settings lines />);
    const edit = async (side: string) =>
      user.click(
        screen.getByRole('button', { name: `Edit SMT ${side} text and position` }),
      );
    const position = async (value: string) => {
      await user.click(screen.getByRole('button', { name: /(?:^| )Text position$/ }));
      await user.click(screen.getByRole('option', { name: value }));
    };
    const number = (label: string, value: string) => {
      const field = screen.getByLabelText(label);
      fireEvent.change(field, { target: { value } });
      fireEvent.blur(field);
    };
    await edit('High');
    expect(
      screen.getByRole('button', { name: /(?:^| )Text position$/ }),
    ).toHaveTextContent('Auto (above)');
    expect(screen.getByLabelText('Text distance from line (px)')).toHaveValue(5);
    await position('Below');
    number('Text distance from line (px)', '12.5');
    await edit('Low');
    expect(
      screen.getByRole('button', { name: /(?:^| )Text position$/ }),
    ).toHaveTextContent('Auto (below)');
    await position('Above');
    number('Text distance from line (px)', '8');
    const saved = JSON.parse(localStorage.getItem('opencharts:ict:local:single')!);
    expect(saved.appearance.lines.smtHigh).toMatchObject({
      textPosition: 'below',
      offsetPx: 12.5,
    });
    expect(saved.appearance.lines.smtLow).toMatchObject({
      textPosition: 'above',
      offsetPx: 8,
    });
    mounted.unmount();
    render(<Settings lines />);
    await edit('High');
    expect(
      screen.getByRole('button', { name: /(?:^| )Text position$/ }),
    ).toHaveTextContent('Below');
    expect(screen.getByLabelText('Text distance from line (px)')).toHaveValue(12.5);
    await user.click(screen.getByRole('button', { name: 'Use shared text distance' }));
    await user.click(screen.getByRole('tab', { name: 'inputs' }));
    await user.click(screen.getByRole('button', { name: '6. SMT Divergence' }));
    number('Shared text distance (px) (smtOffsetTicks)', '9.5');
    await user.click(screen.getByRole('tab', { name: 'lines' }));
    await edit('High');
    expect(screen.getByLabelText('Text distance from line (px)')).toHaveValue(9.5);
    await edit('Low');
    expect(
      screen.getByRole('button', { name: /(?:^| )Text position$/ }),
    ).toHaveTextContent('Above');
    expect(screen.getByLabelText('Text distance from line (px)')).toHaveValue(8);
  });
  it('persists independent SMT hairline widths and text rotation', async () => {
    const user = userEvent.setup();
    const mounted = render(<Settings lines />);
    for (const [label, value] of [
      ['SMT High line width', '0.25'],
      ['SMT Low line width', '0.1'],
    ]) {
      const field = screen.getByLabelText(label!);
      fireEvent.change(field, { target: { value } });
      fireEvent.blur(field);
    }
    await user.click(
      screen.getByRole('button', { name: 'Edit SMT High text and position' }),
    );
    const rotate = screen.getByRole('checkbox', { name: 'Rotate text along line' });
    expect(rotate).toBeChecked();
    await user.click(rotate);
    mounted.unmount();
    render(<Settings lines />);
    expect(screen.getByLabelText('SMT High line width')).toHaveValue(0.25);
    expect(screen.getByLabelText('SMT Low line width')).toHaveValue(0.1);
    await user.click(
      screen.getByRole('button', { name: 'Edit SMT High text and position' }),
    );
    expect(
      screen.getByRole('checkbox', { name: 'Rotate text along line' }),
    ).not.toBeChecked();
    await user.click(
      screen.getByRole('button', { name: 'Edit SMT Low text and position' }),
    );
    expect(
      screen.getByRole('checkbox', { name: 'Rotate text along line' }),
    ).toBeChecked();
  });
  it('searches broker SMT symbols without saving drafts and keeps the settings dialog open', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(screen.getByRole('button', { name: '6. SMT Divergence' }));
    expect(screen.getByText('Broker symbol: XAGUSDm')).toBeInTheDocument();
    const field = screen.getByRole('button', { name: 'Correlated Asset (smtTicker)' });
    await user.click(field);
    const search = screen.getByRole('textbox', { name: 'Search symbol' });
    await user.type(search, 'MISSING');
    expect(localStorage.getItem('opencharts:ict:local:single')).toBeNull();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('No symbols match');
    expect(localStorage.getItem('opencharts:ict:local:single')).toBeNull();
    await user.clear(search);
    await user.type(search, 'XAU');
    await user.keyboard('{Enter}');
    expect(
      JSON.parse(localStorage.getItem('opencharts:ict:local:single')!).inputs.smtTicker,
    ).toBe('XAUUSDm');
    expect(
      screen.queryByRole('dialog', { name: 'Select SMT symbol' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'ICT' })).toBeVisible();
    expect(field).toHaveFocus();
    await user.click(
      screen.getByRole('button', { name: /(?:^| )Pivot timing \(smtPivotTiming\)$/ }),
    );
    await user.click(screen.getByRole('option', { name: 'Same bar' }));
    expect(
      JSON.parse(localStorage.getItem('opencharts:ict:local:single')!).inputs
        .smtPivotTiming,
    ).toBe('Same bar');
  });
  it('persists independent PDH/PDL widths and numeric text sizes without changing shared offsets', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'lines' }));
    const choose = async (name: string) => {
      await user.click(
        screen.getByRole('button', { name: `Edit ${name} text and position` }),
      );
    };
    const number = async (label: string, value: string) => {
      const field = screen.getByLabelText(label);
      await user.clear(field);
      await user.type(field, value);
      await user.tab();
    };
    await choose('PDH');
    await number('PDH line width', '0.2');
    await number('PDH text size', '5.5');
    await user.click(screen.getByRole('button', { name: /(?:^| )Text position$/ }));
    await user.click(screen.getByRole('option', { name: 'Above' }));
    await choose('PDL');
    await number('PDL line width', '1.25');
    await number('PDL text size', '8');
    await user.click(screen.getByRole('checkbox', { name: 'Override text distance' }));
    const saved = JSON.parse(localStorage.getItem('opencharts:ict:local:single')!);
    expect(saved.appearance.lines.pdh).toMatchObject({
      lineWidth: 0.2,
      fontSize: 5.5,
      textPosition: 'above',
    });
    expect(saved.appearance.lines.pdl).toMatchObject({
      lineWidth: 1.25,
      fontSize: 8,
      offsetPx: 0,
    });
    expect(saved.inputs.htfHighOffsetTicks).toBe(5);
    expect(saved.inputs.htfLowOffsetTicks).toBe(-5);
    await user.click(screen.getByRole('tab', { name: 'inputs' }));
    await user.click(
      screen.getByRole('button', { name: '3. HTF Liquidity (PDH/L, PWH/L, PMH/L)' }),
    );
    expect(screen.queryByLabelText('Size (px) (htfTextSizeOpt)')).not.toBeInTheDocument();
    expect(
      screen.getByLabelText('High Offset (px) (htfHighOffsetTicks)'),
    ).toBeInTheDocument();
  }, 15000);
  it('preserves input focus while editing and shares changes when switching panes', async () => {
    const user = userEvent.setup();
    const mounted = render(<Settings scope="chart-1" />);
    const lookback = screen.getByLabelText('Swing Pivot Lookback (liqPivotLookback)');
    await user.clear(lookback);
    await user.type(lookback, '12');
    expect(lookback).toHaveFocus();
    await user.tab();
    expect(lookback).toHaveValue(12);
    mounted.rerender(<Settings scope="chart-2" />);
    expect(screen.getByLabelText('Swing Pivot Lookback (liqPivotLookback)')).toHaveValue(
      12,
    );
    mounted.rerender(<Settings scope="chart-1" />);
    expect(screen.getByLabelText('Swing Pivot Lookback (liqPivotLookback)')).toHaveValue(
      12,
    );
    await user.click(screen.getByRole('button', { name: 'Reset group' }));
    expect(screen.getByLabelText('Swing Pivot Lookback (liqPivotLookback)')).toHaveValue(
      10,
    );
  });
  it('selects an overnight session with the custom clock and preserves the outer settings dialog', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(
      screen.getByRole('button', { name: '4. Recent 3-Sessions Liquidity Lines' }),
    );
    const hours = screen.getByLabelText('Hours (asiaTime)');
    await user.click(hours);
    await user.click(screen.getByRole('button', { name: '21 hours' }));
    await user.click(screen.getByRole('button', { name: '00 minutes' }));
    await user.click(screen.getByRole('button', { name: 'End hours' }));
    await user.click(screen.getByRole('button', { name: '01 hours' }));
    await user.click(screen.getByRole('button', { name: '00 minutes' }));
    expect(screen.getByText('Ends next day')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Apply hours' }));
    expect(hours).toHaveTextContent('21:00');
    expect(
      JSON.parse(localStorage.getItem('opencharts:ict:local:single')!).inputs.asiaTime,
    ).toBe('2100-0100');
    await user.click(screen.getByRole('tab', { name: 'style' }));
    const color = screen.getByLabelText('Asia Background color (asiaBgColor)');
    fireEvent.change(color, { target: { value: '#abcdef' } });
    expect(
      JSON.parse(localStorage.getItem('opencharts:ict:local:single')!).inputs.asiaBgColor,
    ).toBe('#abcdef14');
  });
  it('offers independent PDH/PDL controls immediately and restores them on reopen', async () => {
    const user = userEvent.setup();
    const mounted = render(<Settings lines />);
    fireEvent.change(screen.getByLabelText('PDH line color'), {
      target: { value: '#ff0000' },
    });
    fireEvent.change(screen.getByLabelText('PDL line color'), {
      target: { value: '#00ff00' },
    });
    for (const [name, value] of [
      ['PDH line width', '0.15'],
      ['PDL line width', '1.5'],
      ['PDH text size', '5.5'],
    ]) {
      const field = screen.getByLabelText(name!);
      fireEvent.change(field, { target: { value } });
      fireEvent.blur(field);
    }
    await user.click(screen.getByRole('button', { name: /(?:^| )PDH line pattern$/ }));
    await user.click(screen.getByRole('option', { name: 'dotted' }));
    await user.click(screen.getByRole('button', { name: /(?:^| )PDL line pattern$/ }));
    await user.click(screen.getByRole('option', { name: 'dashed' }));
    const saved = JSON.parse(localStorage.getItem('opencharts:ict:local:single')!);
    expect(saved.appearance.lines.pdh).toMatchObject({
      lineColor: '#ff0000',
      lineWidth: 0.15,
      linePattern: 'dotted',
      fontSize: 5.5,
    });
    expect(saved.appearance.lines.pdl).toMatchObject({
      lineColor: '#00ff00',
      lineWidth: 1.5,
      linePattern: 'dashed',
    });
    mounted.unmount();
    render(<Settings lines />);
    expect(screen.getByLabelText('PDH line width')).toHaveValue(0.15);
    expect(screen.getByLabelText('PDL line color')).toHaveValue('#00ff00');
    await user.click(screen.getByRole('button', { name: 'Edit PDL text and position' }));
    await user.type(screen.getByLabelText('Custom line label'), 'Previous low');
    expect(
      JSON.parse(localStorage.getItem('opencharts:ict:local:single')!).appearance.lines
        .pdl.labelText,
    ).toBe('Previous low');
  });
  it('can hide the indicator on every timeframe and restore all visibility', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(screen.getByRole('tab', { name: 'visibility' }));
    await user.click(screen.getByRole('button', { name: 'None' }));
    expect(screen.getByRole('status').textContent).toContain('Hidden on every timeframe');
    expect(
      screen
        .getAllByRole('button', { pressed: false })
        .filter((button) => button.classList.contains('indicator-visibility__chip')),
    ).toHaveLength(24);
    await user.click(screen.getByRole('button', { name: 'Reset tab' }));
    expect(screen.getByRole('status').textContent).toContain('Shown on every timeframe');
    expect(
      screen.getByRole('button', { name: 'All timeframes' }).getAttribute('aria-pressed'),
    ).toBe('true');
  });
});
