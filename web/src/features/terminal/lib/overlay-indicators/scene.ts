import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  DataChangedScope,
  IChartApi,
  ISeriesPrimitivePaneView,
  Logical,
} from 'lightweight-charts';
import { PluginBase } from '../chart-plugins/plugin-base.ts';
import { alignStrokePixel, strokeWidthPixels } from '../chart-plugins/strokePixels.ts';
import type { IctBar } from '../ict/engine.ts';
export type XSpace = 'logical' | 'pane-left' | 'pane-right';
/** Only histogram geometry opts into the layer above native candles. */
export type SceneLayer = 'background' | 'profile';
export type Box = {
  layer?: SceneLayer;
  left: number;
  right: number;
  top: number;
  bottom: number;
  color: string;
  border?: string;
  width?: number;
  xSpace?: XSpace;
};
export type Line = {
  layer?: SceneLayer;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  color: string;
  width?: number;
  style?: string;
  xSpace?: XSpace;
  x2Space?: XSpace;
};
export type Text = {
  layer?: SceneLayer;
  behindBoxes?: boolean;
  hoverId?: string;
  x: number;
  y: number;
  text: string;
  color: string;
  size: number;
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
  offsetX?: number;
  offsetY?: number;
  background?: string;
  border?: string;
  bold?: boolean;
  fontFamily?: string;
  xSpace?: XSpace;
  paddingX?: number;
  paddingY?: number;
  radius?: number;
};
export type Polygon = {
  points: { x: number; y: number }[];
  color: string;
  layer?: SceneLayer;
};
export type Scene = { boxes: Box[]; lines: Line[]; texts: Text[]; polygons?: Polygon[] };
export const emptyScene = (): Scene => ({ boxes: [], lines: [], texts: [] });
export function logicalX(chart: IChartApi, index: number) {
  const ts = chart.timeScale();
  const lo = Math.floor(index);
  const a = ts.logicalToCoordinate(lo as Logical);
  if (a == null || index === lo) {
    return a;
  }
  const b = ts.logicalToCoordinate((lo + 1) as Logical);

  return b == null ? null : a + (b - a) * (index - lo);
}
export function lineDash(value = 'solid') {
  return /dot|··|┈/.test(value) ? [1, 3] : /dash|----|╌/.test(value) ? [5, 4] : [];
}
export class ScenePrimitive extends PluginBase {
  private scene = emptyScene();
  private hoveredId: string | null = null;
  private view: ISeriesPrimitivePaneView = {
    zOrder: () => 'bottom',
    renderer: () => ({ draw: (target) => this.draw(target) }),
  };
  private profileView: ISeriesPrimitivePaneView = {
    zOrder: () => 'normal',
    renderer: () => ({ draw: (target) => this.draw(target, true) }),
  };
  private source: () => IctBar[];
  private build: (bars: IctBar[], full: boolean) => Scene;
  private logicalOffset: () => number;
  constructor(
    source: () => IctBar[],
    build: (bars: IctBar[], full: boolean) => Scene,
    logicalOffset: () => number = () => 0,
  ) {
    super();
    this.source = source;
    this.build = build;
    this.logicalOffset = logicalOffset;
  }
  override attached(params: Parameters<PluginBase['attached']>[0]) {
    super.attached(params);
    this.refresh();
  }
  protected override dataUpdated(scope: DataChangedScope) {
    this.refresh(scope === 'full');
  }
  updateAllViews() {}
  paneViews() {
    return [this.view, this.profileView];
  }
  refresh(full = false) {
    this.scene = this.build(this.source(), full);
    this.requestUpdate();
  }
  setHoveredId(id: string | null) {
    if (this.hoveredId !== id) {
      this.hoveredId = id;
      this.requestUpdate();
    }
  }
  private draw(target: CanvasRenderingTarget2D, profileOnly = false) {
    target.useBitmapCoordinateSpace(
      ({
        context: ctx,
        bitmapSize,
        horizontalPixelRatio: hpr,
        verticalPixelRatio: vpr,
      }) => {
        const offset = this.logicalOffset();
        const inLayer = (item: { layer?: SceneLayer }) =>
          (item.layer === 'profile') === profileOnly;
        // Resolve pane anchors at paint time so pinned profiles follow resizes
        // and stay in place during pan/zoom without rebuilding their volume data.
        const x = (i: number, space: XSpace = 'logical') => {
          if (space !== 'logical') {
            return (space === 'pane-right' ? bitmapSize.width : 0) + i * hpr;
          }
          const px = logicalX(this.chart, i + offset);

          return px == null ? null : px * hpr;
        };
        const y = (p: number) => {
          const py = this.series.priceToCoordinate(p);

          return py == null ? null : py * vpr;
        };
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.beginPath();
        ctx.rect(0, 0, bitmapSize.width, bitmapSize.height);
        ctx.clip();
        const drawText = (label: Text) => {
          if (label.hoverId && label.hoverId !== this.hoveredId) {
            return;
          }
          const a = x(label.x, label.xSpace);
          const b = y(label.y);
          if (a == null || b == null) {
            return;
          }
          ctx.font = `${label.bold ? 'bold ' : ''}${label.size * vpr}px ${label.fontFamily ?? 'Arial, sans-serif'}`;
          ctx.textAlign = label.align ?? 'center';
          ctx.textBaseline = label.baseline ?? 'middle';
          const px = a + (label.offsetX ?? 0) * hpr;
          const py = b + (label.offsetY ?? 0) * vpr;
          const lines = label.text.split('\n');
          const lineH = label.size * 1.25 * vpr;
          if (label.background || label.border) {
            const padX = (label.paddingX ?? 6) * hpr;
            const padY = (label.paddingY ?? 3) * vpr;
            const width =
              Math.max(...lines.map((l) => ctx.measureText(l).width)) + 2 * padX;
            const height = lineH * lines.length + 2 * padY;
            const left =
              px -
              (ctx.textAlign === 'center'
                ? width / 2
                : ctx.textAlign === 'right'
                  ? width
                  : 0);
            const top =
              py -
              (ctx.textBaseline === 'top'
                ? 0
                : ctx.textBaseline === 'bottom'
                  ? height
                  : height / 2);
            const radius = Math.min(
              (label.radius ?? 3) * Math.min(hpr, vpr),
              width / 2,
              height / 2,
            );
            ctx.beginPath();
            ctx.roundRect(left, top, width, height, radius);
            if (label.background) {
              ctx.fillStyle = label.background;
              ctx.fill();
            }
            if (label.border) {
              ctx.strokeStyle = label.border;
              ctx.lineWidth = vpr;
              ctx.setLineDash([]);
              ctx.stroke();
            }
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = label.color;
            lines.forEach((text, i) =>
              ctx.fillText(text, left + width / 2, top + padY + lineH * (i + 0.5)),
            );
          } else {
            ctx.fillStyle = label.color;
            lines.forEach((text, i) => ctx.fillText(text, px, py + i * lineH));
          }
        };
        // Indicator backgrounds and signals stay below candles. Histograms alone
        // use the second view, above candles and all background markers.
        for (const label of this.scene.texts) {
          if (label.behindBoxes && inLayer(label)) {
            drawText(label);
          }
        }
        for (const polygon of this.scene.polygons ?? []) {
          if (!inLayer(polygon)) {
            continue;
          }
          const points = polygon.points.map((point) => ({
            x: x(point.x),
            y: y(point.y),
          }));
          if (points.some((point) => point.x == null || point.y == null)) {
            continue;
          }
          ctx.beginPath();
          points.forEach((point, index) => {
            if (index === 0) {
              ctx.moveTo(point.x!, point.y!);
            } else {
              ctx.lineTo(point.x!, point.y!);
            }
          });
          ctx.closePath();
          ctx.fillStyle = polygon.color;
          ctx.fill();
        }
        for (const box of this.scene.boxes) {
          if (!inLayer(box)) {
            continue;
          }
          const a = x(box.left, box.xSpace);
          const b = x(box.right, box.xSpace);
          const top = y(box.top);
          const bottom = y(box.bottom);
          if (
            a == null ||
            b == null ||
            top == null ||
            bottom == null ||
            b < 0 ||
            a > bitmapSize.width
          ) {
            continue;
          }
          const width = Math.max(1, Math.abs(b - a));
          const height = Math.max(1, Math.abs(bottom - top));
          ctx.fillStyle = box.color;
          ctx.fillRect(Math.min(a, b), Math.min(top, bottom), width, height);
          if (box.border) {
            ctx.strokeStyle = box.border;
            ctx.lineWidth = strokeWidthPixels(box.width ?? 0.5, vpr);
            ctx.setLineDash([]);
            ctx.strokeRect(
              alignStrokePixel(Math.min(a, b), ctx.lineWidth),
              alignStrokePixel(Math.min(top, bottom), ctx.lineWidth),
              Math.max(0, Math.round(width)),
              Math.max(0, Math.round(height)),
            );
          }
        }
        for (const line of this.scene.lines) {
          if (!inLayer(line)) {
            continue;
          }
          let a = x(line.x1, line.xSpace);
          let b = x(line.x2, line.x2Space ?? line.xSpace);
          let top = y(line.y1);
          let bottom = y(line.y2);
          if (a == null || b == null || top == null || bottom == null) {
            continue;
          }
          ctx.strokeStyle = line.color;
          ctx.lineWidth = strokeWidthPixels(line.width ?? 0.5, a === b ? hpr : vpr);
          ctx.setLineDash(lineDash(line.style).map((v) => v * hpr));
          if (top === bottom) {
            top = bottom = alignStrokePixel(top, ctx.lineWidth);
          }
          if (a === b) {
            a = b = alignStrokePixel(a, ctx.lineWidth);
          }
          ctx.beginPath();
          ctx.moveTo(a, top);
          ctx.lineTo(b, bottom);
          ctx.stroke();
        }
        for (const label of this.scene.texts) {
          if (!label.behindBoxes && inLayer(label)) {
            drawText(label);
          }
        }
        ctx.restore();
      },
    );
  }
}
