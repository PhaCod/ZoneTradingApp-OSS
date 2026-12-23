import { useState } from 'react';
import {
  Copy,
  Download,
  FolderOpen,
  Layers3,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Upload,
} from 'lucide-react';

import {
  Button,
  FileButton,
  Input,
  Popover,
  Separator,
} from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { useSession } from '../../../auth/session.ts';
import type { MessageKey } from '../../../../shared/i18n/types.ts';
import type { Workspaces } from '../../useWorkspaces.ts';
import { downloadTemplate, readTemplate } from '../../templates.ts';
import { LayoutLibrary } from '../layout-library/LayoutLibrary.tsx';
import { TemplateLibrary } from '../template-library/TemplateLibrary.tsx';
import { TemplateSaveDialog } from '../template-save-dialog/TemplateSaveDialog.tsx';

import './workspace-menu.css';

export function WorkspaceMenu({
  workspace,
  onRename,
}: {
  workspace: Workspaces;
  onRename: () => void;
}) {
  const { t } = useI18n();
  const session = useSession();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'layouts' | 'templates' | 'save-template' | null>(
    null,
  );
  const [error, setError] = useState('');

  const action = (next: typeof mode) => {
    setOpen(false);
    setMode(next);
  };

  const openRecords = workspace.items.filter(
    (item) =>
      workspace.openIds.includes(item.id) &&
      item.document.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );

  const actions = [
    {
      label: 'newLayout',
      Icon: Plus,
      onPress: () => {
        workspace.create();
        setOpen(false);
      },
    },
    {
      label: 'openLayout',
      Icon: FolderOpen,
      onPress: () => action('layouts'),
    },
    {
      label: 'saveAsTemplate',
      Icon: Save,
      onPress: () => action('save-template'),
    },
    {
      label: 'savedTemplates',
      Icon: Layers3,
      onPress: () => action('templates'),
    },
  ] satisfies {
    label: MessageKey;
    Icon: typeof Plus;
    onPress: () => void;
  }[];

  return (
    <>
      <Popover
        label={t('workspaceMenu')}
        headingHidden
        isOpen={open}
        onOpenChange={setOpen}
        placement="bottom start"
        triggerClassName="workspace-menu-trigger"
        className="workspace-menu"
        contentClassName="workspace-menu-content"
        triggerContent={
          <>
            <Layers3 size={12} />
            <span>{workspace.openIds.length}</span>
          </>
        }
      >
        {/* Search */}
        <div className="workspace-menu-search">
          <Search
            size={14}
            aria-hidden="true"
          />

          <Input
            label={t('searchLayouts')}
            labelHidden
            placeholder={t('searchLayouts')}
            value={query}
            onChange={setQuery}
          />
        </div>

        {/* Open tabs */}
        <p className="workspace-menu-section-label">{t('openTabs')}</p>

        <div className="workspace-menu-tabs">
          {openRecords.map((item) => {
            const active = item.id === workspace.activeId;
            const layout = item.document.layout;

            const pane = layout.panes.find((chart) => chart.id === layout.activePaneId);

            return (
              <Button
                key={item.id}
                variant="ghost"
                className="workspace-menu-tab"
                aria-pressed={active}
                onPress={() => {
                  workspace.select(item.id);
                  setOpen(false);
                }}
              >
                <span
                  className="workspace-menu-tab-icon"
                  aria-hidden="true"
                >
                  <Layers3
                    size={13}
                    strokeWidth={1.7}
                  />
                </span>

                <span className="workspace-menu-tab-text">
                  <strong>{item.document.name}</strong>

                  {pane && (
                    <span>
                      {pane.symbol}
                      <span className="workspace-menu-tab-dot">·</span>
                      {pane.timeframe}
                    </span>
                  )}
                </span>
              </Button>
            );
          })}

          {!openRecords.length && (
            <p className="workspace-menu-empty">{t('noResults')}</p>
          )}
        </div>

        <Separator className="h-[0.5px] mb-1" />

        {/* Main actions */}
        <div className="workspace-menu-actions">
          {actions.map(({ label, Icon, onPress }, index) => (
            <div key={label}>
              {index === 2 && <Separator className="h-[0.5px] mb-1" />}

              <Button
                variant="ghost"
                className="workspace-menu-action"
                onPress={onPress}
              >
                <Icon
                  size={15}
                  strokeWidth={1.7}
                />

                <span className="workspace-menu-action-label">{t(label)}</span>
              </Button>

              {index === 3 && <Separator className="h-[0.5px] mt-1" />}
            </div>
          ))}
        </div>

        {/* Bottom actions - Grid 2x2 */}
        <div className="workspace-menu-action-grid">
          <div className="workspace-menu-action-cell">
            <FileButton
              className="workspace-menu-action"
              label={t('importTemplate')}
              icon={
                <Upload
                  size={15}
                  strokeWidth={1.7}
                />
              }
              onSelect={(file) => {
                void readTemplate(file, t)
                  .then((template) => {
                    workspace.create(false, template.layout);
                    setOpen(false);
                  })
                  .catch((reason) =>
                    setError(reason instanceof Error ? reason.message : t('loadError')),
                  );
              }}
            />
          </div>

          <div className="workspace-menu-action-cell">
            <Button
              variant="ghost"
              className="workspace-menu-action"
              onPress={() =>
                downloadTemplate(
                  workspace.active.document.layout,
                  workspace.active.document.name,
                )
              }
            >
              <Download
                size={15}
                strokeWidth={1.7}
              />

              <span className="workspace-menu-action-label">{t('exportTemplate')}</span>
            </Button>
          </div>

          <div className="workspace-menu-action-cell">
            <Button
              variant="ghost"
              className="workspace-menu-action"
              onPress={() => {
                setOpen(false);
                onRename();
              }}
            >
              <Pencil
                size={15}
                strokeWidth={1.7}
              />

              <span className="workspace-menu-action-label">{t('rename')}</span>
            </Button>
          </div>

          <div className="workspace-menu-action-cell">
            <Button
              variant="ghost"
              className="workspace-menu-action"
              onPress={() => {
                workspace.create(true);
                setOpen(false);
              }}
            >
              <Copy
                size={15}
                strokeWidth={1.7}
              />

              <span className="workspace-menu-action-label">
                {t('duplicateWorkspace')}
              </span>
            </Button>
          </div>
        </div>

        {/* Sync notice */}
        {(workspace.sync === 'offline' || workspace.sync === 'conflict') && (
          <div className="workspace-menu-notice">
            <p role="alert">
              {workspace.syncError
                ? t(workspace.syncError)
                : t('workspaceSyncUnavailable')}
            </p>

            <Button
              variant="secondary"
              className="workspace-menu-sync"
              onPress={() => {
                if (workspace.sync === 'conflict') {
                  void workspace
                    .resolveConflict()
                    .catch((reason) => setError(String(reason)));
                } else {
                  workspace.retry();
                }
              }}
            >
              <RefreshCw
                size={13}
                strokeWidth={1.7}
                aria-hidden="true"
              />

              <span>
                {t(workspace.sync === 'conflict' ? 'saveCopyAndSync' : 'retry')}
              </span>
            </Button>
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="workspace-menu-notice"
          >
            {error}
          </p>
        )}
      </Popover>

      {/* Dialogs */}
      {mode === 'layouts' && (
        <LayoutLibrary
          workspace={workspace}
          onClose={() => setMode(null)}
        />
      )}

      {mode === 'templates' && (
        <TemplateLibrary
          key={session?.user.id ?? 'guest'}
          workspace={workspace}
          onClose={() => setMode(null)}
        />
      )}

      {mode === 'save-template' && (
        <TemplateSaveDialog
          layout={workspace.active.document.layout}
          onClose={() => setMode(null)}
        />
      )}
    </>
  );
}
