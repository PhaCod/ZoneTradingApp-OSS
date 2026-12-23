import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { storage as localStorage } from '../../../terminal-storage.ts';
import { render, screen } from '@testing-library/react';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ExtraIndicatorSettingsButton,
  ExtraIndicatorSettingsHost,
} from '../../../../src/features/terminal/pages/trading/overlay-indicator-settings/OverlayIndicatorSettings.tsx';
import {
  normalizeOverlay,
  overlayFields,
} from '../../../../src/features/terminal/lib/overlay-indicators/settings.ts';
vi.mock('../../../../src/features/terminal/services/store/store.tsx', () => ({
  useAuthStore: Object.assign(
    (select: (s: unknown) => unknown) => select({ user: { id: 'demo-user' } }),
    { getState: () => ({ user: { id: 'demo-user' } }) },
  ),
}));

function Host({ scope = 'single' }: { scope?: string }) {
  return (
    <>
      <ExtraIndicatorSettingsHost scope={scope} />
      <ExtraIndicatorSettingsButton
        type="ICT_HTF"
        scope={scope}
        onOpened={() => {}}
      />
      <ExtraIndicatorSettingsButton
        type="DYNAMIC_PROFILE"
        scope={scope}
        onOpened={() => {}}
      />
    </>
  );
}

describe('separate Pine indicator settings', () => {
  beforeEach(() => localStorage.clear());
  it('keeps original HTF/dynamic input coverage and validates settings', () => {
    expect(overlayFields('ICT_HTF')).toHaveLength(67);
    expect(overlayFields('DYNAMIC_PROFILE')).toHaveLength(86);
    expect(
      normalizeOverlay('ICT_HTF', { num_htf1: 1000, cfg_bull_body: 'bad' }),
    ).toMatchObject({ num_htf1: 50, cfg_bull_body: '#ffffff' });
    expect(
      normalizeOverlay('DYNAMIC_PROFILE', { resolution: 0, extendBars: 12.5 }),
    ).toMatchObject({ resolution: 20, extendBars: 12.5 });
    expect(
      overlayFields('DYNAMIC_PROFILE').find((f) => f.key === 'resolution')?.max,
    ).toBeUndefined();
    expect(normalizeOverlay('DYNAMIC_PROFILE', { resolution: 1000001 })).toMatchObject({
      resolution: 1000001,
    });
    expect(
      normalizeOverlay('DYNAMIC_PROFILE', {
        profilePlacement: 'Stick right',
        pinnedProfileWidth: 180,
        profileEdgePadding: 10,
      }),
    ).toMatchObject({
      profilePlacement: 'Stick right',
      pinnedProfileWidth: 180,
      profileEdgePadding: 10,
    });
  });
  it('persists each indicator independently, leaves ICT settings intact, and restores on reopen', async () => {
    const user = userEvent.setup();
    const old = JSON.stringify({
      inputs: { vpBins: 40, htfTextSizeOpt: 5 },
      appearance: { lines: { pdh: { lineWidth: 0.01, lineColor: '#123456' } } },
    });
    localStorage.setItem('opencharts:ict:demo-user:single', old);
    const mount = render(<Host />);
    await user.click(screen.getByRole('button', { name: 'Configure ICT HTF Candles' }));
    const count = screen.getByLabelText('HTF 1 candles');
    fireEvent.change(count, { target: { value: '8' } });
    fireEvent.blur(count);
    await user.click(screen.getByRole('button', { name: /^Done$/ }));
    await user.click(screen.getByRole('button', { name: 'Configure Dynamic Profile' }));
    await user.click(screen.getByRole('switch', { name: 'Point of Control' }));
    await user.click(screen.getByRole('button', { name: /^Calculation$/ }));
    const resolution = screen.getByLabelText('Profile Resolution');
    expect(resolution).not.toHaveAttribute('max');
    fireEvent.change(resolution, { target: { value: '1000001' } });
    fireEvent.blur(resolution);
    expect(resolution).toHaveValue(1000001);
    await user.click(screen.getByRole('button', { name: /^Layout & Style$/ }));
    const extension = screen.getByLabelText('Bars beyond current candle');
    fireEvent.change(extension, { target: { value: '30' } });
    fireEvent.blur(extension);
    expect(screen.getByRole('switch', { name: 'Extend from current bar' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: /^Profile Display$/ }));
    await user.click(screen.getByRole('button', { name: /(?:^| )Placement$/ }));
    await user.click(screen.getByRole('option', { name: /^Stick right$/ }));
    await user.click(screen.getByRole('button', { name: /^Done$/ }));
    expect(
      JSON.parse(localStorage.getItem('opencharts:indicator:ICT_HTF:demo-user:single')!),
    ).toMatchObject({ num_htf1: 8 });
    expect(
      JSON.parse(
        localStorage.getItem('opencharts:indicator:DYNAMIC_PROFILE:demo-user:single')!,
      ),
    ).toMatchObject({
      enablePoc: true,
      extendBars: 30,
      profilePlacement: 'Stick right',
      resolution: 1000001,
    });
    expect(localStorage.getItem('opencharts:ict:demo-user:single')).toBe(old);
    mount.unmount();
    render(<Host />);
    await user.click(screen.getByRole('button', { name: 'Configure ICT HTF Candles' }));
    expect(screen.getByLabelText('HTF 1 candles')).toHaveValue(8);
  });
  it('shares settings with other panes and the single chart', async () => {
    const user = userEvent.setup();
    const mount = render(<Host scope="chart-1" />);
    await user.click(screen.getByRole('button', { name: 'Configure ICT HTF Candles' }));
    const count = screen.getByLabelText('HTF 1 candles');
    fireEvent.change(count, { target: { value: '9' } });
    fireEvent.blur(count);
    await user.click(screen.getByRole('button', { name: /^Done$/ }));
    mount.rerender(<Host scope="chart-2" />);
    await user.click(screen.getByRole('button', { name: 'Configure ICT HTF Candles' }));
    expect(screen.getByLabelText('HTF 1 candles')).toHaveValue(9);
    await user.click(screen.getByRole('button', { name: /^Done$/ }));
    mount.rerender(<Host scope="single" />);
    await user.click(screen.getByRole('button', { name: 'Configure ICT HTF Candles' }));
    expect(screen.getByLabelText('HTF 1 candles')).toHaveValue(9);
    await user.click(screen.getByRole('button', { name: /^Done$/ }));
    await user.click(screen.getByRole('button', { name: 'Configure Dynamic Profile' }));
    await user.click(screen.getByRole('button', { name: /^Profile Display$/ }));
    const opacity = screen.getByLabelText('Volume profile opacity (%)');
    expect(opacity).toHaveValue(100);
    fireEvent.change(opacity, { target: { value: '65' } });
    fireEvent.blur(opacity);
    await user.click(screen.getByRole('button', { name: /^Done$/ }));
    mount.rerender(<Host scope="chart-3" />);
    await user.click(screen.getByRole('button', { name: 'Configure Dynamic Profile' }));
    await user.click(screen.getByRole('button', { name: /^Profile Display$/ }));
    expect(screen.getByLabelText('Volume profile opacity (%)')).toHaveValue(65);
  });
});
