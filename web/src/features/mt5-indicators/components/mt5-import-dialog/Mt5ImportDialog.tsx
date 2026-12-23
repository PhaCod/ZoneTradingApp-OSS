import { FileCode2, FileSliders, FileX2, Plus, Trash2, Upload, X } from 'lucide-react';
import { useContext, useEffect, useMemo, useState, type DragEvent } from 'react';

import { notifications } from '../../../../shared/lib/notifications.ts';
import { Button, FileButton, ScrollArea, Tooltip } from '../../../../shared/ui/index.ts';
import { IndicatorSettingsFrame } from '../../../indicators/components/indicator-settings-frame/IndicatorSettingsFrame.tsx';
import { TerminalIndicatorContext } from '../../../terminal/integration/IndicatorContext.tsx';
import { useTerminalText } from '../../../terminal/i18n/useTerminalText.ts';
import { removeMt5Indicator } from '../../model/api.ts';
import { isMt5File, pairDroppedFiles } from '../../model/importFiles.ts';
import {
  createMt5Instance,
  isMt5Indicator,
  mt5LibraryId,
} from '../../model/instances.ts';
import { removeFromMt5Library, useMt5Library } from '../../model/library.ts';
import { useMt5Import } from '../mt5-import-button/useMt5Import.ts';
import { MT5_IMPORT_EVENT } from './events.ts';
import './mt5-import-dialog.css';

const ACCEPTED = ['.ex5', '.set'];

/** Opens the import dialog of its pane on `openMt5Import(paneId)`. */
export function Mt5ImportHost({ paneId }: { paneId: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = (event: Event) => {
      if ((event as CustomEvent<{ paneId: string }>).detail?.paneId === paneId) {
        setOpen(true);
      }
    };
    window.addEventListener(MT5_IMPORT_EVENT, show);

    return () => window.removeEventListener(MT5_IMPORT_EVENT, show);
  }, [paneId]);

  return open ? (
    <Mt5ImportDialog
      paneId={paneId}
      onClose={() => setOpen(false)}
    />
  ) : null;
}

/**
 * Import MT5 indicators: explains what is supported (.ex5 indicators, optional
 * .set presets), previews how presets pair with indicators, and lists the
 * account's uploaded indicators to add again.
 */
function Mt5ImportDialog({ paneId, onClose }: { paneId: string; onClose: () => void }) {
  const text = useTerminalText();
  const context = useContext(TerminalIndicatorContext);
  const library = useMt5Library(true);
  const { importFiles, busy } = useMt5Import(paneId, true);
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const pane = context?.layout.panes.find((item) => item.id === paneId);
  const { pairs, loose } = useMemo(() => pairDroppedFiles(files), [files]);
  const unsupported = files.filter((file) => !isMt5File(file.name));

  const stage = (next: readonly File[]) =>
    setFiles((current) => {
      const names = new Set(next.map((file) => file.name));

      return [...current.filter((file) => !names.has(file.name)), ...next];
    });
  const unstage = (file: File) =>
    setFiles((current) => current.filter((item) => item !== file));

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setOver(false);
    stage(Array.from(event.dataTransfer.files));
  };

  const add = (id: string, name: string) => {
    if (!context || !pane) {
      return;
    }
    context.onChange(pane.id, [...pane.indicators, createMt5Instance({ id, name })]);
    notifications.success(
      text('MT5 indicators'),
      `${name}: ${text('added to the chart')}`,
    );
  };

  const remove = async (id: string, name: string) => {
    try {
      await removeMt5Indicator(id);
      removeFromMt5Library(id);
    } catch {
      notifications.error(
        text('MT5 indicators'),
        `${name}: ${text('could not be removed')}`,
      );
    }
  };

  const inUse = new Set(
    (pane?.indicators ?? []).filter(isMt5Indicator).map((item) => mt5LibraryId(item)),
  );
  const ready = pairs.length + loose.length;
  const fileRow = (
    file: File,
    kind: 'indicator' | 'preset' | 'unsupported',
    note: string,
    nested = false,
  ) => (
    <li
      key={`${kind}:${file.name}`}
      className="mt5-import__row"
      data-kind={kind}
      data-nested={nested || undefined}
    >
      <FileIcon kind={kind} />
      <span className="mt5-import__name">{file.name}</span>
      <span className="mt5-import__note">{note}</span>
      <Button
        variant="ghost"
        isIconOnly
        size="sm"
        className="mt5-import__icon"
        aria-label={`${text('Remove')} ${file.name}`}
        onPress={() => unstage(file)}
      >
        <X size={12} />
      </Button>
    </li>
  );

  return (
    <IndicatorSettingsFrame
      title={text('Import MT5 indicator')}
      description={text(
        'Runs in the MT5 terminal of this chart. Supported: compiled indicators (.ex5) and their presets (.set).',
      )}
      className="mt5-import"
      onClose={onClose}
      doneLabel={text('Close')}
    >
      <ScrollArea
        label={text('Import MT5 indicator')}
        className="mt5-import__scroll"
        autoPadding
        scrollbarGap={2}
      >
        <div className="mt5-import__body">
          <div
            className="mt5-import__drop"
            data-over={over}
            data-testid="mt5-import-drop"
            onDragOver={(event) => {
              event.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={onDrop}
          >
            <span className="mt5-import__drop-icon">
              <Upload
                size={16}
                aria-hidden="true"
              />
            </span>
            <strong className="mt5-import__drop-text">
              {text('Drop .ex5 and .set files here')}
            </strong>
            <FileButton
              label={text('Choose files')}
              className="mt5-import__choose"
              acceptedFileTypes={ACCEPTED}
              allowsMultiple
              onSelectFiles={stage}
            />
          </div>

          <ul className="mt5-import__formats">
            <li>
              <span className="mt5-import__ext">.ex5</span>
              <span>
                {text(
                  'Compiled MT5 indicator (required). Source .mq5 files are not supported.',
                )}
              </span>
            </li>
            <li>
              <span className="mt5-import__ext">.set</span>
              <span>
                {text(
                  'Input preset (optional). Add it with the .ex5 of the same name, or alone to update that indicator on this chart.',
                )}
              </span>
            </li>
          </ul>

          {files.length > 0 && (
            <section className="mt5-import__section">
              <header className="mt5-import__section-head">
                <h3>{text('Ready to import')}</h3>
                <span className="mt5-import__count">{files.length}</span>
              </header>
              <ul
                className="mt5-import__list"
                aria-label={text('Ready to import')}
              >
                {pairs.map(({ indicator, preset }) => [
                  fileRow(indicator, 'indicator', text('Indicator')),
                  preset &&
                    fileRow(
                      preset,
                      'preset',
                      text('Preset of the indicator above'),
                      true,
                    ),
                ])}
                {loose.map((preset) =>
                  fileRow(
                    preset,
                    'preset',
                    text('Updates the matching indicator on this chart'),
                  ),
                )}
                {unsupported.map((file) =>
                  fileRow(file, 'unsupported', text('Not supported')),
                )}
              </ul>
              <div className="mt5-import__actions">
                <Button
                  variant="ghost"
                  size="sm"
                  isDisabled={busy}
                  onPress={() => setFiles([])}
                >
                  {text('Clear list')}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  isDisabled={busy || ready === 0}
                  onPress={() =>
                    void importFiles(files).then((done) => {
                      if (done) {
                        setFiles([]);
                      }
                    })
                  }
                >
                  {busy ? text('Uploading MT5 indicator…') : text('Import to this chart')}
                </Button>
              </div>
            </section>
          )}

          <section className="mt5-import__section">
            <header className="mt5-import__section-head">
              <h3>{text('Your MT5 indicators')}</h3>
              <span className="mt5-import__count">{library.length}</span>
            </header>
            {library.length ? (
              <ul
                className="mt5-import__list"
                aria-label={text('Your MT5 indicators')}
              >
                {library.map((item) => (
                  <li
                    key={item.id}
                    className="mt5-import__row"
                    data-kind="indicator"
                  >
                    <FileIcon kind="indicator" />
                    <span className="mt5-import__name">{item.name}</span>
                    {inUse.has(item.id) && (
                      <span className="mt5-import__badge">{text('On this chart')}</span>
                    )}
                    <Tooltip
                      content={text('Add to this chart')}
                      inline
                    >
                      <Button
                        variant="ghost"
                        isIconOnly
                        size="sm"
                        className="mt5-import__icon"
                        aria-label={`${text('Add to this chart')}: ${item.name}`}
                        onPress={() => add(item.id, item.name)}
                      >
                        <Plus size={13} />
                      </Button>
                    </Tooltip>
                    <Tooltip
                      content={text('Remove from your library')}
                      inline
                    >
                      <Button
                        variant="ghost"
                        isIconOnly
                        size="sm"
                        className="mt5-import__icon"
                        data-danger
                        aria-label={`${text('Remove from your library')}: ${item.name}`}
                        onPress={() => void remove(item.id, item.name)}
                      >
                        <Trash2 size={13} />
                      </Button>
                    </Tooltip>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt5-import__empty">
                {text('No MT5 indicator uploaded yet.')}
              </p>
            )}
          </section>
        </div>
      </ScrollArea>
    </IndicatorSettingsFrame>
  );
}

function FileIcon({ kind }: { kind: 'indicator' | 'preset' | 'unsupported' }) {
  const Icon =
    kind === 'preset' ? FileSliders : kind === 'unsupported' ? FileX2 : FileCode2;

  return (
    <Icon
      size={14}
      className="mt5-import__file-icon"
      aria-hidden="true"
    />
  );
}
