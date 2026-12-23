import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { FootprintChart } from '../../../../src/features/terminal/pages/trading/footprint-chart/FootprintChart.tsx';
import { useFootprintData } from '../../../../src/features/terminal/pages/trading/useFootprintData.ts';
vi.mock('../../../../src/features/terminal/pages/trading/useFootprintData.ts', () => ({
  useFootprintData: vi.fn(() => []),
}));
vi.mock('../../../../src/features/terminal/pages/trading/useLiquidityHeatmap.ts', () => ({
  useLiquidityHeatmap: vi.fn(() => ({ data: undefined })),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
describe('footprint parent tick isolation', () => {
  it('skips repeated parent price renders while preserving replay-second and color updates', () => {
    const props = {
      chartRef: { current: null },
      seriesRef: { current: null },
      chartEpoch: 1,
      symbol: 'XAUUSD',
      seconds: 60,
      tickSize: 0.01,
      colors: {
        up: '#00aa00',
        down: '#aa0000',
        text: '#333333',
        background: '#ffffff',
        dark: false,
      },
      scope: 'isolation-test',
      replay: true,
      cursor: 1700000000100,
    };
    const view = render(<FootprintChart {...props} />);
    expect(useFootprintData).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 50; i++) {
      view.rerender(
        <FootprintChart
          {...props}
          colors={{ ...props.colors }}
          cursor={1700000000100 + i * 10}
        />,
      );
    }
    expect(useFootprintData).toHaveBeenCalledTimes(1);
    view.rerender(
      <FootprintChart
        {...props}
        cursor={1700000001100}
      />,
    );
    expect(useFootprintData).toHaveBeenCalledTimes(2);
    view.rerender(
      <FootprintChart
        {...props}
        cursor={1700000001100}
        colors={{ ...props.colors, background: '#000000' }}
      />,
    );
    expect(useFootprintData).toHaveBeenCalledTimes(3);
  });
});
