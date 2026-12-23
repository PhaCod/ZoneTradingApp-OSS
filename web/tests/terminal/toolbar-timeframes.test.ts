import { describe, expect, it } from 'vitest';
import {
  toolbarTimeframes,
  DEFAULT_TOOLBAR_TIMEFRAMES,
} from '../../src/features/terminal/pages/trading/toolbar-timeframes/model.ts';

describe('configured toolbar intervals', () => {
  it('uses common defaults and only exposes explicitly selected extra intervals', () => {
    expect(toolbarTimeframes()).not.toContain('2m');
    expect(toolbarTimeframes(JSON.stringify(['1m', '2m', '12h']))).toEqual([
      '1m',
      '2m',
      '12h',
    ]);
    expect(toolbarTimeframes(JSON.stringify(['1m']), '8h')).toEqual(['1m', '8h']);
  });
  it('deduplicates, sorts, rejects unknown values and keeps a usable default list', () => {
    expect(toolbarTimeframes(JSON.stringify(['2m', '1m', '2m', 'bogus']))).toEqual([
      '1m',
      '2m',
    ]);
    for (const value of ['not-json', '[]', 'null', '"2m"']) {
      expect(toolbarTimeframes(value)).toEqual(JSON.parse(DEFAULT_TOOLBAR_TIMEFRAMES));
    }
  });
});
