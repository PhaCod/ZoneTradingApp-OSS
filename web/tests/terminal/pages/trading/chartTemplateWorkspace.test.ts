import { storage as localStorage } from '../../../terminal-storage.ts';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  currentTemplateSettingsOwner,
  isCurrentTemplateSettingsKey,
  normalizeTemplateSettingsKey,
} from '../../../../src/features/terminal/pages/trading/chartTemplateWorkspace.ts';

describe('chart template indicator settings', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('remaps exported settings from their original user to the importing user', () => {
    localStorage.setItem('user', JSON.stringify({ id: 'tablet-account' }));
    const owner = currentTemplateSettingsOwner();

    expect(normalizeTemplateSettingsKey('opencharts:ict:demo-user:single', owner)).toBe(
      'opencharts:ict:tablet-account:single',
    );
    expect(
      normalizeTemplateSettingsKey(
        'opencharts:indicator:DYNAMIC_PROFILE:demo-user:single',
        owner,
      ),
    ).toBe('opencharts:indicator:DYNAMIC_PROFILE:tablet-account:single');
    expect(
      isCurrentTemplateSettingsKey(
        'opencharts:indicator:ICT_HTF:tablet-account:single',
        owner,
      ),
    ).toBe(true);
  });

  it('retains legacy local setting keys and ignores malformed setting keys', () => {
    localStorage.removeItem('user');
    const owner = currentTemplateSettingsOwner();

    expect(
      normalizeTemplateSettingsKey(
        'opencharts:indicator:DYNAMIC_PROFILE:local:single',
        owner,
      ),
    ).toBe('opencharts:indicator:DYNAMIC_PROFILE:local:single');
    expect(isCurrentTemplateSettingsKey('opencharts:indicator:broken', owner)).toBe(
      false,
    );
  });
});
