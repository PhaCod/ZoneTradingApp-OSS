import { CircleCheck, CircleX } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { Button } from '../../../../shared/ui/index.ts';
import { hostCall } from '../../host/hostClient.ts';
import { useHostLanguage, useHostText } from '../../host/hostText.ts';
import type { Mt5Instance, PythonJournalEntry } from '../../host/types.ts';
import { PanelSheet } from '../panel-sheet/PanelSheet.tsx';
import './python-journal-sheet.css';

const REFRESH_MS = 3000;

/**
 * Journal of "Allow Python trading" for one MT5 instance: each step the app
 * took (settings saved with a backup, MT5 closed/started, the Algo Trading
 * command) and Algo Trading changes seen on the connected terminal.
 */
export function PythonJournalSheet({
  instance,
  onClose,
}: {
  instance: Mt5Instance;
  onClose: () => void;
}) {
  const { ht } = useHostText();
  const language = useHostLanguage()?.language ?? 'vi';
  const [entries, setEntries] = useState<PythonJournalEntry[] | null>(null);

  const load = useCallback(
    () =>
      void hostCall<PythonJournalEntry[]>('mt5_python_journal', { id: instance.id }).then(
        setEntries,
        () => setEntries([]),
      ),
    [instance.id],
  );

  useEffect(() => {
    load();
    const timer = window.setInterval(load, REFRESH_MS);

    return () => window.clearInterval(timer);
  }, [load]);

  const time = new Intl.DateTimeFormat(language === 'vi' ? 'vi-VN' : 'en-GB', {
    dateStyle: 'short',
    timeStyle: 'medium',
  });
  const action = (key: string) => {
    const name = `mt5.python.action.${key}`;

    return ht.has(name) ? ht(name) : key;
  };

  return (
    <PanelSheet
      title={`${ht('mt5.python.journal.title')} · ${instance.name}`}
      closeLabel={ht('button.close')}
      onClose={onClose}
      wide
      footer={
        <Button
          size="sm"
          variant="primary"
          onPress={onClose}
        >
          {ht('button.close')}
        </Button>
      }
    >
      {entries && entries.length === 0 ? (
        <p className="python-journal__empty">{ht('mt5.python.journal.empty')}</p>
      ) : (
        <ol
          className="python-journal"
          aria-label={ht('mt5.python.journal.title')}
        >
          {(entries ?? []).map((entry, index) => (
            <li
              key={`${entry.at}:${index}`}
              className="python-journal__row"
              data-ok={entry.ok}
            >
              {entry.ok ? (
                <CircleCheck
                  size={13}
                  className="python-journal__icon"
                  aria-hidden="true"
                />
              ) : (
                <CircleX
                  size={13}
                  className="python-journal__icon"
                  aria-hidden="true"
                />
              )}
              <time
                className="python-journal__time"
                dateTime={new Date(entry.at * 1000).toISOString()}
              >
                {time.format(new Date(entry.at * 1000))}
              </time>
              <span className="python-journal__action">{action(entry.action)}</span>
              {entry.detail && (
                <span className="python-journal__detail">
                  {ht.has(entry.detail) ? ht(entry.detail) : entry.detail}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </PanelSheet>
  );
}
