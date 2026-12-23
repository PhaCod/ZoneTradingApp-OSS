// MPL-2.0: renderer/runtime for the ICT.pine port.
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  DataChangedScope,
  ISeriesPrimitivePaneView,
  Logical,
} from 'lightweight-charts';
import { renderRectangle } from '../chart-plugins/drawing-tools/rectangleRenderer.ts';
import type { ResolvedEntry } from '../chart-plugins/drawing-tools/types.ts';
import { lineTextAngle } from '../chart-plugins/lineText.ts';
import { PluginBase } from '../chart-plugins/plugin-base.ts';
import {
  alignStrokePixel,
  drawSmoothHairline,
  segmentStrokeWidthPixels,
  strokeWidthPixels,
} from '../chart-plugins/strokePixels.ts';
import {
  ictFontSize,
  ictStyleFor,
  ictTextPlacement,
  normalizeIctAppearance,
  type IctAppearance,
} from './appearance.ts';
import { ictBoxDrawing, isIctZone } from './boxAppearance.ts';
import {
  IctEngine,
  newIctState,
  type IctBar,
  type IctContext,
  type IctScene,
  type IctState,
} from './engine.ts';
import { prepareIctLines, type StyledIctLine } from './mergeLiquidity.ts';
import type { IctInputs } from './settings.ts';
import { fvgVolumeRanges, type IctVolumeRange } from './volumeRanges.ts';

const EMPTY: IctScene = { lines: [], boxes: [], emas: [] };
export function ictDash(style: string) {
  return style === '┈' || style === 'dotted'
    ? [1, 3]
    : style === '╌' || style === 'dashed'
      ? [5, 4]
      : style === 'dash-dot'
        ? [5, 3, 1, 3]
        : [];
}

/** Rolls back the unfinished candle before every update, as Pine does. */
export class IctRuntime {
  scene: IctScene = EMPTY;
  private engine: IctEngine;
  private beforeLast = newIctState();
  private rendered = newIctState();
  private count = 0;
  private first = 0;
  private last = 0;
  constructor(inputs: IctInputs, context: IctContext) {
    this.engine = new IctEngine(inputs, context);
  }
  update(bars: IctBar[], full: boolean, context: IctContext) {
    Object.assign(this.engine.ctx, context);
    if (!bars.length) {
      this.count = 0;
      this.scene = EMPTY;

      return;
    }
    const append =
      !full &&
      this.count > 0 &&
      bars.length > this.count &&
      bars[0]!.time === this.first &&
      bars[this.count - 1]!.time === this.last;
    const repeat =
      !full &&
      bars.length === this.count &&
      bars[0]!.time === this.first &&
      bars.at(-1)!.time === this.last;
    let state: IctState;
    let start: number;
    if (repeat) {
      state = structuredClone(this.beforeLast);
      start = bars.length - 1;
    } else if (append) {
      state = structuredClone(this.rendered);
      start = this.count;
    } else {
      state = newIctState();
      this.engine.seed(state, bars);
      start = 0;
    }
    for (let i = start; i < bars.length; i++) {
      if (i === bars.length - 1) {
        this.beforeLast = structuredClone(state);
      }
      this.engine.step(state, bars, i);
    }
    this.rendered = state;
    this.count = bars.length;
    this.first = bars[0]!.time;
    this.last = bars.at(-1)!.time;
    this.scene = this.engine.scene(state, bars.length - 1);
  }
}

export class IctPrimitive extends PluginBase {
  private runtime: IctRuntime;
  private offset = 0;
  private view: ISeriesPrimitivePaneView;
  private appearance: IctAppearance;
  private renderedLines: StyledIctLine[] = [];
  private tickSize = 0.01;
  private bars: IctBar[] = [];
  private volumeEnabled = false;
  private volumeMinGap = 0;
  private volumeMaxGap = Infinity;
  private rangeSignature = '';
  private context: () => IctContext;
  private volumes: () => Map<number, number>;
  private onVolumeRanges: ((ranges: IctVolumeRange[]) => void) | undefined;
  private readonly sceneFilter?: (scene: IctScene) => IctScene;
  constructor(
    inputs: IctInputs,
    context: () => IctContext,
    volumes: () => Map<number, number>,
    appearance?: IctAppearance,
    onVolumeRanges?: (ranges: IctVolumeRange[]) => void,
    sceneFilter?: (scene: IctScene) => IctScene,
  ) {
    super();
    this.sceneFilter = sceneFilter;
    this.context = context;
    this.volumes = volumes;
    this.onVolumeRanges = onVolumeRanges;
    this.runtime = new IctRuntime(inputs, context());
    this.volumeEnabled = Boolean(inputs.enableFvgVp);
    this.volumeMinGap = Number(inputs.vpMinGapPoints);
    this.volumeMaxGap = Number(inputs.vpMaxGapPoints);
    this.appearance = normalizeIctAppearance(appearance);
    this.view = {
      zOrder: () => 'bottom',
      renderer: () => ({ draw: (target) => this.draw(target) }),
    };
  }
  override attached(params: Parameters<PluginBase['attached']>[0]) {
    super.attached(params);
    this.sync(true);
  }
  protected override dataUpdated(scope: DataChangedScope) {
    this.sync(scope === 'full');
  }
  // FVG/IFVG zones, their volume rows and labels are one ICT underlay.
  // The standalone Dynamic Profile has its own separate histogram layer.
  paneViews() {
    return [this.view];
  }
  updateAllViews() {
    this.publishVolumeRanges();
  }
  configure(inputs: IctInputs) {
    this.volumeEnabled = Boolean(inputs.enableFvgVp);
    this.volumeMinGap = Number(inputs.vpMinGapPoints);
    this.volumeMaxGap = Number(inputs.vpMaxGapPoints);
    this.runtime = new IctRuntime(inputs, this.context());
    this.sync(true);
  }
  setAppearance(appearance: IctAppearance) {
    this.appearance = appearance;
    this.renderedLines = prepareIctLines(
      (this.sceneFilter?.(this.runtime.scene) ?? this.runtime.scene).lines,
      appearance,
      this.tickSize,
    );
    this.requestUpdate();
  }
  refresh(full: boolean) {
    this.sync(full);
  }
  private sync(full: boolean) {
    const all = this.series.data();
    const data = all.slice(-5000);
    const volumes = this.volumes();
    const bars: IctBar[] = [];
    for (const bar of data) {
      if (typeof bar.time === 'number' && 'open' in bar) {
        bars.push({
          time: bar.time,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: volumes.get(bar.time) ?? 0,
        });
      }
    }
    this.offset = all.length - data.length;
    this.bars = bars;
    const context = this.context();
    this.tickSize = context.tickSize;
    this.runtime.update(bars, full, context);
    this.renderedLines = prepareIctLines(
      (this.sceneFilter?.(this.runtime.scene) ?? this.runtime.scene).lines,
      this.appearance,
      this.tickSize,
    );
    this.publishVolumeRanges();
    this.requestUpdate();
  }
  private publishVolumeRanges() {
    if (!this.onVolumeRanges) {
      return;
    }
    const range = this.chart.timeScale().getVisibleLogicalRange();
    const height = this.chart.paneSize().height;
    if (!range || height <= 0) {
      return;
    }
    const visible = {
      from: range.from - this.offset,
      to: range.to - this.offset,
      height,
      priceY: (price: number) => this.series.priceToCoordinate(price),
    };
    const scene = this.runtime.scene;
    const ranges = this.volumeEnabled
      ? fvgVolumeRanges(
          {
            ...scene,
            boxes: scene.boxes.filter(
              (box) =>
                box.top - box.bottom >= this.volumeMinGap &&
                box.top - box.bottom <= this.volumeMaxGap,
            ),
          },
          this.bars,
          this.context().seconds,
          visible,
        )
      : [];
    const signature = JSON.stringify(ranges);
    if (signature !== this.rangeSignature) {
      this.rangeSignature = signature;
      this.onVolumeRanges(ranges);
    }
  }
  private draw(target: CanvasRenderingTarget2D) {
    const chart = this.chart;
    const series = this.series;
    const offset = this.offset;
    // Read the current bitmap ratios on every repaint. Fractional display
    // scaling and layout changes can give different X/Y ratios. Drawing into
    // device pixels avoids rescaling an already aligned media-space stroke.
    target.useBitmapCoordinateSpace((scope) => {
      const {
        context: ctx,
        bitmapSize,
        horizontalPixelRatio: hpr,
        verticalPixelRatio: vpr,
      } = scope;
      const x = (index: number) => {
        const logical = index + offset;
        const lo = Math.floor(logical);
        const fraction = logical - lo;
        const start = chart.timeScale().logicalToCoordinate(lo as Logical);
        if (start == null || fraction === 0) {
          return start == null ? null : start * hpr;
        }
        const end = chart.timeScale().logicalToCoordinate((lo + 1) as Logical);

        return end == null ? null : (start + (end - start) * fraction) * hpr;
      };
      const y = (price: number) => {
        const value = series.priceToCoordinate(price);

        return value == null ? null : value * vpr;
      };
      const stroke = (width: number, vertical = false) => {
        ctx.lineWidth = strokeWidthPixels(width, vertical ? hpr : vpr);
      };
      const align = (value: number, width: number) =>
        alignStrokePixel(value, strokeWidthPixels(width, vpr));
      const dash = (pattern: string) =>
        ctx.setLineDash(ictDash(pattern).map((value) => value * hpr));
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.beginPath();
      ctx.rect(0, 0, bitmapSize.width, bitmapSize.height);
      ctx.clip();
      const scene = this.sceneFilter?.(this.runtime.scene) ?? this.runtime.scene;
      const zoneEntries: ResolvedEntry[] = [];
      const zoneIds = new Set<string>();
      const midlines = new Map(
        scene.lines
          .filter((line) => line.id.endsWith(':mid'))
          .map((line) => [line.id.slice(0, -4), line]),
      );
      for (const box of scene.boxes) {
        if (isIctZone(box.styleKey)) {
          zoneIds.add(box.id);
        }
        const x1 = x(box.x1);
        const x2 = x(box.x2);
        const top = y(box.top);
        const bottom = y(box.bottom);
        if (
          x1 == null ||
          x2 == null ||
          top == null ||
          bottom == null ||
          x2 < 0 ||
          x1 > bitmapSize.width
        ) {
          continue;
        }
        const style = ictStyleFor(this.appearance, box.styleKey ?? box.id);
        if (isIctZone(box.styleKey)) {
          const drawing = ictBoxDrawing(box, style, midlines.get(box.id));
          const entry: ResolvedEntry = {
            d: drawing,
            state: 'normal',
            x1: x1 / hpr,
            x2: x2 / hpr,
            y1: top / vpr,
            y2: bottom / vpr,
          };
          zoneEntries.push(entry);
          renderRectangle(scope, {
            ...entry,
            d: {
              ...drawing,
              text: '',
              rectangleSettings: { ...drawing.rectangleSettings!, showCenterLine: false },
            },
          });
          continue;
        }
        ctx.fillStyle = style.lineColor
          ? style.lineColor + (box.color.length === 9 ? box.color.slice(7) : '33')
          : box.color;
        ctx.fillRect(x1, top, x2 - x1, bottom - top);
        const text = box.text ? (style.labelText ?? box.text) : undefined;
        if (text && style.showText) {
          ctx.fillStyle = style.textColor || box.textColor || '#ffffff';
          ctx.font = `${ictFontSize(box.textSize ?? 'tiny', style) * vpr}px Arial, sans-serif`;
          ctx.textAlign = style.textAlign === 'auto' ? 'right' : style.textAlign;
          ctx.textBaseline =
            style.textPosition === 'above'
              ? 'bottom'
              : style.textPosition === 'below'
                ? 'top'
                : 'middle';
          const tx =
            style.textAnchor === 'start'
              ? x1
              : style.textAnchor === 'middle'
                ? (x1 + x2) / 2
                : x2;
          const ty =
            style.textPosition === 'above'
              ? top - 2 * vpr
              : style.textPosition === 'below'
                ? bottom + 2 * vpr
                : (top + bottom) / 2;
          ctx.fillText(text, tx + style.offsetX * hpr, ty + style.offsetY * vpr);
        }
      }
      // Labels and CE stay above profile fills, in the same underlay below candles.
      for (const entry of zoneEntries) {
        renderRectangle(scope, {
          ...entry,
          d: {
            ...entry.d,
            rectangleSettings: {
              ...entry.d.rectangleSettings!,
              showFill: false,
              showBorder: false,
            },
          },
        });
      }
      for (const line of this.renderedLines) {
        if (line.id.endsWith(':mid') && zoneIds.has(line.id.slice(0, -4))) {
          continue;
        }
        const x1 = x(line.x1);
        const x2 = x(line.x2);
        const y1 = y(line.y1);
        const y2 = y(line.y2);
        if (
          x1 == null ||
          x2 == null ||
          y1 == null ||
          y2 == null ||
          x2 < 0 ||
          x1 > bitmapSize.width
        ) {
          continue;
        }
        const style = line.resolvedStyle;
        const width = line.width;
        ctx.save();
        ctx.strokeStyle = line.color;
        ctx.lineWidth = segmentStrokeWidthPixels(width, hpr, vpr, x2 - x1, y2 - y1);
        dash(line.style);
        const py1 = y1 === y2 ? align(y1, width) : y1;
        const py2 = y1 === y2 ? py1 : y2;
        const px1 = x1 === x2 ? alignStrokePixel(x1, ctx.lineWidth) : x1;
        if (
          !drawSmoothHairline(
            ctx,
            { x: x1, y: y1 },
            { x: x2, y: y2 },
            ctx.lineWidth,
            bitmapSize,
            ictDash(line.style).map((value) => value * hpr),
          )
        ) {
          ctx.beginPath();
          ctx.moveTo(px1, py1);
          ctx.lineTo(x1 === x2 ? px1 : x2, py2);
          ctx.stroke();
        }
        ctx.restore();
        if (line.text && style.showText) {
          const anchor =
            style.textAnchor === 'start'
              ? line.x1
              : style.textAnchor === 'middle'
                ? (line.x1 + line.x2) / 2
                : style.textAnchor === 'end'
                  ? line.x2
                  : (line.textX ?? line.x2);
          const textPrice =
            style.textAnchor === 'start'
              ? line.y1
              : style.textAnchor === 'middle'
                ? (line.y1 + line.y2) / 2
                : style.textAnchor === 'auto'
                  ? (line.textY ?? line.y2)
                  : line.y2;
          const along = style.textAlongLine && (x1 !== x2 || y1 !== y2);
          // Interpolate the rendered segment rather than a midpoint price:
          // a logarithmic price scale must keep the label on the drawn line.
          const fraction =
            line.x2 === line.x1 ? 0.5 : (anchor - line.x1) / (line.x2 - line.x1);
          const tx = along ? x1 + (x2 - x1) * fraction : x(anchor);
          const ty = along ? y1 + (y2 - y1) * fraction : y(textPrice);
          if (tx == null || ty == null) {
            continue;
          }
          const placement = ictTextPlacement(line.id, style, line.offset);
          const size = ictFontSize(line.textSize ?? 'tiny', style) * vpr;
          const dy = placement.offsetY * vpr;
          ctx.font = `${size}px Arial, sans-serif`;
          ctx.textAlign =
            style.textAlign === 'auto'
              ? line.textBg
                ? 'left'
                : line.textX != null
                  ? 'center'
                  : 'right'
              : style.textAlign;
          ctx.textBaseline = placement.baseline;
          ctx.save();
          const rotated = along && y1 !== y2;
          if (rotated) {
            ctx.translate(tx, ty);
            ctx.rotate(lineTextAngle(x2 - x1, y2 - y1));
          }
          // Offsets use the line's local axes when following its angle.
          const px = (rotated ? 0 : tx) + style.offsetX * hpr;
          const py = (rotated ? 0 : ty) + dy;
          if (line.textBg) {
            const w = ctx.measureText(line.text).width + 5 * hpr;
            ctx.fillStyle = line.textBg;
            ctx.fillRect(
              px -
                (ctx.textAlign === 'right' ? w : ctx.textAlign === 'center' ? w / 2 : 0),
              py - (size + 5 * vpr) / 2,
              w,
              size + 5 * vpr,
            );
          }
          ctx.fillStyle = line.textColor ?? line.color;
          ctx.fillText(line.text, px, py);
          ctx.restore();
        }
      }
      ctx.setLineDash([]);
      ctx.lineWidth = 1;
      const visible = chart.timeScale().getVisibleLogicalRange();
      for (const [index, ema] of scene.emas.entries()) {
        const style = ictStyleFor(this.appearance, `ema${index + 1}`);
        const width = style.lineWidth || style.lineScale;
        ctx.save();
        ctx.strokeStyle = style.lineColor || ema.color;
        stroke(width);
        dash(style.linePattern);
        ctx.beginPath();
        let started = false;
        for (const point of ema.points) {
          if (
            visible &&
            (point.x + offset < visible.from - 1 || point.x + offset > visible.to + 1)
          ) {
            continue;
          }
          const px = x(point.x);
          const py = y(point.y);
          if (px == null || py == null) {
            continue;
          }
          const drawY = align(py, width);
          if (!started) {
            ctx.moveTo(px, drawY);
            started = true;
          } else {
            ctx.lineTo(px, drawY);
          }
        }
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    });
  }
}
