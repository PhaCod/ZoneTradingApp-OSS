import { Languages } from 'lucide-react';

import { Select } from '../select/Select.tsx';
import type { Loadable } from '../types.ts';
import { useI18n } from '../../i18n/useI18n.ts';
import { cn } from '../../lib/cn.ts';

import './language-control.css';

export function LanguageControl({
  skeleton,
  compact = false,
  className,
}: Loadable & { compact?: boolean; className?: string }) {
  const { locale, setLocale, t } = useI18n();

  return (
    <Select
      label={t('language')}
      labelHidden
      value={locale}
      skeleton={skeleton}
      className={cn(
        'language-control',
        compact && 'language-control--compact',
        className,
      )}
      triggerIcon={compact ? <Languages size={14} /> : undefined}
      options={[
        { value: 'en', label: 'English' },
        { value: 'vi', label: 'Tiếng Việt' },
      ]}
      onChange={(value) => {
        if (value === 'en' || value === 'vi') {
          setLocale(value);
        }
      }}
    />
  );
}
