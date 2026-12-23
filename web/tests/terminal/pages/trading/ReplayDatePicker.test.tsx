import { fireEvent } from '../../../hero-interactions.ts';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ReplayDatePicker } from '../../../../src/features/terminal/pages/trading/replay-date-picker/ReplayDatePicker.tsx';
import {
  calendarMonthDays,
  parseCalendarDate,
} from '../../../../src/features/terminal/pages/trading/replayCalendar.ts';

const value = new Date(2023, 10, 15, 9, 30).getTime();

describe('custom replay calendar', () => {
  it('selects a calendar day and local time without native date controls', () => {
    const onSelect = vi.fn();
    render(
      <ReplayDatePicker
        value={value}
        onSelect={onSelect}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Replay start date' }));
    expect(screen.getByRole('dialog', { name: 'Start replay' })).toBeVisible();
    fireEvent.click(screen.getByRole('gridcell', { name: '20 November 2023' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Start hour' }), {
      target: { value: '14' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Start minute' }), {
      target: { value: '15' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Go to replay date' }));
    expect(onSelect).toHaveBeenCalledWith(new Date(2023, 10, 20, 14, 15).getTime());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(
      screen.getByRole('button', { name: 'Replay start date' }),
    );
  });

  it('validates entered dates and rejects invalid times', () => {
    render(
      <ReplayDatePicker
        value={value}
        onSelect={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Replay start date' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Start date' }), {
      target: { value: '31/02/2024' },
    });
    expect(screen.getByRole('button', { name: 'Go to replay date' })).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Start date' }), {
      target: { value: '29/02/2024' },
    });
    expect(screen.getByRole('button', { name: 'Go to replay date' })).toBeEnabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Start hour' }), {
      target: { value: '25' },
    });
    expect(screen.getByRole('button', { name: 'Go to replay date' })).toBeDisabled();
  });

  it('supports day navigation without sending arrow keys to the chart', () => {
    const keyboard = vi.fn();
    window.addEventListener('keydown', keyboard);
    render(
      <ReplayDatePicker
        value={value}
        onSelect={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Replay start date' }));
    fireEvent.keyDown(screen.getByRole('gridcell', { name: '15 November 2023' }), {
      key: 'ArrowRight',
    });
    expect(screen.getByRole('gridcell', { name: '16 November 2023' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(keyboard).not.toHaveBeenCalled();
    window.removeEventListener('keydown', keyboard);
  });

  it('creates a complete Monday-first leap-year grid', () => {
    const days = calendarMonthDays(2024, 1);
    expect(days).toHaveLength(42);
    expect(days[0]!.getDay()).toBe(1);
    expect(days.some((day) => day.getMonth() === 1 && day.getDate() === 29)).toBe(true);
    expect(parseCalendarDate('29/02/2023')).toBeNull();
  });
});
