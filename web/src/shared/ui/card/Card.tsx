import { Card as HeroCard } from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { CardProps } from './types.ts';

import './card.css';

export function Card({
  title,
  description,
  children,
  footer,
  skeleton,
  className = '',
}: CardProps) {
  if (skeleton) {
    return (
      <div className="ui-skeleton-group">
        <SkeletonBlock
          height={28}
          width="70%"
        />
        <SkeletonBlock height={100} />
        <SkeletonBlock
          height={30}
          width="40%"
        />
      </div>
    );
  }

  return (
    <HeroCard className={`zt-card ${className}`}>
      {(title || description) && (
        <HeroCard.Header>
          {title && <HeroCard.Title>{title}</HeroCard.Title>}
          {description && <HeroCard.Description>{description}</HeroCard.Description>}
        </HeroCard.Header>
      )}
      {children && <HeroCard.Content>{children}</HeroCard.Content>}
      {footer && <HeroCard.Footer>{footer}</HeroCard.Footer>}
    </HeroCard>
  );
}
