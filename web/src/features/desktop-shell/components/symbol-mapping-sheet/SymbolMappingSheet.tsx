import { useEffect, useState } from 'react';

import { Button, Input, TextArea } from '../../../../shared/ui/index.ts';
import { errorMessage, hostCall, runJob } from '../../host/hostClient.ts';
import { useHostText } from '../../host/hostText.ts';
import type { Mt5Instance } from '../../host/types.ts';
import { PanelSheet } from '../panel-sheet/PanelSheet.tsx';

type Rules = { prefix?: string; suffix?: string; pairs?: Record<string, string> };
type Suggestion = { symbol: string; status: string; candidates: { symbol: string }[] };

function parsePairs(text: string): Record<string, string> {
  const pairs: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) {
      const key = line.slice(0, at).trim();
      const value = line.slice(at + 1).trim();
      if (key && value) {
        pairs[key] = value;
      }
    }
  }

  return pairs;
}

/** Instance-level symbol mapping (users add their own overrides on the web). */
export function SymbolMappingSheet({
  instance,
  onClose,
}: {
  instance: Mt5Instance;
  onClose: () => void;
}) {
  const { ht } = useHostText();
  const [prefix, setPrefix] = useState('');
  const [suffix, setSuffix] = useState('');
  const [pairs, setPairs] = useState('');
  const [result, setResult] = useState('');

  useEffect(() => {
    void hostCall<Rules>('mt5_mapping', { id: instance.id }).then(
      (rules) => {
        setPrefix(rules.prefix ?? '');
        setSuffix(rules.suffix ?? '');
        setPairs(
          Object.entries(rules.pairs ?? {})
            .map(([key, value]) => `${key}=${value}`)
            .join('\n'),
        );
      },
      () => undefined,
    );
  }, [instance.id]);

  const save = async () => {
    try {
      await hostCall('mt5_mapping_save', {
        id: instance.id,
        rules: { prefix, suffix, pairs: parsePairs(pairs) },
      });
      onClose();
    } catch (error) {
      setResult(ht.message(errorMessage(error)));
    }
  };

  const suggest = async () => {
    const symbols = pairs
      .split('\n')
      .map((line) => line.split('=')[0]?.trim() ?? '')
      .filter(Boolean);
    if (!symbols.length) {
      setResult(ht('mt5.mapping.suggest_hint'));

      return;
    }
    try {
      const rows = await runJob<Suggestion[]>('mt5_mapping_suggest', {
        id: instance.id,
        symbols,
      });
      setResult(
        rows
          .map((row) =>
            ht(`mt5.mapping.status.${row.status}`, {
              symbol: row.symbol,
              names: row.candidates.map((item) => item.symbol).join(', ') || '—',
            }),
          )
          .join('\n'),
      );
    } catch (error) {
      setResult(ht.message(errorMessage(error)));
    }
  };

  return (
    <PanelSheet
      title={ht('mt5.mapping.title', { name: instance.name })}
      closeLabel={ht('button.cancel')}
      onClose={onClose}
      footer={
        <>
          <Button
            size="sm"
            variant="ghost"
            onPress={onClose}
          >
            {ht('button.cancel')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onPress={() => void suggest()}
          >
            {ht('mt5.mapping.suggest')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            onPress={() => void save()}
          >
            {ht('button.save')}
          </Button>
        </>
      }
    >
      <div className="app-panel__grid">
        <Input
          label={ht('mt5.mapping.prefix')}
          value={prefix}
          onChange={setPrefix}
        />
        <Input
          label={ht('mt5.mapping.suffix')}
          value={suffix}
          onChange={setSuffix}
        />
      </div>
      <TextArea
        label={ht('mt5.mapping.pairs')}
        value={pairs}
        onChange={setPairs}
        inputProps={{ rows: 8, spellCheck: false }}
      />
      <p className="app-panel__text">{result || ht('mt5.mapping.help')}</p>
    </PanelSheet>
  );
}
