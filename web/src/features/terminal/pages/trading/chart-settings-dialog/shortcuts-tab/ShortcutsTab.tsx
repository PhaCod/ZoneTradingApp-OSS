import { RotateCcw, X } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';

import { useI18n } from '../../../../../../shared/i18n/useI18n.ts';
import type { MessageKey } from '../../../../../../shared/i18n/types.ts';
import { Alert, Button, Input } from '../../../../../../shared/ui/index.ts';
import { PreferencesSyncStatus } from '../../../../../account-preferences/index.ts';
import {
  assignShortcut,
  checkChord,
  drawingToolActionId,
  formatChord,
  getShortcutDefinition,
  resetAllShortcuts,
  resetShortcut,
  setShortcutBinding,
  SHORTCUT_DEFINITIONS,
  SHORTCUT_GROUPS,
  useShortcutBindings,
  type KeyChord,
  type ShortcutDefinition,
  type ShortcutGroup,
} from '../../../../../keyboard-shortcuts/index.ts';
import { useTerminalText } from '../../../../i18n/useTerminalText.ts';
import { ALL_DRAWING_TOOLS } from '../../drawingToolCatalog.ts';
import { ChordRecorder } from './chord-recorder/ChordRecorder.tsx';

import './shortcuts-tab.css';

const GROUP_LABELS: Record<ShortcutGroup, MessageKey> = {
  navigation: 'shortcutsGroupNavigation',
  chart: 'shortcutsGroupChart',
  drawing: 'shortcutsGroupDrawing',
  tools: 'shortcutsGroupTools',
  replay: 'shortcutsGroupReplay',
};

const RESERVED_MESSAGES: Record<string, MessageKey> = {
  browser: 'shortcutReservedBrowser',
  typing: 'shortcutReservedTyping',
  text: 'shortcutReservedText',
  fixed: 'shortcutReservedFixed',
};

interface Row {
  definition: ShortcutDefinition;
  label: string;
}

interface Pending {
  id: string;
  chord: KeyChord;
  conflicts: string[];
}

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLocaleLowerCase();
}

/** Rebind app keyboard shortcuts; overrides sync through account preferences. */
export function ShortcutsTab() {
  const { t } = useI18n();
  const text = useTerminalText();
  const bindings = useShortcutBindings();
  const [query, setQuery] = useState('');
  const [recording, setRecording] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);

  const rows = useMemo<Row[]>(() => {
    const toolDefinitions = ALL_DRAWING_TOOLS.filter(
      ({ tool }, index, all) =>
        tool !== 'measure' && all.findIndex((item) => item.tool === tool) === index,
    )
      .map(({ tool, label }) => {
        const definition = getShortcutDefinition(drawingToolActionId(tool));

        return definition ? { definition, label: text(label) } : null;
      })
      .filter((row): row is Row => row !== null);

    return [
      ...SHORTCUT_DEFINITIONS.filter((definition) => !definition.tool).map(
        (definition) => ({
          definition,
          label: definition.labelKey ? t(definition.labelKey) : definition.id,
        }),
      ),
      ...toolDefinitions,
    ];
  }, [t, text]);

  const labelOf = useCallback(
    (id: string) => rows.find((row) => row.definition.id === id)?.label ?? id,
    [rows],
  );

  const chordLabel = useCallback(
    (id: string) =>
      bindings
        .get(id)
        .map((chord) => formatChord(chord))
        .join(' / '),
    [bindings],
  );

  const visible = useMemo(() => {
    const needle = normalize(query.trim());
    if (!needle) {
      return rows;
    }

    return rows.filter((row) =>
      normalize(
        `${row.label} ${chordLabel(row.definition.id)} ${row.definition.display ?? ''}`,
      ).includes(needle),
    );
  }, [chordLabel, query, rows]);

  const record = (id: string, chord: KeyChord | null) => {
    setRecording(null);
    setError(null);
    setPending(null);
    if (!chord) {
      setShortcutBinding(id, []);

      return;
    }
    const check = checkChord(id, chord, bindings.bindings);
    if (check.kind === 'reserved') {
      setError({
        id,
        message: t(RESERVED_MESSAGES[check.reason]!).replace(
          '{chord}',
          formatChord(chord),
        ),
      });

      return;
    }
    if (check.kind === 'conflict') {
      setPending({ id, chord, conflicts: check.ids });

      return;
    }
    assignShortcut(id, chord);
  };
  const stopRecording = useCallback(() => setRecording(null), []);

  return (
    <div className="shortcut-settings">
      <PreferencesSyncStatus />
      <div className="shortcut-settings__toolbar">
        <div className="shortcut-settings__search">
          <Input
            label={t('shortcutsSearch')}
            labelHidden
            placeholder={t('shortcutsSearch')}
            value={query}
            onChange={setQuery}
            className="shortcut-settings__search-field"
            inputProps={{ autoComplete: 'off', spellCheck: false }}
          />
        </div>
        <Button
          size="sm"
          variant="tertiary"
          className="shortcut-settings__reset-all"
          onPress={() => {
            setPending(null);
            setError(null);
            resetAllShortcuts();
          }}
        >
          <RotateCcw
            size={12}
            strokeWidth={1.7}
            aria-hidden="true"
          />
          {t('shortcutResetAll')}
        </Button>
      </div>
      {recording && <p className="shortcut-settings__hint">{t('shortcutRecordHint')}</p>}
      {pending && (
        <Alert
          status="warning"
          title={t('shortcutConflict')
            .replace('{chord}', formatChord(pending.chord))
            .replace('{action}', pending.conflicts.map(labelOf).join(', '))}
          action={{
            label: t('shortcutReplace'),
            onPress: () => {
              assignShortcut(pending.id, pending.chord, pending.conflicts);
              setPending(null);
            },
          }}
          onDismiss={() => setPending(null)}
          dismissLabel={t('shortcutCancel')}
          className="shortcut-settings__alert"
        >
          {labelOf(pending.id)}
        </Alert>
      )}
      {error && (
        <Alert
          status="danger"
          title={error.message}
          onDismiss={() => setError(null)}
          dismissLabel={t('close')}
          className="shortcut-settings__alert"
        >
          {labelOf(error.id)}
        </Alert>
      )}
      {!visible.length && (
        <p className="shortcut-settings__empty">{t('shortcutsNoResults')}</p>
      )}
      {SHORTCUT_GROUPS.map((group) => {
        const groupRows = visible.filter((row) => row.definition.group === group);
        if (!groupRows.length) {
          return null;
        }

        return (
          <section
            key={group}
            className="shortcut-settings__group"
            aria-label={t(GROUP_LABELS[group])}
          >
            <h3 className="chart-settings-dialog__group-title">
              {t(GROUP_LABELS[group])}
            </h3>
            {groupRows.map(({ definition, label }) => {
              const id = definition.id;
              const value = chordLabel(id);

              return (
                <div
                  key={id}
                  className="chart-settings-dialog__row shortcut-settings__row"
                  data-shortcut={id}
                >
                  <div className="chart-settings-dialog__row-copy">
                    <div className="chart-settings-dialog__label">{label}</div>
                  </div>
                  <div className="chart-settings-dialog__row-controls shortcut-settings__controls">
                    {definition.rebindable ? (
                      <>
                        <ChordRecorder
                          actionLabel={label}
                          value={value}
                          recording={recording === id}
                          onStart={() => {
                            setPending(null);
                            setError(null);
                            setRecording(id);
                          }}
                          onRecord={(chord) => record(id, chord)}
                          onCancel={stopRecording}
                        />
                        <Button
                          isIconOnly
                          size="sm"
                          variant="ghost"
                          className="shortcut-settings__icon"
                          aria-label={`${t('shortcutReset')}: ${label}`}
                          isDisabled={!bindings.isOverridden(id)}
                          onPress={() => resetShortcut(id)}
                        >
                          <RotateCcw
                            size={12}
                            strokeWidth={1.7}
                            aria-hidden="true"
                          />
                        </Button>
                        <Button
                          isIconOnly
                          size="sm"
                          variant="ghost"
                          className="shortcut-settings__icon"
                          aria-label={`${t('shortcutUnbind')}: ${label}`}
                          isDisabled={!value}
                          onPress={() => setShortcutBinding(id, [])}
                        >
                          <X
                            size={12}
                            strokeWidth={1.7}
                            aria-hidden="true"
                          />
                        </Button>
                      </>
                    ) : (
                      <span className="shortcut-settings__fixed">
                        <kbd>{definition.display}</kbd>
                        <span>{t('shortcutFixed')}</span>
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
