import { render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { ColorPicker } from '../../src/shared/ui/color-picker/ColorPicker.tsx';
import { fireEvent } from '../hero-interactions.ts';

it('edits color through the shared hex editor and updates every controlled consumer', () => {
  function Example() {
    const [value, setValue] = useState('#123456');

    return (
      <>
        <ColorPicker
          label="Color"
          value={value}
          onChange={setValue}
        />
        <output>{value}</output>
      </>
    );
  }

  render(<Example />);
  fireEvent.change(screen.getByRole('button', { name: /^Color$/ }), {
    target: { value: '#abcdef' },
  });
  expect(screen.getByRole('status')).toHaveTextContent('#abcdef');
});
