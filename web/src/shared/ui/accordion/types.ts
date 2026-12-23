import type { Loadable } from '../types.ts';

export interface AccordionProps extends Loadable {
  items: readonly { title: string; content: string }[];
}
