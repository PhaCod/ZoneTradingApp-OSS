import { Bot, Briefcase, CandlestickChart, Layers, type LucideIcon } from 'lucide-react';

import { cn } from '../../lib/cn.ts';
import { navigate, useNavigation } from '../../navigation/navigation.ts';
import { Button } from '../button/Button.tsx';

export type TopWorkspaceTab = 'chart' | 'portfolio' | 'strategies' | 'agent';

export interface TopWorkspaceNavProps {
  active?: TopWorkspaceTab;
  className?: string;
}

interface WorkspaceNavItem {
  id: TopWorkspaceTab;
  label: string;
  href: string;
  icon: LucideIcon;
}

const WORKSPACE_NAV_ITEMS: readonly WorkspaceNavItem[] = [
  { id: 'chart', label: 'Chart', href: '/chart', icon: CandlestickChart },
  { id: 'portfolio', label: 'Portfolio', href: '/portfolio', icon: Briefcase },
  { id: 'strategies', label: 'Strategies', href: '/strategies', icon: Layers },
  { id: 'agent', label: 'AI Agent', href: '/agent-console', icon: Bot },
];

function resolveActiveTab(pathname: string): TopWorkspaceTab {
  if (pathname.startsWith('/portfolio')) {
    return 'portfolio';
  }
  if (pathname.startsWith('/strategies')) {
    return 'strategies';
  }
  if (pathname.startsWith('/agent-console')) {
    return 'agent';
  }

  return 'chart';
}

export function TopWorkspaceNav({ active, className }: TopWorkspaceNavProps) {
  const { path } = useNavigation();
  const currentTab: TopWorkspaceTab =
    active ??
    resolveActiveTab(typeof window !== 'undefined' ? window.location.pathname : path);

  return (
    <nav
      aria-label="Workspace navigation"
      className={cn(
        'inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface)]/80 p-0.5',
        className,
      )}
    >
      {WORKSPACE_NAV_ITEMS.map(({ id, label, href, icon: Icon }) => {
        const isActive = currentTab === id;

        return (
          <Button
            key={id}
            type="button"
            size="sm"
            variant={isActive ? 'secondary' : 'ghost'}
            aria-current={isActive ? 'page' : undefined}
            data-active={isActive ? 'true' : 'false'}
            onPress={() => navigate(href)}
            className={cn(
              'h-6 min-w-0 cursor-pointer gap-1.5 rounded-md px-2.5 text-[11px] font-medium transition',
              isActive
                ? 'bg-[var(--accent)]/15 text-[var(--accent)] shadow-xs'
                : 'text-[var(--muted)] hover:text-[var(--foreground)]',
            )}
          >
            <Icon
              size={13}
              strokeWidth={1.8}
              className="shrink-0"
              aria-hidden="true"
            />
            <span>{label}</span>
          </Button>
        );
      })}
    </nav>
  );
}
