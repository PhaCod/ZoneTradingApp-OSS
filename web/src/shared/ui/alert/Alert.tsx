import { Alert as HeroAlert } from '@heroui/react';
import { useId } from 'react';
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';
import { Button } from '../button/Button.tsx';
import { cn } from '../../lib/cn.ts';
import './alert.css';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { AlertProps } from './types.ts';

export function Alert({
  title,
  children,
  skeleton,
  status = 'default',
  className,
  action,
  onDismiss,
  dismissLabel = 'Dismiss notification',
}: AlertProps) {
  const id = useId();
  const Icon =
    status === 'danger'
      ? CircleAlert
      : status === 'warning'
        ? TriangleAlert
        : status === 'success'
          ? CircleCheck
          : Info;
  if (skeleton) {
    return <SkeletonBlock height={90} />;
  }

  return (
    <HeroAlert
      role={status === 'danger' ? 'alert' : 'status'}
      status={status}
      data-status={status}
      className={cn('zt-alert', className)}
      aria-labelledby={id}
    >
      <HeroAlert.Indicator>
        <Icon
          size={15}
          aria-hidden="true"
        />
      </HeroAlert.Indicator>
      <HeroAlert.Content>
        <HeroAlert.Title id={id}>{title}</HeroAlert.Title>
        {children && <HeroAlert.Description>{children}</HeroAlert.Description>}
        {action && (
          <Button
            size="sm"
            variant="tertiary"
            className="zt-alert__action"
            onPress={action.onPress}
          >
            {action.label}
          </Button>
        )}
      </HeroAlert.Content>
      {onDismiss && (
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          className="zt-alert__dismiss"
          aria-label={dismissLabel}
          onPress={onDismiss}
        >
          <X size={15} />
        </Button>
      )}
    </HeroAlert>
  );
}
