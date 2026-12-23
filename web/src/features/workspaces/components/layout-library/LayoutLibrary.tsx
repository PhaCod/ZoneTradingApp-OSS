import { useState } from 'react';
import { Check, Layers3, Search, Trash2, X } from 'lucide-react';

import {
  Button,
  Input,
  Modal,
  ScrollArea,
  Tooltip,
} from '../../../../shared/ui/index.ts';

import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { Workspaces } from '../../useWorkspaces.ts';

import './layout-library.css';

export function LayoutLibrary({
  workspace,
  onClose,
}: {
  workspace: Workspaces;
  onClose: () => void;
}) {
  const { t } = useI18n();

  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const normalizedQuery = query.trim().toLocaleLowerCase();

  const filteredItems = workspace.items.filter((item) =>
    item.document.name.toLocaleLowerCase().includes(normalizedQuery),
  );

  const handleDelete = async (id: string) => {
    if (deletingId !== null) {
      return;
    }

    const item = workspace.items.find((record) => record.id === id);

    if (!item || item.dirty || item.revision === 0) {
      return;
    }

    setError('');
    setDeletingId(id);

    try {
      await workspace.remove(id);
      setPendingDelete(null);
    } catch {
      setError(t('workspaceDeleteFailed'));
    } finally {
      setDeletingId(null);
    }
  };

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
      label={t('openLayout')}
      title={t('openLayout')}
      closeLabel={t('close')}
      className="layout-library"
      bodyClassName="layout-library-body"
    >
      {/* Search */}
      <div className="layout-library-search">
        <Search
          size={13}
          strokeWidth={1.7}
          aria-hidden="true"
        />

        <Input
          label={t('searchLayouts')}
          labelHidden
          value={query}
          onChange={(value) => {
            setQuery(value);
            setPendingDelete(null);
          }}
          placeholder={t('searchLayouts')}
          inputProps={{ autoFocus: true }}
        />
      </div>

      {/* Section label */}
      <div className="layout-library-section">
        <span>{t('savedLayouts')}</span>

        <span className="layout-library-count">{filteredItems.length}</span>
      </div>

      {/* Shared ScrollArea */}
      <ScrollArea
        label={t('savedLayouts')}
        className="layout-library-scroll"
        autoPadding
        scrollbarGap={2}
      >
        <div className="layout-library-list">
          {filteredItems.map((item) => {
            const active = item.id === workspace.activeId;
            const confirming = pendingDelete === item.id;
            const deleting = deletingId === item.id;

            const deleteDisabled =
              item.dirty || item.revision === 0 || deletingId !== null;

            const description = item.document.layout.panes
              .map((pane) => `${pane.symbol} · ${pane.timeframe}`)
              .join(' / ');

            return (
              <div
                key={item.id}
                className="layout-library-item"
                data-active={active}
                data-confirming={confirming}
                data-deleting={deleting}
              >
                {/* Workspace selection */}
                <Button
                  variant="ghost"
                  className="layout-library-select"
                  aria-pressed={active}
                  isDisabled={deleting}
                  onPress={() => {
                    workspace.select(item.id);
                    onClose();
                  }}
                >
                  <span
                    className="layout-library-item-icon"
                    aria-hidden="true"
                  >
                    <Layers3
                      size={14}
                      strokeWidth={1.7}
                    />
                  </span>

                  <span className="layout-library-item-text">
                    <strong className="layout-library-item-name">
                      {item.document.name}
                    </strong>

                    {description && (
                      <span className="layout-library-item-meta">{description}</span>
                    )}
                  </span>
                </Button>

                {/* Separator */}
                <span
                  className="layout-library-item-separator"
                  aria-hidden="true"
                />

                {/* Delete actions */}
                <div className="layout-library-item-actions">
                  {confirming ? (
                    <>
                      <Tooltip content={t('confirm')}>
                        <Button
                          variant="ghost"
                          isIconOnly
                          className="
                          layout-library-icon-button
                          layout-library-confirm-button
                        "
                          aria-label={t('confirm')}
                          isDisabled={deleteDisabled}
                          onPress={() => {
                            void handleDelete(item.id);
                          }}
                        >
                          <Check
                            size={13}
                            strokeWidth={1.8}
                          />
                        </Button>
                      </Tooltip>

                      <Tooltip content={t('cancel')}>
                        <Button
                          variant="ghost"
                          isIconOnly
                          className="
                          layout-library-icon-button
                          layout-library-cancel-button
                        "
                          aria-label={t('cancel')}
                          isDisabled={deleting}
                          onPress={() => setPendingDelete(null)}
                        >
                          <X
                            size={13}
                            strokeWidth={1.7}
                          />
                        </Button>
                      </Tooltip>
                    </>
                  ) : (
                    <Tooltip content={t('deleteWorkspace')}>
                      <Button
                        variant="ghost"
                        isIconOnly
                        className="
                        layout-library-icon-button
                        layout-library-delete-button
                      "
                        aria-label={t('deleteWorkspace')}
                        isDisabled={deleteDisabled}
                        onPress={() => {
                          setError('');
                          setPendingDelete(item.id);
                        }}
                      >
                        <Trash2
                          size={13}
                          strokeWidth={1.7}
                        />
                      </Button>
                    </Tooltip>
                  )}
                </div>
              </div>
            );
          })}

          {/* Empty state */}
          {!filteredItems.length && (
            <div className="layout-library-empty">
              <Layers3
                size={22}
                strokeWidth={1.3}
                aria-hidden="true"
              />

              <span>{t('noResults')}</span>
            </div>
          )}
        </div>
      </ScrollArea>

      {/* Error */}
      {error && (
        <p
          role="alert"
          className="layout-library-error"
        >
          {error}
        </p>
      )}
    </Modal>
  );
}
