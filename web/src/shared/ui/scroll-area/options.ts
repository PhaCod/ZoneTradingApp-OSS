import type { PartialOptions } from 'overlayscrollbars';

export const overlayScrollbarOptions: PartialOptions = {
  overflow: {
    x: 'hidden',
    y: 'scroll',
  },

  scrollbars: {
    theme: 'zt-scrollbar',
    autoHide: 'never',
    visibility: 'auto',
    dragScroll: true,
    clickScroll: false,
  },
};
