import { render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { userEvent } from '../../hero-interactions.ts';
import { IndicatorVisibility } from '../../../src/features/indicators/components/indicator-visibility/IndicatorVisibility.tsx';
import type { IndicatorInstance } from '../../../src/features/indicators/registry/types.ts';
import {
  TIMEFRAME_GROUPS,
  instanceVisibility,
  instanceVisibleOnTimeframe,
  instancesForTimeframe,
  selectedTimeframes,
  setTimeframeGroup,
  timeframesFrom,
  toggleTimeframe,
  visibleOnTimeframe,
  withInstanceVisibility,
  type IndicatorVisibility as Visibility,
} from '../../../src/features/indicators/visibility.ts';
import { PineSettings } from '../../../src/features/pine/components/pine-settings/PineSettings.tsx';
import { TIMEFRAMES } from '../../../src/shared/types/market.ts';

const pine = (extensions: IndicatorInstance['extensions'] = {}): IndicatorInstance => ({
  id: 'pine-1',
  definitionId: 'pine.script',
  version: 1,
  enabled: true,
  inputs: { length: 14 },
  style: {},
  extensions: {
    pine: {
      source: 'indicator("x")',
      title: 'My Pine',
      overlay: true,
      inputs: [{ id: 'length', kind: 'int', title: 'Length', defval: 14 }],
    },
    ...extensions,
  },
});

describe('indicator visibility model', () => {
  it('keeps the empty-list = all and none sentinel semantics', () => {
    expect(selectedTimeframes([])).toEqual([...TIMEFRAMES]);
    expect(selectedTimeframes(['none'])).toEqual([]);
    expect(visibleOnTimeframe({ visible: true, timeframes: [] }, '5m')).toBe(true);
    expect(visibleOnTimeframe({ visible: true, timeframes: ['none'] }, '5m')).toBe(false);
    expect(visibleOnTimeframe({ visible: false, timeframes: [] }, '5m')).toBe(false);
  });

  it('toggles, groups and current-timeframe ranges in domain order', () => {
    expect(toggleTimeframe([], '1m')).toEqual(TIMEFRAMES.filter((tf) => tf !== '1m'));
    expect(toggleTimeframe(['1m'], '1m')).toEqual(['none']);
    expect(toggleTimeframe(['1h'], '5m')).toEqual(['5m', '1h']);
    expect(setTimeframeGroup(['none'], 'hours', true)).toEqual(
      TIMEFRAME_GROUPS.find((group) => group.unit === 'hours')!.timeframes,
    );
    expect(timeframesFrom('4h', 'only')).toEqual(['4h']);
    expect(timeframesFrom('8h', 'higher')).toEqual(['8h', '12h', '1d', '1w']);
    expect(timeframesFrom('15s', 'lower')).toEqual(['1s', '5s', '15s']);
    expect(timeframesFrom('1s', 'higher')).toEqual([]);
    expect(TIMEFRAME_GROUPS.flatMap((group) => group.timeframes)).toEqual([
      ...TIMEFRAMES,
    ]);
  });

  it('stores Pine visibility additively without touching inputs or identity', () => {
    const instance = pine();
    const next = withInstanceVisibility(instance, { visible: true, timeframes: ['1h'] });
    expect(next.inputs).toEqual(instance.inputs);
    expect(next.id).toBe(instance.id);
    expect(next.version).toBe(1);
    expect(next.extensions?.pine).toEqual(instance.extensions?.pine);
    expect(next.extensions?.visibility).toEqual({ timeframes: ['1h'] });
    expect(instanceVisibility(next)).toEqual({ visible: true, timeframes: ['1h'] });
    const reset = withInstanceVisibility(next, { visible: true, timeframes: [] });
    expect(reset.extensions).not.toHaveProperty('visibility');
    expect(
      withInstanceVisibility(next, { visible: false, timeframes: ['1h'] }).enabled,
    ).toBe(false);
  });

  it('hides a Pine instance on unselected timeframes', () => {
    const hourly = pine({ visibility: { timeframes: ['1h', '4h'] } });
    const other = { ...pine(), id: 'pine-2' };
    expect(instanceVisibleOnTimeframe(hourly, '1h')).toBe(true);
    expect(instanceVisibleOnTimeframe(hourly, '5m')).toBe(false);
    expect(instancesForTimeframe([hourly, other], '5m').map((item) => item.id)).toEqual([
      'pine-2',
    ]);
    const all = [other];
    expect(instancesForTimeframe(all, '5m')).toBe(all);
  });
});

function Harness({
  initial,
  onChange,
}: {
  initial: Visibility;
  onChange: (value: Visibility) => void;
}) {
  const [value, setValue] = useState(initial);

  return (
    <IndicatorVisibility
      {...value}
      currentTimeframe="15m"
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
    />
  );
}

describe('IndicatorVisibility component', () => {
  it('applies quick actions, chips and the all-timeframes mode', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Harness
        initial={{ visible: true, timeframes: [] }}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole('status').textContent).toContain('Shown on every timeframe');

    await user.click(screen.getByRole('button', { name: 'Current only' }));
    expect(onChange).toHaveBeenLastCalledWith({ visible: true, timeframes: ['15m'] });
    expect(screen.getByRole('button', { name: /15m/ }).getAttribute('aria-pressed')).toBe(
      'true',
    );

    await user.click(screen.getByRole('button', { name: '1h' }));
    expect(onChange).toHaveBeenLastCalledWith({
      visible: true,
      timeframes: ['15m', '1h'],
    });
    expect(screen.getByRole('status').textContent).toContain('2/24');

    await user.click(screen.getByRole('button', { name: 'This & higher' }));
    expect(onChange.mock.lastCall?.[0].timeframes[0]).toBe('15m');

    await user.click(screen.getByRole('button', { name: 'None' }));
    expect(onChange).toHaveBeenLastCalledWith({ visible: true, timeframes: ['none'] });
    expect(screen.getByRole('status').textContent).toContain('Hidden on this chart');

    await user.click(screen.getByRole('button', { name: 'All timeframes' }));
    expect(onChange).toHaveBeenLastCalledWith({ visible: true, timeframes: [] });
    // Every-timeframe mode needs no chips; Custom starts from the current one.
    expect(screen.queryByRole('button', { name: '1h' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Custom' }));
    expect(onChange).toHaveBeenLastCalledWith({ visible: true, timeframes: ['15m'] });
    await user.click(screen.getByRole('button', { name: 'All timeframes' }));

    await user.click(screen.getByRole('switch', { name: 'Show indicator' }));
    expect(onChange).toHaveBeenLastCalledWith({ visible: false, timeframes: [] });
  });

  it('disables current-timeframe actions without a chart timeframe', () => {
    render(
      <IndicatorVisibility
        visible
        timeframes={[]}
        onChange={() => undefined}
      />,
    );
    expect(
      screen.getByRole('button', { name: 'This & lower' }).hasAttribute('disabled') ||
        screen
          .getByRole('button', { name: 'This & lower' })
          .getAttribute('aria-disabled') === 'true',
    ).toBe(true);
  });
});

describe('Pine settings visibility tab', () => {
  it('edits Pine timeframe visibility under extensions only', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <PineSettings
        instance={pine()}
        timeframe="1h"
        onChange={onChange}
        onClose={() => undefined}
      />,
    );
    await user.click(screen.getByRole('tab', { name: 'Visibility' }));
    await user.click(screen.getByRole('button', { name: 'Current only' }));
    const next = onChange.mock.lastCall?.[0] as IndicatorInstance;
    expect(next.extensions?.visibility).toEqual({ timeframes: ['1h'] });
    expect(next.inputs).toEqual({ length: 14 });
  });
});
