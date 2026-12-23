import { useEffect, useState } from 'react';
import {
  Check,
  FolderOpen,
  Layers3,
  LayoutTemplate,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ApiError } from '../../../../shared/api/http.ts';

import {
  Button,
  FileButton,
  Input,
  Modal,
  ScrollArea,
  SkeletonBlock,
  Tooltip,
} from '../../../../shared/ui/index.ts';

import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { workspaceRequest } from '../../api.ts';

import { decodeTemplate, readTemplate, type TemplateRecord } from '../../templates.ts';

import type { Workspaces } from '../../useWorkspaces.ts';

import './template-library.css';

export function TemplateLibrary({
  workspace,
  onClose,
}: {
  workspace: Workspaces;
  onClose: () => void;
}) {
  const { t } = useI18n();

  const [records, setRecords] = useState<TemplateRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const remove = async (item: TemplateRecord) => {
    if (deletingId) {
      return;
    }
    setDeletingId(item.id);
    setError('');
    try {
      await workspaceRequest(`/layout-templates/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
        headers: { 'If-Match': String(item.revision) },
      });
      setRecords((current) => current.filter((record) => record.id !== item.id));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setError(t('templateDeleteConflict'));
        try {
          const values = await workspaceRequest<TemplateRecord[]>('/layout-templates');
          setRecords(values.filter((value) => decodeTemplate(value.document)));
        } catch {
          setError(t('templateDeleteFailed'));
        }
      } else {
        setError(t('templateDeleteFailed'));
      }
    } finally {
      setPendingDelete(null);
      setDeletingId(null);
    }
  };

  useEffect(() => {
    const controller = new AbortController();

    void workspaceRequest<TemplateRecord[]>('/layout-templates', {
      signal: controller.signal,
    })
      .then((values) => {
        if (!controller.signal.aborted) {
          setRecords(values.filter((value) => decodeTemplate(value.document)));

          setLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError(t('templateLibraryLoadFailed'));

          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [t]);

  const normalizedQuery = query.trim().toLocaleLowerCase();

  const filteredRecords = records.filter((item) =>
    item.document.name.toLocaleLowerCase().includes(normalizedQuery),
  );

  return (
    <Modal
      hideTrigger
      hideFooter
      isOpen
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      label={t('savedTemplates')}
      title={t('savedTemplates')}
      closeLabel={t('close')}
      className="template-library"
      bodyClassName="template-library-body"
    >
      {/* Search */}
      <div className="template-library-search">
        <Search
          size={13}
          strokeWidth={1.7}
          aria-hidden="true"
        />

        <Input
          label={t('searchLayouts')}
          labelHidden
          value={query}
          onChange={setQuery}
          placeholder={t('searchLayouts')}
          inputProps={{ autoFocus: true }}
        />
      </div>

      {/* Section label */}
      <div className="template-library-section">
        <span>{t('savedTemplates')}</span>

        {!loading && (
          <span className="template-library-count">{filteredRecords.length}</span>
        )}
      </div>

      {/* Shared ScrollArea */}
      <ScrollArea
        label={t('savedTemplates')}
        className="template-library-scroll"
        aria-busy={loading}
        autoPadding
        scrollbarGap={2}
      >
        {loading ? (
          <div className="template-library-skeleton">
            {Array.from({ length: 4 }, (_, index) => (
              <SkeletonBlock
                key={index}
                height={42}
              />
            ))}
          </div>
        ) : (
          <div className="template-library-list">
            {filteredRecords.map((item) => {
              const chartCount = item.document.layout.panes.length;

              return (
                <div
                  key={item.id}
                  className="template-library-item"
                >
                  {/* Template information */}
                  <div className="template-library-item-info">
                    <span
                      className="template-library-item-icon"
                      aria-hidden="true"
                    >
                      <Layers3
                        size={14}
                        strokeWidth={1.7}
                      />
                    </span>

                    <div className="template-library-item-text">
                      <Tooltip
                        content={item.document.name}
                        inline
                      >
                        <strong className="template-library-item-name">
                          {item.document.name}
                        </strong>
                      </Tooltip>

                      <span className="template-library-item-meta">
                        {chartCount} {t('charts')}
                      </span>
                    </div>
                  </div>

                  {/* Template actions */}
                  <div className="template-library-item-actions">
                    {pendingDelete === item.id ? (
                      <>
                        <Button
                          variant="ghost"
                          isIconOnly
                          className="template-library-action"
                          aria-label={t('confirmDeleteTemplate')}
                          isDisabled={deletingId !== null}
                          onPress={() => {
                            void remove(item);
                          }}
                        >
                          <Check size={13} />
                        </Button>
                        <Button
                          variant="ghost"
                          isIconOnly
                          className="template-library-action"
                          aria-label={t('cancel')}
                          isDisabled={deletingId !== null}
                          onPress={() => setPendingDelete(null)}
                        >
                          <X size={13} />
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="ghost"
                        isIconOnly
                        className="template-library-action"
                        aria-label={`${t('deleteTemplate')}: ${item.document.name}`}
                        isDisabled={deletingId !== null}
                        onPress={() => setPendingDelete(item.id)}
                      >
                        <Trash2 size={13} />
                      </Button>
                    )}
                    {/* Open as new workspace */}
                    <Tooltip content={t('openAsWorkspace')}>
                      <Button
                        variant="ghost"
                        className="
                        template-library-action
                        template-library-open-button
                      "
                        aria-label={t('openAsWorkspace')}
                        isDisabled={deletingId !== null}
                        onPress={() => {
                          workspace.create(false, item.document.layout);

                          onClose();
                        }}
                      >
                        <FolderOpen
                          size={13}
                          strokeWidth={1.7}
                          aria-hidden="true"
                        />

                        <span className="template-library-action-label">
                          {t('openAsWorkspace')}
                        </span>
                      </Button>
                    </Tooltip>

                    {/* Separator */}
                    <span
                      className="template-library-action-separator"
                      aria-hidden="true"
                    />

                    {/* Apply to current workspace */}
                    <Tooltip content={t('applyToWorkspace')}>
                      <Button
                        variant="ghost"
                        className="
                        template-library-action
                        template-library-apply-button
                      "
                        aria-label={t('applyToWorkspace')}
                        isDisabled={deletingId !== null}
                        onPress={() => {
                          workspace.applyLayout(item.document.layout);

                          onClose();
                        }}
                      >
                        <LayoutTemplate
                          size={13}
                          strokeWidth={1.7}
                          aria-hidden="true"
                        />

                        <span className="template-library-action-label">
                          {t('applyToWorkspace')}
                        </span>
                      </Button>
                    </Tooltip>
                  </div>
                </div>
              );
            })}

            {/* Empty state */}
            {!filteredRecords.length && !error && (
              <div className="template-library-empty">
                <Layers3
                  size={22}
                  strokeWidth={1.4}
                  aria-hidden="true"
                />

                <span>{records.length ? t('noResults') : t('noSavedTemplates')}</span>
              </div>
            )}
          </div>
        )}
      </ScrollArea>

      {/* Error */}
      {error && (
        <p
          role="alert"
          className="template-library-error"
        >
          {error}
        </p>
      )}

      {/* Footer separator */}
      <div
        className="template-library-footer-separator"
        aria-hidden="true"
      />

      {/* Footer */}
      <div className="template-library-footer">
        <FileButton
          className="template-library-import-button"
          label={t('importTemplate')}
          icon={
            <Upload
              size={14}
              strokeWidth={1.7}
            />
          }
          onSelect={(file) => {
            setError('');

            void readTemplate(file, t)
              .then((template) => {
                workspace.create(false, template.layout);

                onClose();
              })
              .catch(() => setError(t('templateImportFailed')));
          }}
        />
      </div>
    </Modal>
  );
}
