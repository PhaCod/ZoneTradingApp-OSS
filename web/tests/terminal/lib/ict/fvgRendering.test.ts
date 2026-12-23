import { expect, it, vi } from 'vitest';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import { IctPrimitive } from '../../../../src/features/terminal/lib/ict/primitive.ts';
import { normalizeIctAppearance } from '../../../../src/features/terminal/lib/ict/appearance.ts';
import { ICT_DEFAULT_INPUTS } from '../../../../src/features/terminal/lib/ict/settings.ts';

it.each(['middle', 'top', 'bottom'] as const)(
  'renders a single CE with rectangle text avoidance (vertical=%s)',
  (vertical) => {
    const plugin = new IctPrimitive(
      {
        ...ICT_DEFAULT_INPUTS,
        showSwingLines: false,
        showPDH_L: false,
        showPWH_L: false,
        showPMH_L: false,
        showSessLiqLines: false,
        showAsiaBg: false,
        showLonBg: false,
        showNyBg: false,
        showMidnightOpen: false,
        showNWOG: false,
        showFvg: true,
        showIfvg: true,
        showMidline: true,
        showPocLine: true,
        fvgShowVolAsText: false,
        enableFvgVp: true,
        imbExtendBars: 6,
      },
      () => ({ seconds: 300, tickSize: 0.1, exchangeZone: 'UTC' }),
      () =>
        new Map([
          [0, 100],
          [300, 100],
          [600, 100],
        ]),
      normalizeIctAppearance({
        groups: {
          'FVG / IFVG': {
            labelText: 'CENTER',
            textAlign: 'center',
            box: {
              rectangleSettings: {
                showFill: false,
                showBorder: true,
                showCenterLine: true,
                centerLineColor: '#ff00aa',
                centerLineStyle: 'solid',
                textVertical: vertical,
              },
            },
          },
        },
      }),
    );
    const bars = [
      { time: 0, open: 9, high: 10, low: 8, close: 9 },
      { time: 300, open: 12, high: 13, low: 9, close: 12 },
      { time: 600, open: 13, high: 14, low: 12, close: 13 },
    ];
    plugin.attached({
      chart: {
        timeScale: () => ({
          logicalToCoordinate: (index: number) => index * 50,
          getVisibleLogicalRange: () => ({ from: 0, to: 8 }),
        }),
      },
      series: {
        data: () => bars,
        priceToCoordinate: (price: number) => 500 - price * 20,
        subscribeDataChanged: vi.fn(),
        unsubscribeDataChanged: vi.fn(),
      },
      requestUpdate: vi.fn(),
    } as unknown as Parameters<IctPrimitive['attached']>[0]);
    const strokes: { color: string; points: number[][] }[] = [];
    const stack: object[] = [];
    let points: number[][] = [];
    const ctx = {
      strokeStyle: '',
      fillStyle: '',
      globalAlpha: 1,
      lineWidth: 1,
      font: '',
      textAlign: 'center',
      textBaseline: 'middle',
      save() {
        stack.push({
          strokeStyle: this.strokeStyle,
          fillStyle: this.fillStyle,
          globalAlpha: this.globalAlpha,
          lineWidth: this.lineWidth,
        });
      },
      restore() {
        Object.assign(this, stack.pop());
      },
      beginPath() {
        points = [];
      },
      moveTo(x: number, y: number) {
        points.push([x, y]);
      },
      lineTo(x: number, y: number) {
        points.push([x, y]);
      },
      stroke() {
        strokes.push({ color: this.strokeStyle, points: [...points] });
      },
      rect: vi.fn(),
      roundRect: vi.fn(),
      scale: vi.fn(),
      clip: vi.fn(),
      setLineDash: vi.fn(),
      fill: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 5 }),
    };
    plugin
      .paneViews()[0]!
      .renderer()!
      .draw({
        useBitmapCoordinateSpace: (paint: (scope: unknown) => void) =>
          paint({
            context: ctx,
            bitmapSize: { width: 600, height: 500 },
            horizontalPixelRatio: 1,
            verticalPixelRatio: 1,
          }),
      } as unknown as CanvasRenderingTarget2D);
    const ce = strokes.filter((stroke) => stroke.color === '#ff00aa');
    expect(ce).toHaveLength(vertical === 'middle' ? 2 : 1);
    expect(ctx.fillText.mock.calls.filter((call) => call[0] === 'CENTER')).toHaveLength(
      1,
    );
    if (vertical === 'middle') {
      expect(ce[0]!.points[1]![0]).toBeLessThan(ce[1]!.points[0]![0]!);
    }
    expect(plugin.paneViews().map((view) => view.zOrder!())).toEqual(['bottom']);
    plugin.detached();
  },
);
