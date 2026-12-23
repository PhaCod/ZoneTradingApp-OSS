import { userEvent } from '../../../hero-interactions.ts';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';

import { describe, expect, it } from 'vitest';
import { SessionTimePicker } from '../../../../src/features/terminal/pages/trading/session-time-picker/SessionTimePicker.tsx';

function Harness() {
  const [value, setValue] = useState('2000-0000:23456');

  return (
    <>
      <SessionTimePicker
        label="Asia hours"
        value={value}
        onChange={setValue}
      />
      <output>{value}</output>
    </>
  );
}

describe('session clock', () => {
  it('keeps cancelled drafts out of saved settings, supports exact minutes and weekdays', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Asia hours' }));
    await user.click(screen.getByRole('button', { name: '22 hours' }));
    await user.click(screen.getByRole('button', { name: '35 minutes' }));
    await user.click(screen.getByRole('button', { name: 'Increase minutes' }));
    await user.click(screen.getByRole('button', { name: 'Su' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('status')).toHaveTextContent('2000-0000:23456');
    await user.click(screen.getByRole('button', { name: 'Asia hours' }));
    expect(screen.getByRole('button', { name: 'Start hours' })).toHaveTextContent('20');
    await user.click(screen.getByRole('button', { name: '22 hours' }));
    await user.click(screen.getByRole('button', { name: '35 minutes' }));
    await user.click(screen.getByRole('button', { name: 'Increase minutes' }));
    await user.click(screen.getByRole('button', { name: 'Su' }));
    await user.click(screen.getByRole('button', { name: 'Apply hours' }));
    expect(screen.getByRole('status')).toHaveTextContent('2236-0000:123456');
  });
});
