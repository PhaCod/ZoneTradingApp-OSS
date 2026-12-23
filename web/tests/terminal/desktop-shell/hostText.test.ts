import { describe, expect, it } from 'vitest';

import { formatHostText } from '../../../src/features/desktop-shell/host/hostText.ts';

describe('launcher strings in the app panel', () => {
  const strings = { 'port.in_use': 'Cổng {port} đang được sử dụng.', plain: 'Xin chào' };

  it('fills named placeholders like the launcher translator', () => {
    expect(formatHostText(strings, 'port.in_use', { port: 3000 })).toBe(
      'Cổng 3000 đang được sử dụng.',
    );
    expect(formatHostText(strings, 'plain')).toBe('Xin chào');
  });

  it('keeps unknown keys and placeholders visible instead of inventing text', () => {
    expect(formatHostText(strings, 'missing.key')).toBe('missing.key');
    expect(formatHostText(strings, 'port.in_use')).toBe('Cổng {port} đang được sử dụng.');
  });

  it('shows texts the launcher already translated', () => {
    expect(formatHostText(strings, 'host.text', { text: 'Sai mật khẩu' })).toBe(
      'Sai mật khẩu',
    );
  });
});
