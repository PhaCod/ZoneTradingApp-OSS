import { lazy, Suspense, useState, type ReactNode } from 'react';
import { SkeletonBlock } from '../../../../shared/ui/index.ts';
import { AssistantWorkspaceContext } from './context.ts';
import './assistant-workspace.css';

const AssistantPanel = lazy(() =>
  import('../assistant-panel/AssistantPanel.tsx').then((module) => ({
    default: module.AssistantPanel,
  })),
);

export function AssistantWorkspace({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  return (
    <AssistantWorkspaceContext.Provider
      value={{ open, toggle: () => setOpen((value) => !value) }}
    >
      <div className="assistant-workspace">
        <div className="assistant-workspace__terminal">{children}</div>
        {open && (
          <aside className="assistant-workspace__panel">
            <Suspense fallback={<SkeletonBlock height="100%" />}>
              <AssistantPanel onClose={() => setOpen(false)} />
            </Suspense>
          </aside>
        )}
      </div>
    </AssistantWorkspaceContext.Provider>
  );
}
