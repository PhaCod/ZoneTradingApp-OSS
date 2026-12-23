import { Accordion as HeroAccordion } from '@heroui/react';

import { SkeletonBlock } from '../skeleton-block/SkeletonBlock.tsx';
import type { AccordionProps } from './types.ts';

export function Accordion({ items, skeleton }: AccordionProps) {
  if (skeleton) {
    return (
      <div className="ui-skeleton-group">
        <SkeletonBlock height={45} />
        <SkeletonBlock height={45} />
      </div>
    );
  }

  return (
    <HeroAccordion>
      {items.map((item, i) => (
        <HeroAccordion.Item
          key={item.title}
          id={String(i)}
        >
          <HeroAccordion.Heading>
            <HeroAccordion.Trigger>
              {item.title}
              <HeroAccordion.Indicator />
            </HeroAccordion.Trigger>
          </HeroAccordion.Heading>
          <HeroAccordion.Panel>
            <HeroAccordion.Body>{item.content}</HeroAccordion.Body>
          </HeroAccordion.Panel>
        </HeroAccordion.Item>
      ))}
    </HeroAccordion>
  );
}
