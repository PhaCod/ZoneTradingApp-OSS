import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { storage as localStorage } from '../../../terminal-storage.ts';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DrawingLine,
  DrawingType,
} from '../../../../src/features/terminal/pages/trading/constants.ts';
import { DrawingFloatingToolbar } from '../../../../src/features/terminal/pages/trading/drawing-floating-toolbar/DrawingFloatingToolbar.tsx';
import { DrawingSettingsDialog } from '../../../../src/features/terminal/pages/trading/drawing-settings-dialog/DrawingSettingsDialog.tsx';
import {
  getTemplates,
  saveTemplate,
} from '../../../../src/features/terminal/pages/trading/drawingStyles.ts';

vi.mock('../../../../src/features/terminal/services/store/store.tsx', () => ({
  useAuthStore: { getState: () => ({ user: { id: 'common-controls' } }) },
}));
const types: DrawingType[] = [
  'trendline',
  'horizontal',
  'vertical',
  'channel',
  'rectangle',
  'ellipse',
  'triangle',
  'arrow',
  'text',
  'fibonacci',
  'fibextension',
  'position',
];
const initial: DrawingLine = {
  id: 'drawing',
  type: 'trendline',
  time: 100,
  time2: 200,
  price: 100,
  price2: 120,
  stopPrice: 90,
  targetPrice: 130,
  color: '#ff0000',
  width: 3,
};

function Harness({ type, settings = false }: { type: DrawingType; settings?: boolean }) {
  const [drawing, update] = useState({ ...initial, type });
  const props = { drawing, onUpdate: update, onRemove: () => {} };

  return (
    <>
      {settings ? (
        <DrawingSettingsDialog
          {...props}
          currentTf="5m"
          onClose={() => {}}
        />
      ) : (
        <DrawingFloatingToolbar
          {...props}
          onClone={() => {}}
          onOpenSettings={() => {}}
        />
      )}
      <button
        type="button"
        onClick={() => update({ ...drawing, color: '#000000', width: 5 })}
      >
        Change style
      </button>
      <pre data-testid="state">{JSON.stringify(drawing)}</pre>
    </>
  );
}

const state = () => JSON.parse(screen.getByTestId('state').textContent!) as DrawingLine;
describe('common drawing controls', () => {
  beforeEach(() => localStorage.clear());
  it.each(types)('exposes the full visibility checklist for %s', async (type) => {
    const user = userEvent.setup();
    render(
      <Harness
        type={type}
        settings
      />,
    );
    await user.click(screen.getByRole('tab', { name: 'Visibility' }));
    await user.click(screen.getByRole('checkbox', { name: 'All timeframes' }));
    expect(state().visibleTimeframes).toEqual(['5m']);
    await user.click(screen.getByRole('checkbox', { name: '5m' }));
    expect(state().visibleTimeframes).toEqual([]);
    await user.click(screen.getByRole('checkbox', { name: '1h' }));
    expect(state().visibleTimeframes).toEqual(['1h']);
    await user.click(screen.getByRole('checkbox', { name: 'Show drawing' }));
    expect(state().hidden).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: 'All timeframes' }));
    expect(state().visibleTimeframes).toBeNull();
  });
  it.each(types)(
    'applies a named template directly from the %s toolbar',
    async (type) => {
      saveTemplate('BE', { ...initial, type });
      const user = userEvent.setup();
      render(<Harness type={type} />);
      await user.click(screen.getByRole('button', { name: 'Change style' }));
      await user.click(screen.getByRole('button', { name: 'Drawing templates' }));
      await user.click(screen.getByRole('menuitem', { name: 'BE' }));
      expect(state()).toMatchObject({
        color: '#ff0000',
        width: 3,
        time: 100,
        price: 100,
        stopPrice: 90,
      });
    },
  );
  it('saves from the toolbar, shows the template immediately and restores the default appearance', async () => {
    const user = userEvent.setup();
    render(<Harness type="trendline" />);
    await user.click(screen.getByRole('button', { name: 'Drawing templates' }));
    await user.click(screen.getByRole('menuitem', { name: 'Save drawing template as…' }));
    const input = await screen.findByLabelText('Template name');
    await user.type(input, 'Session level');
    await user.click(screen.getByRole('button', { name: 'Save template' }));
    expect(getTemplates('trendline')[0]?.name).toBe('Session level');
    await user.click(screen.getByRole('button', { name: 'Change style' }));
    await user.click(screen.getByRole('button', { name: 'Drawing templates' }));
    await user.click(screen.getByRole('menuitem', { name: 'Session level' }));
    expect(state().color).toBe('#ff0000');
    await user.click(screen.getByRole('button', { name: 'Drawing templates' }));
    await user.click(
      screen.getByRole('menuitem', { name: 'Apply default drawing template' }),
    );
    expect(state()).toMatchObject({ color: '#2196F3', width: 2, time: 100, price: 100 });
  });
  it('keeps numeric drafts and toolbar selection intact while opening templates', async () => {
    const user = userEvent.setup();
    render(<Harness type="trendline" />);
    await user.click(screen.getByRole('button', { name: 'Extend from current bar' }));
    const bars = screen.getByLabelText('Projection bars');
    fireEvent.change(bars, { target: { value: '25' } });
    fireEvent.blur(bars);
    await user.click(screen.getByRole('button', { name: 'Drawing templates' }));
    await user.keyboard('{Escape}');
    expect(state().extendBars).toBe(25);
  });
  it('saves a template from inside the common settings dialog', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        type="horizontal"
        settings
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Drawing templates' }));
    await user.click(screen.getByRole('menuitem', { name: 'Save drawing template as…' }));
    await user.type(await screen.findByLabelText('Template name'), 'Inside settings');
    await user.click(screen.getByRole('button', { name: 'Save template' }));
    expect(
      screen.getByRole('dialog', { name: 'horizontal settings' }),
    ).toBeInTheDocument();
    expect(getTemplates('horizontal')[0]?.name).toBe('Inside settings');
  });
  it('restores NWOG text, color and placement from the quick template menu', async () => {
    saveTemplate('NWOG', {
      ...initial,
      text: 'NWOG',
      textColor: '#123456',
      textAlign: 'right',
      textPosition: 'below',
      textAlongLine: true,
      textOffsetX: 12,
      textOffsetY: -6,
      fontFamily: 'serif',
      fontSize: 16,
      bold: true,
    });
    const user = userEvent.setup();
    render(<Harness type="trendline" />);
    await user.click(screen.getByRole('button', { name: 'Drawing templates' }));
    await user.click(screen.getByRole('menuitem', { name: 'NWOG' }));
    expect(state()).toMatchObject({
      text: 'NWOG',
      textColor: '#123456',
      textAlign: 'right',
      textPosition: 'below',
      textAlongLine: true,
      textOffsetX: 12,
      textOffsetY: -6,
      fontFamily: 'serif',
      fontSize: 16,
      bold: true,
      price: 100,
      time: 100,
    });
  });
  it('closes the common dialog on Escape without passing the key to chart handlers', async () => {
    const close = vi.fn();
    const key = vi.fn();
    const user = userEvent.setup();
    window.addEventListener('keydown', key);
    render(
      <DrawingSettingsDialog
        drawing={initial}
        currentTf="5m"
        onUpdate={() => {}}
        onRemove={() => {}}
        onClose={close}
      />,
    );
    await user.keyboard('{Escape}');
    expect(close).toHaveBeenCalledOnce();
    expect(key).not.toHaveBeenCalled();
    window.removeEventListener('keydown', key);
  });
});
