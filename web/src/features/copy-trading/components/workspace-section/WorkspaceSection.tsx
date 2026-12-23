import { useState } from 'react';
import { Plus } from 'lucide-react';

import { Button, Chip } from '../../../../shared/ui/index.ts';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { LayoutLibrary } from '../../../workspaces/components/layout-library/LayoutLibrary.tsx';
import type { Workspaces } from '../../../workspaces/useWorkspaces.ts';
import './workspace-section.css';

/** Workspace list using the existing workspace store actions and layout library. */
export function WorkspaceSection({ workspace }: { workspace: Workspaces }) {
  const { t } = useI18n();
  const [library, setLibrary] = useState(false);

  return (
    <div className="workspace-section">
      <div className="workspace-section__actions">
        <Button
          size="sm"
          variant="secondary"
          onPress={() => workspace.create()}
        >
          <Plus
            size={12}
            aria-hidden="true"
          />
          {t('copyNewWorkspace')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => setLibrary(true)}
        >
          {t('openLayout')}
        </Button>
      </div>
      <ul className="workspace-section__list">
        {workspace.items.map((item) => {
          const active = item.id === workspace.activeId;

          return (
            <li
              key={item.id}
              data-active={active}
            >
              <span className="workspace-section__name">{item.document.name}</span>
              <span className="workspace-section__meta">
                {item.document.layout.panes.length} {t('copyPanes')}
                {item.dirty ? ` · ${t('copyUnsaved')}` : ''}
              </span>
              {active ? (
                <Chip color="accent">{t('copyActive')}</Chip>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => workspace.select(item.id)}
                >
                  {t('copyOpen')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {library && (
        <LayoutLibrary
          workspace={workspace}
          onClose={() => setLibrary(false)}
        />
      )}
    </div>
  );
}
