import { Monitor, Moon, Sun } from 'lucide-react';

import { Select } from '../select/Select.tsx';
import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { Loadable } from '../types.ts';
import { useTheme } from '../../theme/useTheme.ts';
import { useI18n } from '../../i18n/useI18n.ts';
import { cn } from '../../lib/cn.ts';

import './theme-control.css';

export function ThemeControl({
  skeleton,
  compact = false,
  className,
}: Loadable & { compact?: boolean; className?: string }) {
  const { preference, setPreference } = useTheme();
  const { t } = useI18n();
  if (skeleton) {
    return (
      <SkeletonBlock
        width={compact ? 36 : 110}
        height={compact ? 36 : undefined}
      />
    );
  }
  const Icon = preference === 'system' ? Monitor : preference === 'dark' ? Moon : Sun;

  return (
    <Select
      label={t('mode')}
      labelHidden
      value={preference}
      className={cn('theme-control', compact && 'theme-control--compact', className)}
      triggerIcon={compact ? <Icon size={14} /> : undefined}
      options={[
        { value: 'system', label: t('system') },
        { value: 'light', label: t('light') },
        { value: 'dark', label: t('dark') },
      ]}
      onChange={(next) => {
        if (next === 'system' || next === 'light' || next === 'dark') {
          setPreference(next);
        }
      }}
    />
  );
}
