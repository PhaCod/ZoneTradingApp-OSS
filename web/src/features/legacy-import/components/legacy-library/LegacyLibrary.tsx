import { useEffect, useRef, useState } from 'react';
import { ArrowRight, FileJson, Layers3, PenTool } from 'lucide-react';

import {
  Button,
  FileButton,
  Input,
  Modal,
  ScrollArea,
  SkeletonBlock,
  Tabs,
} from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { Workspaces } from '../../../workspaces/useWorkspaces.ts';
import { useLegacyLibrary } from '../../useLegacyLibrary.ts';
import { importLegacyTemplate } from '../../template.ts';
import { getLegacyAnalysis } from '../../api.ts';
import { readLegacyFile } from '../../readFile.ts';
import type { LegacyAnalysisMeta, LegacyImport } from '../../types.ts';
import { saveTemplate } from '../../../workspaces/templates.ts';

import { ImportPreview } from '../import-preview/ImportPreview.tsx';

import './legacy-library.css';

export function LegacyLibrary({
  workspace,
  onClose,
}: {
  workspace: Workspaces;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const source = useLegacyLibrary();
  const [tab, setTab] = useState('templates');
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState<LegacyImport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );
  const active = workspace.active.document.layout;
  const pane = active.panes.find((item) => item.id === active.activePaneId)!;
  const context = { symbol: pane.symbol, timeframe: pane.timeframe };
  const selectAnalysis = (item: LegacyAnalysisMeta) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    void getLegacyAnalysis(item, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) {
          setPreview(value);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError(t('legacyAnalysisUnavailable'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setBusy(false);
        }
      });
  };
  const matches = (name: string) =>
    name.toLocaleLowerCase().includes(query.toLocaleLowerCase());
  const templates = source.library?.templates.filter((item) => matches(item.name)) ?? [];
  const analyses =
    source.library?.analyses.filter((item) => matches(`${item.name} ${item.symbol}`)) ??
    [];
  const close = () => {
    request.current?.abort();
    onClose();
  };

  return (
    <Modal
      hideTrigger
      hideFooter
      isOpen
      onOpenChange={(open) => {
        if (!open) {
          close();
        }
      }}
      label={t('legacyLibrary')}
      title={t('legacyLibrary')}
      closeLabel={t('close')}
      className="legacy-library"
      bodyClassName="legacy-library-body"
    >
      <p className="legacy-library-hint">{t('legacyLibraryHint')}</p>
      {preview ? (
        <ImportPreview
          preview={preview}
          busy={busy}
          onBack={() => {
            setPreview(null);
            setError('');
          }}
          onSaveTemplate={() => {
            setBusy(true);
            setError('');
            void saveTemplate(preview.layout, preview.name, false)
              .then(close)
              .catch(() => setError(t('legacyImportSaveFailed')))
              .finally(() => setBusy(false));
          }}
          onOpen={() => {
            workspace.create(false, preview.layout);
            close();
          }}
        />
      ) : (
        <>
          <Tabs
            label={t('legacyLibrary')}
            value={tab}
            onChange={setTab}
            items={[
              { id: 'templates', label: t('savedTemplates') },
              { id: 'analyses', label: t('savedAnalyses') },
            ]}
          />
          <Input
            label={t('searchLegacyLibrary')}
            labelHidden
            placeholder={t('searchLegacyLibrary')}
            value={query}
            onChange={setQuery}
          />
          <ScrollArea
            label={t('legacyLibrary')}
            className="legacy-library-list"
          >
            {source.loading || busy ? (
              <SkeletonBlock height={160} />
            ) : source.error ? (
              <div className="legacy-library-empty">
                <p role="alert">{t(source.error)}</p>
                <Button onPress={source.retry}>{t('retry')}</Button>
              </div>
            ) : !source.authenticated ? (
              <p className="legacy-library-empty">{t('legacySignInHint')}</p>
            ) : (
              <>
                {tab === 'templates' &&
                  templates.map((item, index) => (
                    <Button
                      key={typeof item.id === 'string' ? item.id : index}
                      variant="ghost"
                      className="legacy-library-item"
                      onPress={() => {
                        setError('');
                        setPreview(importLegacyTemplate(item, context));
                      }}
                    >
                      <Layers3 size={18} />
                      <span>
                        <strong>{item.name}</strong>
                        <span>{t('legacyTemplate')}</span>
                      </span>
                      <ArrowRight size={14} />
                    </Button>
                  ))}
                {tab === 'analyses' &&
                  analyses.map((item) => (
                    <Button
                      key={`${item.symbol}:${item.id}`}
                      variant="ghost"
                      className="legacy-library-item"
                      onPress={() => selectAnalysis(item)}
                    >
                      <PenTool size={18} />
                      <span>
                        <strong>{item.name}</strong>
                        <span>
                          {item.symbol} · {item.timeframe} · {item.drawingCount}{' '}
                          {t('importedDrawings')}
                        </span>
                      </span>
                      <ArrowRight size={14} />
                    </Button>
                  ))}
                {((tab === 'templates' && !templates.length) ||
                  (tab === 'analyses' && !analyses.length)) && (
                  <p className="legacy-library-empty">{t('legacyLibraryEmpty')}</p>
                )}
              </>
            )}
          </ScrollArea>
          <FileButton
            label={t('importLegacyFile')}
            icon={<FileJson size={16} />}
            onSelect={(file) => {
              request.current?.abort();
              const controller = new AbortController();
              request.current = controller;
              setBusy(true);
              setError('');
              void readLegacyFile(file, context, t)
                .then((value) => {
                  if (!controller.signal.aborted) {
                    setPreview(value);
                  }
                })
                .catch((reason) => {
                  if (!controller.signal.aborted) {
                    setError(reason instanceof Error ? reason.message : t('loadError'));
                  }
                })
                .finally(() => {
                  if (!controller.signal.aborted) {
                    setBusy(false);
                  }
                });
            }}
          />
        </>
      )}
      {error && (
        <p
          role="alert"
          className="legacy-import-error"
        >
          {error}
        </p>
      )}
    </Modal>
  );
}
