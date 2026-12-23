import { useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';

import { Button, Tooltip } from '../../../../shared/ui/index.ts';
import { ControlInput } from '../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { Workspaces } from '../../useWorkspaces.ts';

import { WorkspaceMenu } from '../workspace-menu/WorkspaceMenu.tsx';
import { RenameWorkspaceDialog } from '../rename-workspace-dialog/RenameWorkspaceDialog.tsx';
import { WorkspaceTabOutline } from '../workspace-tab-outline/WorkspaceTabOutline.tsx';

import './workspace-tabs.css';

interface RenameState {
  id: string;
  name: string;
}

export function WorkspaceTabs({ workspace }: { workspace: Workspaces }) {
  const { t } = useI18n();

  const [renaming, setRenaming] = useState<RenameState | null>(null);

  const [inlineRename, setInlineRename] = useState<RenameState | null>(null);

  const inlineInputRef = useRef<HTMLInputElement>(null);

  const inlineRenameId = inlineRename?.id;

  /* ========================================
     Focus workspace tab
     ======================================== */

  const focusTab = (id?: string) => {
    if (!id) {
      return;
    }

    requestAnimationFrame(() => {
      document.getElementById(`workspace-tab-${id}`)?.focus();
    });
  };

  /* ========================================
     Rename dialog
     ======================================== */

  const openRenameDialog = () => {
    setInlineRename(null);

    setRenaming({
      id: workspace.active.id,
      name: workspace.active.document.name,
    });
  };

  const closeRename = () => {
    const id = renaming?.id;

    setRenaming(null);
    focusTab(id);
  };

  /* ========================================
     Inline rename
     ======================================== */

  const startInlineRename = (id: string, name: string) => {
    workspace.select(id);

    setInlineRename({
      id,
      name,
    });
  };

  const cancelInlineRename = (restoreFocus = false) => {
    const id = inlineRename?.id;

    setInlineRename(null);

    if (restoreFocus) {
      focusTab(id);
    }
  };

  const confirmInlineRename = () => {
    if (!inlineRename) {
      return;
    }

    const { id, name } = inlineRename;
    const trimmedName = name.trim();

    // Không cho phép tên rỗng
    if (!trimmedName) {
      inlineInputRef.current?.focus();

      return;
    }

    const item = workspace.items.find((record) => record.id === id);

    // Chỉ rename khi tên thực sự thay đổi
    if (item && item.document.name !== trimmedName) {
      workspace.rename(id, trimmedName);
    }

    setInlineRename(null);
    focusTab(id);
  };

  /* ========================================
     Scroll active workspace into view
     ======================================== */

  useEffect(() => {
    const tab =
      document.getElementById(`workspace-tab-${workspace.activeId}`) ??
      document.getElementById(`workspace-tab-shell-${workspace.activeId}`);

    tab?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
    });
  }, [workspace.activeId]);

  /* ========================================
     Focus inline rename input
     ======================================== */

  useEffect(() => {
    if (!inlineRenameId) {
      return;
    }

    const input = inlineInputRef.current;

    if (!input) {
      return;
    }

    input.focus({ preventScroll: true });
    input.select();
  }, [inlineRenameId]);

  /* ========================================
     Cancel rename if workspace changes
     ======================================== */

  useEffect(() => {
    if (
      inlineRenameId &&
      (workspace.activeId !== inlineRenameId ||
        !workspace.openIds.includes(inlineRenameId))
    ) {
      const frame = requestAnimationFrame(() => setInlineRename(null));

      return () => cancelAnimationFrame(frame);
    }
  }, [inlineRenameId, workspace.activeId, workspace.openIds]);

  return (
    <div className="workspace-navigation">
      {/* Workspace menu */}
      <WorkspaceMenu
        workspace={workspace}
        onRename={openRenameDialog}
      />

      {/* Workspace tabs */}
      <div
        className="workspace-tab-strip"
        role="group"
        aria-label={t('workspaces')}
      >
        {workspace.openIds.map((id) => {
          const item = workspace.items.find((record) => record.id === id);

          if (!item) {
            return null;
          }

          const active = workspace.activeId === id;
          const isRenaming = active && inlineRename?.id === id;

          const syncState = item.dirty ? 'saving' : workspace.sync;

          return (
            <div
              key={id}
              id={`workspace-tab-shell-${id}`}
              className="workspace-tab-shell"
              data-active={active}
              data-renaming={isRenaming}
            >
              {active && <WorkspaceTabOutline />}

              {isRenaming ? (
                /* ========================================
                   Inline rename mode
                   ======================================== */

                <div className="workspace-tab workspace-tab-editing">
                  <span
                    className="workspace-sync-dot"
                    data-state={syncState}
                    aria-hidden="true"
                  />

                  <ControlInput
                    ref={inlineInputRef}
                    id={`workspace-tab-input-${id}`}
                    type="text"
                    className="workspace-tab-rename-input"
                    aria-label={t('workspaceName')}
                    aria-invalid={!inlineRename.name.trim()}
                    value={inlineRename.name}
                    maxLength={100}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => {
                      const value = event.currentTarget.value;

                      setInlineRename((previous) =>
                        previous
                          ? {
                              ...previous,
                              name: value,
                            }
                          : previous,
                      );
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                    }}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                    }}
                    onKeyDown={(event) => {
                      event.stopPropagation();

                      // Hỗ trợ bộ gõ tiếng Việt và IME
                      if (event.nativeEvent.isComposing) {
                        return;
                      }

                      if (event.key === 'Enter') {
                        event.preventDefault();
                        confirmInlineRename();

                        return;
                      }

                      if (event.key === 'Escape') {
                        event.preventDefault();
                        cancelInlineRename(true);
                      }
                    }}
                    onBlur={() => {
                      cancelInlineRename();
                    }}
                  />
                </div>
              ) : (
                /* ========================================
                   Normal tab mode
                   ======================================== */

                <Button
                  variant="ghost"
                  id={`workspace-tab-${id}`}
                  aria-pressed={active}
                  excludeFromTabOrder={!active}
                  aria-controls="workspace-panel"
                  className="workspace-tab"
                  onPress={() => {
                    workspace.select(id);
                  }}
                  onDoubleClick={() => {
                    startInlineRename(id, item.document.name);
                  }}
                  onKeyDown={(event) => {
                    /* F2: Inline rename */

                    if (event.key === 'F2') {
                      event.preventDefault();
                      event.stopPropagation();

                      startInlineRename(id, item.document.name);

                      return;
                    }

                    /* Arrow navigation */

                    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                      event.preventDefault();

                      const index = workspace.openIds.indexOf(id);

                      const direction = event.key === 'ArrowRight' ? 1 : -1;

                      const next =
                        workspace.openIds[
                          (index + direction + workspace.openIds.length) %
                            workspace.openIds.length
                        ]!;

                      workspace.select(next);

                      document.getElementById(`workspace-tab-${next}`)?.focus();
                    }
                  }}
                >
                  <span
                    className="workspace-sync-dot"
                    data-state={syncState}
                    aria-hidden="true"
                  />

                  <span className="workspace-tab-name">{item.document.name}</span>
                </Button>
              )}

              {/* Close tab */}
              <Tooltip content={t('closeTab')}>
                <Button
                  variant="ghost"
                  className="workspace-tab-close"
                  isIconOnly
                  aria-label={`${t('closeTab')} ${item.document.name}`}
                  onPress={() => {
                    if (isRenaming) {
                      setInlineRename(null);
                    }

                    workspace.close(id);
                  }}
                >
                  <X
                    size={12}
                    strokeWidth={1.7}
                  />
                </Button>
              </Tooltip>
            </div>
          );
        })}
      </div>

      {/* Add workspace */}
      <Tooltip content={t('newWorkspace')}>
        <Button
          variant="ghost"
          className="workspace-add-tab"
          isIconOnly
          aria-label={t('newWorkspace')}
          onPress={() => {
            setInlineRename(null);
            workspace.create();
          }}
        >
          <Plus
            size={15}
            strokeWidth={1.7}
          />
        </Button>
      </Tooltip>

      {/* Sync status */}
      <span
        className="sr-only"
        role="status"
      >
        {t(
          workspace.sync === 'saved'
            ? 'savedToCore'
            : workspace.sync === 'saving' || workspace.sync === 'loading'
              ? 'saving'
              : 'syncError',
        )}
      </span>

      {/* Rename dialog - WorkspaceMenu only */}
      {renaming && (
        <RenameWorkspaceDialog
          name={renaming.name}
          onRename={(name) => {
            workspace.rename(renaming.id, name);
          }}
          onClose={closeRename}
        />
      )}
    </div>
  );
}
