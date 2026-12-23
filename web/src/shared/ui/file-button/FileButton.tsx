import { FileTrigger } from 'react-aria-components';
import { Button } from '../button/Button.tsx';
import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import { Tooltip } from '../tooltip/Tooltip.tsx';
import type { Loadable } from '../types.ts';
import type { ReactNode } from 'react';

export function FileButton({
  label,
  onSelect,
  className,
  skeleton,
  isDisabled,
  icon,
  acceptedFileTypes = ['application/json', '.json'],
  allowsMultiple = false,
  onSelectFiles,
  ariaLabel,
  tooltip,
}: Loadable & {
  label: string;
  onSelect?: (file: File) => void;
  /** Every selected file (with `allowsMultiple`). */
  onSelectFiles?: (files: File[]) => void;
  allowsMultiple?: boolean;
  ariaLabel?: string;
  /** Hint shown with the shared Tooltip. */
  tooltip?: string;
  className?: string;
  icon?: ReactNode;
  acceptedFileTypes?: string[];
  isDisabled?: boolean;
}) {
  if (skeleton) {
    return (
      <SkeletonBlock
        width={140}
        height={36}
      />
    );
  }

  const trigger = (
    <FileTrigger
      acceptedFileTypes={acceptedFileTypes}
      allowsMultiple={allowsMultiple}
      onSelect={(files) => {
        const selected = Array.from(files ?? []);
        if (selected[0]) {
          onSelect?.(selected[0]);
          onSelectFiles?.(selected);
        }
      }}
    >
      <Button
        variant="ghost"
        isDisabled={isDisabled}
        className={className}
        aria-label={ariaLabel}
      >
        {icon}
        {label}
      </Button>
    </FileTrigger>
  );

  return tooltip ? (
    <Tooltip
      content={tooltip}
      inline
    >
      {trigger}
    </Tooltip>
  ) : (
    trigger
  );
}
