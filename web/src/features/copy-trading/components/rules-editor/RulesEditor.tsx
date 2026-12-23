import { useState } from 'react';
import { Trash2 } from 'lucide-react';

import { Button, Input } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { validateRules } from '../../model/mapping.ts';
import type { MappingRules } from '../../types.ts';
import './rules-editor.css';

/** Pairs (data -> trade), prefix and suffix. Validation mirrors Core. */
export function RulesEditor({
  rules,
  onChange,
  isDisabled,
}: {
  rules: MappingRules;
  onChange: (rules: MappingRules) => void;
  isDisabled?: boolean;
}) {
  const { t } = useI18n();
  const [data, setData] = useState('');
  const [trade, setTrade] = useState('');
  const errors = validateRules(rules);
  const add = () => {
    const key = data.trim();
    const value = trade.trim();
    if (!key || !value) {
      return;
    }
    const pairs = Object.fromEntries(
      Object.entries(rules.pairs).filter(
        ([item]) => item.toUpperCase() !== key.toUpperCase(),
      ),
    );
    onChange({ ...rules, pairs: { ...pairs, [key]: value } });
    setData('');
    setTrade('');
  };

  return (
    <div className="rules-editor">
      <div className="rules-editor__affixes">
        <Input
          label={t('copyPrefix')}
          value={rules.prefix}
          isDisabled={isDisabled}
          onChange={(prefix) => onChange({ ...rules, prefix })}
          error={
            errors.some((item) => item.field === 'prefix')
              ? t('copyMappingInvalidAffix')
              : undefined
          }
        />
        <Input
          label={t('copySuffix')}
          value={rules.suffix}
          isDisabled={isDisabled}
          onChange={(suffix) => onChange({ ...rules, suffix })}
          error={
            errors.some((item) => item.field === 'suffix')
              ? t('copyMappingInvalidAffix')
              : undefined
          }
        />
      </div>
      <ul
        className="rules-editor__pairs"
        aria-label={t('copyPairs')}
      >
        {Object.entries(rules.pairs).map(([key, value]) => (
          <li key={key}>
            <span>{key}</span>
            <span aria-hidden="true">→</span>
            <span>{value}</span>
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              aria-label={`${t('copyRemove')} ${key}`}
              isDisabled={isDisabled}
              onPress={() => {
                const pairs = { ...rules.pairs };
                delete pairs[key];
                onChange({ ...rules, pairs });
              }}
            >
              <Trash2
                size={12}
                aria-hidden="true"
              />
            </Button>
          </li>
        ))}
      </ul>
      <div className="rules-editor__add">
        <Input
          label={t('copyDataSymbol')}
          value={data}
          isDisabled={isDisabled}
          onChange={setData}
        />
        <Input
          label={t('copyTradeSymbol')}
          value={trade}
          isDisabled={isDisabled}
          onChange={setTrade}
        />
        <Button
          size="sm"
          variant="secondary"
          isDisabled={isDisabled || !data.trim() || !trade.trim()}
          onPress={add}
        >
          {t('copyAddPair')}
        </Button>
      </div>
      {errors
        .filter((item) => item.field === 'pairs')
        .map((item) => (
          <p
            key={`${item.key}:${item.message}`}
            className="rules-editor__error"
          >
            {item.key ? `${item.key}: ` : ''}
            {t(item.message)}
          </p>
        ))}
    </div>
  );
}
