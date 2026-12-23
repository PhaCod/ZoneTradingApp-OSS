import type { DrawingLine } from '../../pages/trading/constants.ts';
import type { StylePatch } from '../../pages/trading/drawingStyles.ts';
import { DrawingsPrimitive } from '../chart-plugins/drawing-tools/drawings-primitive.ts';
import type { PositionProgress } from '../chart-plugins/drawing-tools/position.ts';
import { getPositionSettings } from '../chart-plugins/drawing-tools/positionSettings.ts';
import type { ResolvedEntry } from '../chart-plugins/drawing-tools/types.ts';
import type { IctBar } from '../ict/engine.ts';
import { emptyScene, type Scene } from '../overlay-indicators/scene.ts';
import type { Values } from '../overlay-indicators/settings.ts';
import type { FusionEngine } from './engine.ts';
const rgba = (color: string, opacity: number) =>
  /^#[a-f\d]{6}([a-f\d]{2})?$/i.test(color)
    ? `rgba(${parseInt(color.slice(1, 3), 16)},${parseInt(color.slice(3, 5), 16)},${parseInt(color.slice(5, 7), 16)},${opacity * (color.length === 9 ? parseInt(color.slice(7), 16) / 255 : 1)})`
    : color;

function indexAt(bars: IctBar[], seconds: number, time: number) {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid]!.time <= time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const index = Math.max(0, lo - 1);
  const bar = bars[index];
  if (!bar) {
    return 0;
  }

  return (
    index +
    (time - bar.time) / (bars[index + 1] ? bars[index + 1]!.time - bar.time : seconds)
  );
}

/** Only the indicator controls projection geometry; Position appearance is reused verbatim. */
export function fusionPresentation(
  engine: FusionEngine,
  chartBars: IctBar[],
  chartSeconds: number,
  sourceSeconds: number,
  values: Values,
  style: StylePatch,
  accent: string,
  formatPrice: (price: number) => string = String,
): { scene: Scene; drawings: DrawingLine[]; progress: Map<string, PositionProgress> } {
  const scene = emptyScene();
  const drawings: DrawingLine[] = [];
  const progress = new Map<string, PositionProgress>();
  const latest = engine.bars.at(-1)?.time;
  if (!values.enabled || latest == null || !chartBars.length) {
    return { scene, drawings, progress };
  }
  const now = latest + sourceSeconds;
  const x = (t: number) => indexAt(chartBars, chartSeconds, t);
  const count = { buy: 0, sell: 0 };
  for (const z of [...engine.zones].reverse()) {
    const side = z.buy ? 'buy' : 'sell';
    const id = `smc-fusion:${z.end}:${side}`;
    if (
      (values.hideMitigated && z.mitigated) ||
      count[side] >= Number(values.maxZonesPerSide)
    ) {
      continue;
    }
    count[side]++;
    const border = String(values[z.buy ? 'buyBorderColor' : 'sellBorderColor']);
    const color = String(values[z.buy ? 'buyZoneColor' : 'sellZoneColor']);
    const end = Math.max(
      z.end,
      z.mitigated ? z.finish : now + sourceSeconds * Number(values.liveExtendBars),
    );
    scene.boxes.push({
      left: x(z.start),
      right: x(end),
      top: z.top,
      bottom: z.bottom,
      color: rgba(color, Number(values.zoneOpacity)),
      border,
      width: Number(values.lineWidth),
    });
    if (values.showMidline) {
      scene.lines.push({
        x1: x(z.start),
        x2: x(end),
        y1: (z.top + z.bottom) / 2,
        y2: (z.top + z.bottom) / 2,
        color: border,
        width: Number(values.lineWidth),
        style: 'dotted',
      });
    }
    if (values.showLabels) {
      scene.texts.push({
        hoverId: id,
        x: x(z.start),
        y: z.buy ? z.bottom : z.top,
        align: 'left',
        baseline: z.buy ? 'top' : 'bottom',
        offsetY: z.buy ? 4 : -4,
        text: `${z.buy ? 'BUY' : 'SELL'}${values.showScore ? ` [${z.count} / ${z.score.toFixed(1)}]` : ''} ${z.names}`,
        color: border,
        size: Number(values.labelSize),
      });
    }
    scene.texts.push({
      x: x(z.end),
      y: z.buy ? z.low - z.atr * 0.2 : z.high + z.atr * 0.2,
      text: z.buy ? '▲' : '▼',
      color: String(values[z.buy ? 'buyArrowColor' : 'sellArrowColor']),
      size: Number(values.arrowSize),
      baseline: z.buy ? 'top' : 'bottom',
    });
    if (values.showTPSL) {
      const stop = Math.max(
        z.end + sourceSeconds * Number(values.projectionBars),
        z.active ? now + sourceSeconds * Number(values.extendBars) : 0,
      );
      const drawing: DrawingLine = {
        ...style,
        id,
        type: 'position',
        color: style.color ?? '#787b86',
        price: z.entry,
        stopPrice: z.sl,
        targetPrice: z.tp2,
        side: z.buy ? 'long' : 'short',
        time: z.end,
        time2: stop,
        extendFromCurrent: false,
        tickSize: engine.tickSize,
        showPositionStats: values.showLabels ? style.showPositionStats : false,
      };
      if (
        drawing.positionSettings &&
        ['Long', 'Short'].includes(drawing.positionSettings.entryLabel)
      ) {
        drawing.positionSettings = {
          ...drawing.positionSettings,
          entryLabel: z.buy ? 'Long' : 'Short',
        };
      }
      // The primitive reveals statistics only while this signal's SL/TP box is hovered.
      drawings.push(drawing);
      progress.set(drawing.id, {
        filled: true,
        exit: z.tp2hit ? 'target' : z.slhit ? 'stop' : null,
        price: z.tp2hit ? z.tp2 : z.slhit ? z.sl : engine.bars.at(-1)!.close,
        time: z.active ? latest : z.finish,
      });
      const s = getPositionSettings(drawing, accent);
      const line = s.targetLine;
      if (line.visible) {
        scene.lines.push({
          x1: x(z.end),
          x2: x(stop),
          y1: z.tp1,
          y2: z.tp1,
          color: rgba(line.color, line.opacity),
          width: line.width,
          style: line.style,
        });
      }
      if (
        values.showLabels &&
        s.statsVisibility !== 'off' &&
        drawing.showPositionStats !== false
      ) {
        const labelX =
          s.labelPosition === 'left'
            ? x(z.end)
            : s.labelPosition === 'center'
              ? (x(z.end) + x(stop)) / 2
              : x(stop);
        scene.texts.push({
          hoverId: id,
          x: labelX,
          y: z.tp1,
          text: `${s.targetLabel} 1${s.showPrice ? ' · ' + formatPrice(z.tp1) : ''}${z.tp1hit ? ' · HIT' : ''}`,
          color: s.textColor,
          size: s.fontSize,
          bold: s.bold,
          fontFamily: s.fontFamily,
          align:
            s.labelPosition === 'outside-right'
              ? 'left'
              : s.labelPosition === 'right'
                ? 'right'
                : s.labelPosition === 'left'
                  ? 'left'
                  : 'center',
          offsetX: s.labelOffsetX + (s.labelPosition === 'outside-right' ? 8 : 0),
          offsetY: s.labelOffsetY - 4,
          baseline: 'bottom',
          background: s.labelBackground
            ? rgba(drawing.profitColor ?? accent, s.labelOpacity)
            : undefined,
          border: s.labelBorder ? (drawing.profitColor ?? accent) : undefined,
          paddingX: s.labelPadding,
          paddingY: s.labelPadding,
          radius: s.labelRadius,
        });
      }
    }
  }
  if (values.bosMode !== 'Off') {
    for (const b of engine.breaks) {
      const color = String(values[b.buy ? 'bosBullColor' : 'bosBearColor']);
      scene.lines.push({
        x1: x(b.start),
        x2: x(b.end),
        y1: b.price,
        y2: b.price,
        color,
        width: Number(values.bosLineWidth),
      });
      scene.texts.push({
        x: x(b.end),
        y: b.price,
        text: b.change ? 'CHoCH' : 'BOS',
        color,
        size: Number(values.bosLabelSize),
        baseline: 'bottom',
        offsetY: -3,
      });
    }
    if (values.bosShowLevels) {
      for (const buy of [true, false]) {
        const bar = buy ? engine.highBar : engine.lowBar;
        const price = buy ? engine.swingHigh : engine.swingLow;
        if (bar >= 0 && price > 0) {
          scene.lines.push({
            x1: x(engine.bars[bar]!.time),
            x2: x(now),
            y1: price,
            y2: price,
            color: String(values[buy ? 'bosBullColor' : 'bosBearColor']),
            width: Number(values.bosLineWidth),
            style: 'dotted',
          });
        }
      }
    }
  }
  if (values.filterMode === 'VWAP' && values.showFilter) {
    for (let i = Math.max(1, engine.bars.length - 350); i < engine.bars.length; i++) {
      scene.lines.push({
        x1: x(engine.bars[i - 1]!.time),
        x2: x(engine.bars[i]!.time),
        y1: engine.vwap[i - 1]!,
        y2: engine.vwap[i]!,
        color: String(values.vwapColor),
        width: Number(values.vwapWidth),
      });
    }
  }

  return { scene, drawings, progress };
}

/** Reuse Position's gradients, borders, labels, price offsets and line renderer without editable objects. */
export class FusionPositionsPrimitive extends DrawingsPrimitive {
  private progress = new Map<string, PositionProgress>();
  private hoveredSignal: string | null = null;
  private indicatorAccent = '#089981';
  override setAccentColor(color: string) {
    this.indicatorAccent = color;
    super.setAccentColor(color);
  }
  override setHovered(id: string | null) {
    if (this.hoveredSignal !== id) {
      this.hoveredSignal = id;
      this.requestUpdate();
    }
  }
  hitTestBox(point?: { x: number; y: number }): string | null {
    return hoveredFusionBox(this.resolveEntries(), point);
  }
  setProgress(progress: Map<string, PositionProgress>) {
    this.progress = progress;
  }
  override drawInfo() {
    return {
      ...super.drawInfo(),
      positionProgress: (drawing: DrawingLine) => this.progress.get(drawing.id),
    };
  }
  override resolveEntries() {
    const width = this.chart.timeScale().width();

    // Unlike editable tools, historical signal labels must not pile up at the chart edges.
    return super
      .resolveEntries()
      .filter(
        (entry) =>
          entry.x1 != null &&
          entry.x2 != null &&
          Math.max(entry.x1, entry.x2) >= 0 &&
          Math.min(entry.x1, entry.x2) <= width,
      )
      .map((entry) => {
        const settings = getPositionSettings(entry.d, this.indicatorAccent);

        return {
          ...entry,
          state: 'normal' as const,
          d: {
            ...entry.d,
            showPositionStats:
              entry.d.id === this.hoveredSignal && entry.d.showPositionStats !== false,
            positionSettings: {
              ...settings,
              statsVisibility:
                settings.statsVisibility === 'off'
                  ? ('off' as const)
                  : ('always' as const),
            },
          },
        };
      });
  }
  override paneViews() {
    return super.paneViews().map((view) => ({
      zOrder: () => 'bottom' as const,
      renderer: () => view.renderer(),
    }));
  }
}

/** Match the filled SL/TP area, rather than infinite level lines or other signal boxes. */
export function hoveredFusionBox(
  entries: readonly ResolvedEntry[],
  point?: { x: number; y: number },
): string | null {
  if (!point) {
    return null;
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (
      entry.x1 == null ||
      entry.x2 == null ||
      entry.y1 == null ||
      entry.yStop == null ||
      entry.yTarget == null
    ) {
      continue;
    }
    const left = entry.projectedRange?.x1 ?? Math.min(entry.x1, entry.x2);
    const right = entry.projectedRange?.x2 ?? Math.max(entry.x1, entry.x2);
    if (
      point.x >= left &&
      point.x <= right &&
      point.y >= Math.min(entry.y1, entry.yStop, entry.yTarget) &&
      point.y <= Math.max(entry.y1, entry.yStop, entry.yTarget)
    ) {
      return entry.d.id;
    }
  }

  return null;
}
