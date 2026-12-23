import { Star } from 'lucide-react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { cn } from '../../../lib/utils.ts';
import './drawing-favorites.css';

export interface DrawingFavoriteStarProps {
  /** Untranslated catalog label of the drawing tool. */
  label: string;
  favorite: boolean;
  onToggle: () => void;
  className?: string;
}

/**
 * Favourite toggle beside a drawing-tool menu row. It is its own menuitemcheckbox:
 * the click never reaches the row (no tool selection) and never closes the menu.
 */
export function DrawingFavoriteStar({
  label,
  favorite,
  onToggle,
  className,
}: DrawingFavoriteStarProps) {
  const text = useTerminalText();

  return (
    <ControlButton
      type="button"
      role="menuitemcheckbox"
      aria-checked={favorite}
      aria-label={`${text('Favorite')}: ${text(label)}`}
      title={text(favorite ? 'Remove from favorites' : 'Add to favorites')}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={cn('drawing-favorite-star', className)}
    >
      <Star
        size={13}
        strokeWidth={1.7}
        fill={favorite ? 'currentColor' : 'none'}
        aria-hidden="true"
      />
    </ControlButton>
  );
}
