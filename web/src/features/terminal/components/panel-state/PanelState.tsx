import { Inbox } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Button, SkeletonBlock } from '../../../../shared/ui/index.ts';
import { useTerminalText } from '../../i18n/useTerminalText.ts';
import './panel-state.css';

export function PanelState({
  title,
  description,
  icon: Icon = Inbox,
  action,
  loading = false,
  error = false,
  compact = false,
}: {
  title: string;
  description?: string;
  icon?: LucideIcon;
  action?: { label: string; onPress: () => void };
  loading?: boolean;
  error?: boolean;
  compact?: boolean;
}) {
  const text = useTerminalText();

  return (
    <div
      className="terminal-panel-state"
      data-compact={compact}
      role={error ? 'alert' : 'status'}
      aria-label={text(title)}
    >
      {loading ? (
        <div
          className="terminal-panel-state__skeleton"
          aria-hidden="true"
        >
          <SkeletonBlock height={24} />
          <SkeletonBlock height={24} />
          <SkeletonBlock height={24} />
        </div>
      ) : (
        <>
          <span
            className="terminal-panel-state__icon"
            aria-hidden="true"
          >
            <Icon
              size={18}
              strokeWidth={1.5}
            />
          </span>
          <p className="terminal-panel-state__title">{text(title)}</p>
          {description && (
            <p className="terminal-panel-state__description">{text(description)}</p>
          )}
          {action && (
            <Button
              size="sm"
              variant="secondary"
              onPress={action.onPress}
            >
              {text(action.label)}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
