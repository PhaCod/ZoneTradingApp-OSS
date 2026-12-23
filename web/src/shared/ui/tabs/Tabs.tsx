import { Tabs as HeroTabs } from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { TabsProps } from './types.ts';

export function Tabs({
  label,
  value,
  onChange,
  items,
  skeleton,
  orientation = 'horizontal',
  className,
}: TabsProps) {
  if (skeleton) {
    return <SkeletonBlock height={90} />;
  }

  return (
    <HeroTabs
      orientation={orientation}
      className={className}
      selectedKey={value}
      onSelectionChange={(key) => onChange(String(key))}
    >
      <HeroTabs.List aria-label={label}>
        {items.map((item) => (
          <HeroTabs.Tab
            key={item.id}
            id={item.id}
          >
            {item.icon ? (
              <>
                <span
                  className="zt-tab-icon"
                  aria-hidden="true"
                >
                  {item.icon}
                </span>
                <span className="zt-tab-label">{item.label}</span>
              </>
            ) : (
              item.label
            )}
            <HeroTabs.Indicator />
          </HeroTabs.Tab>
        ))}
      </HeroTabs.List>
      {items
        .filter((item) => item.content)
        .map((item) => (
          <HeroTabs.Panel
            key={item.id}
            id={item.id}
          >
            {item.content}
          </HeroTabs.Panel>
        ))}
    </HeroTabs>
  );
}
