import { describe, expect, it } from 'vitest';
import { workspaceTabPath } from '../../../src/features/workspaces/components/workspace-tab-outline/path.ts';

describe('workspace tab continuous outline', () => {
  it.each([141, 206, 236])(
    'includes both concave feet in the same stroke at width %s',
    (width) => {
      const path = workspaceTabPath(width, 34);
      expect(path.startsWith('M0.5 33.5 A8 8')).toBe(true);
      expect(path.endsWith(`${width - 0.5} 33.5`)).toBe(true);
      expect(path.match(/A8 8/g)).toHaveLength(2);
      expect(path.match(/M/g)).toHaveLength(1);
      expect(path).not.toMatch(/NaN|Infinity/);
    },
  );
});
