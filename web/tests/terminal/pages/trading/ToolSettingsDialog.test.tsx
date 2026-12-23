import type * as StylesModule from '../../../../src/features/terminal/pages/trading/drawingStyles.ts';
import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { storage as localStorage } from '../../../terminal-storage.ts';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineToolOptions } from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/options.ts';
import type { DrawingLine } from '../../../../src/features/terminal/pages/trading/constants.ts';
import { DrawingSettingsDialog } from '../../../../src/features/terminal/pages/trading/drawing-settings-dialog/DrawingSettingsDialog.tsx';
import { ToolOptionSections } from '../../../../src/features/terminal/pages/trading/tool-settings-dialog/ToolOptionControls.tsx';

vi.mock(
  '../../../../src/features/terminal/pages/trading/drawingStyles.ts',
  async (importOriginal) => ({
    ...(await importOriginal<typeof StylesModule>()),
    getTemplates: () => [],
    saveTemplate: vi.fn(),
    setTypeDefault: vi.fn(),
  }),
);

const profile: DrawingLine = {
  id: 'vp',
  type: 'fixed-range-volume-profile',
  price: 100,
  price2: 110,
  time: 1_700_000_000,
  time2: 1_700_003_600,
  color: '#2962ff',
  width: 1.5,
  fillOpacity: 0.4,
  createdTf: '5m',
};

let latest: DrawingLine;
const closed = vi.fn();

function Harness({ initial }: { initial: DrawingLine }) {
  const [drawing, setDrawing] = useState(initial);

  return (
    <DrawingSettingsDialog
      drawing={drawing}
      currentTf="5m"
      onUpdate={(next) => {
        latest = next;
        setDrawing(next);
      }}
      onRemove={() => {}}
      onClose={closed}
    />
  );
}

const commit = (label: string, value: string) => {
  const input = screen.getByLabelText(label);
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
};

describe('geometry tool settings dialog', () => {
  beforeEach(() => {
    localStorage.clear();
    closed.mockReset();
    latest = profile;
  });

  it('routes extra tools to the schema dialog with style, options and no text tab', async () => {
    const user = userEvent.setup();
    render(<Harness initial={profile} />);
    expect(
      screen.getByRole('heading', { name: 'Fixed Range Volume Profile' }),
    ).toBeTruthy();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Style',
      'Coordinates',
      'Visibility',
    ]);
    // Profiles own their row/POC colours; the generic rows are hidden.
    expect(screen.queryByLabelText('Drawing line color')).toBeNull();
    expect(screen.queryByLabelText('Drawing fill opacity')).toBeNull();
    // Worked example: rows layout + row size.
    expect(screen.getByText('Inputs')).toBeTruthy();
    await user.selectOptions(
      screen.getByRole('button', { name: /Rows layout/ }),
      'ticks-per-row',
    );
    expect(latest.toolOptions).toEqual({ rowsLayout: 'ticks-per-row' });
    commit('Row size', '12');
    expect(latest.toolOptions).toEqual({ rowsLayout: 'ticks-per-row', rowSize: 12 });
  });

  it('edits every anchor in Coordinates and respects locked drawings', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness initial={profile} />);
    await user.click(screen.getByRole('tab', { name: 'Coordinates' }));
    commit('Point 1 · Price', '101.5');
    expect(latest.price).toBe(101.5);
    const value = '2024-03-04T05:06:07';
    fireEvent.change(screen.getByLabelText('Point 2 · Bar date and time'), {
      target: { value },
    });
    expect(latest.time2).toBe(Math.round(new Date(value).getTime() / 1000));
    expect(screen.queryByLabelText('Point 3 · Price')).toBeNull();
    unmount();

    render(<Harness initial={{ ...profile, locked: true }} />);
    await user.click(screen.getByRole('tab', { name: 'Coordinates' }));
    expect(screen.getByRole('status').textContent).toMatch(/locked/);
    expect((screen.getByLabelText('Point 1 · Price') as HTMLInputElement).disabled).toBe(
      true,
    );
    expect(
      (screen.getByLabelText('Point 2 · Bar date and time') as HTMLInputElement).disabled,
    ).toBe(true);
  });

  it('Cancel restores the drawing as opened; Ok keeps the live edits', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness initial={profile} />);
    commit('Row size', '8');
    commit('Value area volume', '60');
    expect(latest.toolOptions).toEqual({ rowSize: 8, valueAreaVolume: 60 });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(latest).toEqual(profile);
    expect(closed).toHaveBeenCalledTimes(1);
    unmount();

    render(<Harness initial={profile} />);
    commit('Row size', '8');
    await user.click(screen.getByRole('button', { name: 'Ok' }));
    expect(latest.toolOptions).toEqual({ rowSize: 8 });
  });

  it('keeps the generic line rows for tools that use them', () => {
    // Anchored VWAP draws its VWAP line with the generic colour/width/pattern.
    render(
      <Harness
        initial={{
          id: 'vwap',
          type: 'anchored-vwap',
          price: 100,
          time: 1_700_000_000,
          color: '#ff9800',
        }}
      />,
    );
    expect(screen.getByLabelText('Drawing line color')).toBeTruthy();
    expect(screen.queryByLabelText('Drawing fill opacity')).toBeNull();
    commit('Drawing line width', '3');
    expect(latest.width).toBe(3);
  });

  it('shows the Text tab for text-capable tools', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={{
          id: 'c',
          type: 'callout',
          price: 1,
          price2: 2,
          time: 1,
          time2: 2,
          color: '#2962ff',
          text: 'Callout',
        }}
      />,
    );
    await user.click(screen.getByRole('tab', { name: 'Text' }));
    fireEvent.change(screen.getByLabelText('Drawing text'), {
      target: { value: 'Breakout' },
    });
    expect(latest.text).toBe('Breakout');
  });
});

const ALL_KINDS = defineToolOptions({
  sections: [
    {
      title: 'Everything',
      options: [
        { kind: 'toggle', key: 'show', label: 'Show labels', default: true },
        {
          kind: 'number',
          key: 'count',
          label: 'Count',
          default: 3,
          min: 1,
          max: 9,
          integer: true,
        },
        {
          kind: 'color',
          key: 'area',
          label: 'Value area',
          default: { color: '#2962ff', opacity: 0.3 },
        },
        {
          kind: 'line',
          key: 'poc',
          label: 'POC line',
          default: { color: '#f23645', width: 1, style: 'solid' },
        },
        {
          kind: 'toggle-line',
          key: 'median',
          label: 'Median',
          default: { enabled: false, color: '#787b86', width: 1, style: 'dashed' },
          lineStyle: true,
        },
        {
          kind: 'levels',
          key: 'levels',
          label: 'Level',
          default: [{ value: 0.5, color: '#ff9800', enabled: true }],
        },
        { kind: 'text', key: 'label', label: 'Label text', default: 'VP' },
        {
          kind: 'toggle',
          key: 'hidden',
          label: 'Only with labels',
          default: false,
          visibleWhen: (values) => values.show === false,
        },
      ],
    },
  ],
});

describe('schema option controls', () => {
  it('renders every control kind and writes typed values', async () => {
    const user = userEvent.setup();
    const setValue = vi.fn();
    render(
      <ToolOptionSections
        sections={ALL_KINDS.schema.sections}
        values={ALL_KINDS.defaults()}
        setValue={setValue}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Everything' })).toBeTruthy();
    await user.click(screen.getByLabelText('Show labels'));
    expect(setValue).toHaveBeenLastCalledWith('show', false);
    commit('Count', '4.6');
    expect(setValue).toHaveBeenLastCalledWith('count', 5);
    commit('Value area · Opacity (%)', '50');
    expect(setValue).toHaveBeenLastCalledWith('area', { color: '#2962ff', opacity: 0.5 });
    commit('POC line · Width', '2');
    expect(setValue).toHaveBeenLastCalledWith('poc', {
      color: '#f23645',
      width: 2,
      style: 'solid',
    });
    expect(screen.getByRole('button', { name: /POC line · Line style/ })).toBeTruthy();
    await user.click(screen.getByLabelText('Median · Visible'));
    expect(setValue).toHaveBeenLastCalledWith('median', {
      enabled: true,
      color: '#787b86',
      width: 1,
      style: 'dashed',
    });
    await user.click(screen.getByRole('button', { name: 'Add level' }));
    expect(setValue).toHaveBeenLastCalledWith('levels', [
      { value: 0.5, color: '#ff9800', enabled: true },
      { value: 1.5, color: '#ff9800', enabled: true },
    ]);
    await user.click(screen.getByRole('button', { name: 'Remove Level 1' }));
    expect(setValue).toHaveBeenLastCalledWith('levels', []);
    fireEvent.change(screen.getByLabelText('Label text'), { target: { value: 'POC' } });
    expect(setValue).toHaveBeenLastCalledWith('label', 'POC');
    // Conditional controls stay hidden until their predicate matches.
    expect(screen.queryByLabelText('Only with labels')).toBeNull();
  });
});
