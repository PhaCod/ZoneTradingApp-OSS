import type { ISeriesApi } from 'lightweight-charts';
import type { RefObject } from 'react';
import type { Level, EditField } from '../types.ts';

export interface Props {
  mode: 'paper' | 'live' | 'replay';
  preview: {
    key: string;
    price: number;
    field: EditField;
    level: Level;
    draft: boolean;
  };
  height: number;
  seriesRef: RefObject<ISeriesApi<'Candlestick'> | null>;
  displayPrice: (price: number) => string;
  money: (value: number) => string;
  projected: number;
  previewLots: number;
}
