import { useCallback, useEffect, useState } from 'react';

import { Button, Input, ScrollArea, Select } from '../../../../shared/ui/index.ts';
import { hostCall } from '../../host/hostClient.ts';
import { useHostText } from '../../host/hostText.ts';

const LEVELS = ['INFO', 'WARNING', 'ERROR', 'CRITICAL'] as const;
const LEVEL = /\[(DEBUG|INFO|WARNING|ERROR|CRITICAL)\]/;

/** The launcher log with level filter, search, copy and open file (masked). */
export function LogsTab() {
  const { ht } = useHostText();
  const [level, setLevel] = useState('');
  const [query, setQuery] = useState('');
  const [lines, setLines] = useState<string[]>([]);
  const [info, setInfo] = useState('');

  const reload = useCallback(
    () =>
      void hostCall<{ lines: string[] }>('logs', { level, query }).then(
        (value) => setLines(value.lines),
        () => undefined,
      ),
    [level, query],
  );

  useEffect(() => {
    reload();
    const timer = window.setInterval(reload, 3000);

    return () => window.clearInterval(timer);
  }, [reload]);

  return (
    <div className="app-panel__section app-panel__section--fill">
      <div className="app-panel__inline">
        <Select
          label={ht('logs.level')}
          value={level}
          options={[
            { value: '', label: ht('logs.all') },
            ...LEVELS.map((value) => ({ value, label: value })),
          ]}
          onChange={setLevel}
        />
        <Input
          label={ht('logs.search')}
          value={query}
          onChange={setQuery}
          className="app-panel__grow"
        />
        <Button
          size="sm"
          variant="secondary"
          onPress={reload}
        >
          {ht('logs.reload')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() =>
            void navigator.clipboard.writeText(lines.join('\n')).then(
              () => setInfo(ht('logs.copied', { count: lines.length })),
              () => undefined,
            )
          }
        >
          {ht('logs.copy')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void hostCall('logs_open')}
        >
          {ht('logs.open_file')}
        </Button>
      </div>
      <p className="app-panel__muted">{info || ht('logs.masked')}</p>
      <ScrollArea
        label={ht('tab.logs')}
        className="app-panel__log"
      >
        <pre>
          {lines.map((line, index) => {
            const match = LEVEL.exec(line)?.[1];
            const tone =
              match === 'ERROR' || match === 'CRITICAL'
                ? 'app-panel__log-error'
                : match === 'WARNING'
                  ? 'app-panel__log-warning'
                  : undefined;

            return (
              <span
                key={index}
                className={tone}
              >
                {line}
                {'\n'}
              </span>
            );
          })}
        </pre>
      </ScrollArea>
    </div>
  );
}
