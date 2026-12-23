import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  ISeriesApi,
  ISeriesPrimitivePaneView,
  Logical,
  SeriesOptionsMap,
  Time,
} from 'lightweight-charts';
import { PluginBase } from '../chart-plugins/plugin-base.ts';
import {
  footprintBackground,
  footprintCellBackground,
  footprintSignColor,
  footprintTextColor,
} from './colors.ts';
import { createHeatmapScale, heatmapColor } from './heatmap.ts';
import { footprintImbalances, type FootprintImbalances } from './imbalance.ts';
import { footprintRenderMode } from './layout.ts';
import {
  liquidityBins,
  liquidityColor,
  liquidityDisplayStep,
  liquidityScale,
  type LiquidityGrid,
  type LiquidityLevel,
} from './liquidity.ts';
import type { FootprintRow } from './model.ts';
import {
  footprintNumber,
  footprintRows,
  footprintSummary,
  readableFootprintStep,
  type FootprintProfile,
} from './model.ts';
import { DEFAULT_FOOTPRINT_SETTINGS, type FootprintSettings } from './settings.ts';

export type FootprintColors = {
  up: string;
  down: string;
  borderUp?: string;
  borderDown?: string;
  showBorders?: boolean;
  showWicks?: boolean;
  text: string;
  background: string;
  dark: boolean;
};
export class FootprintPrimitive extends PluginBase {
  private profiles = new Map<number, FootprintProfile>();
  private profileList: FootprintProfile[] = [];
  private rowsCache = new WeakMap<
    FootprintProfile,
    {
      step: number;
      rows: FootprintRow[];
      summary: ReturnType<typeof footprintSummary>;
      maxDelta: number;
      maxDeltaIndex: number;
      imbalance: FootprintImbalances;
      imbalanceKey: string;
    }
  >();
  private settings: FootprintSettings = DEFAULT_FOOTPRINT_SETTINGS;
  private hover: { time: number; price: number } | null = null;
  private heatmapScale: {
    key: string;
    profiles: FootprintProfile[];
    scale: (value: number) => number;
  } | null = null;
  private liquidity: LiquidityGrid | null = null;
  private liquidityCache: {
    grid: LiquidityGrid;
    step: number;
    mode: string;
    bins: Map<number, LiquidityLevel[]>;
    scale: (volume: number) => number;
  } | null = null;
  private liquidityView: ISeriesPrimitivePaneView;
  private ohlc: ReturnType<ISeriesApi<keyof SeriesOptionsMap>['data']> | null = null;
  private styleSignature = '';
  private view: ISeriesPrimitivePaneView;
  private tickSize: number;
  private rowTicks: number;
  private colors: FootprintColors;
  /** Buy/sell hue of numbers and markers; candle bodies keep the user colors. */
  private get signUp() {
    return footprintSignColor(this.colors.up, true);
  }
  private get signDown() {
    return footprintSignColor(this.colors.down, false);
  }
  constructor(
    tickSize: number,
    rowTicks: number,
    colors: FootprintColors,
    settings: FootprintSettings = DEFAULT_FOOTPRINT_SETTINGS,
  ) {
    super();
    this.tickSize = tickSize;
    this.rowTicks = rowTicks;
    this.colors = colors;
    this.settings = settings;
    this.view = {
      zOrder: () => 'normal',
      renderer: () => ({ draw: (target) => this.draw(target) }),
    };
    this.liquidityView = {
      zOrder: () => 'bottom',
      renderer: () => ({ draw: (target) => this.drawLiquidity(target) }),
    };
  }
  paneViews() {
    return [this.liquidityView, this.view];
  }
  /** Recorded order-book depth behind the candles; null clears the layer. */
  setLiquidity(grid: LiquidityGrid | null) {
    if (grid === this.liquidity) {
      return;
    }
    this.liquidity = grid;
    this.requestUpdate();
  }
  protected override dataUpdated() {
    this.ohlc = null;
    this.requestUpdate();
  }
  override detached() {
    super.detached();
    this.ohlc = null;
    this.profiles.clear();
    this.profileList = [];
    this.rowsCache = new WeakMap();
    this.heatmapScale = null;
    this.liquidity = null;
    this.liquidityCache = null;
    this.hover = null;
  }
  private levels(profile: FootprintProfile, step: number) {
    const imbalanceKey = `${this.settings.imbalanceRatio}:${this.settings.stackedImbalance}`;
    const cached = this.rowsCache.get(profile);
    if (cached?.step === step && cached.imbalanceKey === imbalanceKey) {
      return cached;
    }
    const rows = cached?.step === step ? cached.rows : footprintRows(profile.rows, step);
    let maxDelta = 0;
    let maxDeltaIndex = -1;
    rows.forEach((row, index) => {
      const delta = Math.abs(row.buy - row.sell);
      if (delta > maxDelta) {
        maxDelta = delta;
        maxDeltaIndex = index;
      }
    });
    const entry = {
      step,
      rows,
      summary: cached?.step === step ? cached.summary : footprintSummary(rows),
      maxDelta,
      maxDeltaIndex,
      imbalance: footprintImbalances(
        rows,
        step,
        this.settings.imbalanceRatio,
        this.settings.stackedImbalance,
      ),
      imbalanceKey,
    };
    this.rowsCache.set(profile, entry);

    return entry;
  }
  /** One scale per loaded profile set, step and mode: panning never re-sorts volumes. */
  private heatScale(step: number) {
    const key = `${step}:${this.settings.heatmapScale}`;
    const cached = this.heatmapScale;
    if (cached?.key === key && cached.profiles === this.profileList) {
      return cached.scale;
    }
    const values: number[] = [];
    for (const profile of this.profileList) {
      for (const row of this.levels(profile, step).rows) {
        values.push(row.sell + row.buy + row.neutral);
      }
    }
    const scale = createHeatmapScale(values, this.settings.heatmapScale);
    this.heatmapScale = { key, profiles: this.profileList, scale };

    return scale;
  }
  /** Crosshair position for the optional time/price header; null clears it. */
  setHover(time: number | null, price: number | null) {
    const next =
      time == null || price == null || !Number.isFinite(price) ? null : { time, price };
    if (next?.time === this.hover?.time && next?.price === this.hover?.price) {
      return;
    }
    this.hover = next;
    if (this.settings.header) {
      this.requestUpdate();
    }
  }
  setProfiles(
    profiles: FootprintProfile[],
    tickSize: number,
    rowTicks: number,
    colors: FootprintColors,
    settings: FootprintSettings = DEFAULT_FOOTPRINT_SETTINGS,
  ) {
    const style = JSON.stringify([tickSize, rowTicks, colors, settings]);
    if (this.profileList === profiles && this.styleSignature === style) {
      return;
    }
    if (this.profileList !== profiles) {
      this.profiles = new Map(profiles.map((p) => [p.time, p]));
      this.profileList = profiles;
    }
    this.styleSignature = style;
    this.tickSize = tickSize;
    this.rowTicks = rowTicks;
    this.colors = colors;
    this.settings = settings;
    this.requestUpdate();
  }
  /** POC / max |delta| badges and stacked-imbalance edge marks for one cell. */
  private drawMarkers(
    ctx: CanvasRenderingContext2D,
    index: number,
    cached: ReturnType<FootprintPrimitive['levels']>,
    left: number,
    upper: number,
    width: number,
    height: number,
    vpr: number,
    highlights: boolean,
  ) {
    const cellHeight = Math.max(1, height - vpr);
    if (cached.imbalance.stackedBuy[index]) {
      ctx.fillStyle = this.signUp;
      ctx.fillRect(left + width - 2 * vpr, upper, 2 * vpr, cellHeight);
    }
    if (cached.imbalance.stackedSell[index]) {
      ctx.fillStyle = this.signDown;
      ctx.fillRect(left, upper, 2 * vpr, cellHeight);
    }
    if (!highlights) {
      return;
    }
    const line = Math.max(1, Math.round(1.5 * vpr));
    if (index === cached.summary.poc) {
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = '#f5c542';
      ctx.fillRect(left, upper, width, cellHeight);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#f5c542';
      ctx.lineWidth = line;
      ctx.strokeRect(left + line / 2, upper + line / 2, width - line, cellHeight - line);
    }
    if (index === cached.maxDeltaIndex && cached.maxDelta > 0) {
      const row = cached.rows[index]!;
      const inset = index === cached.summary.poc ? line * 2 : line / 2;
      ctx.strokeStyle = row.buy >= row.sell ? this.signUp : this.signDown;
      ctx.lineWidth = line;
      ctx.strokeRect(
        left + inset,
        upper + inset,
        Math.max(1, width - inset * 2),
        Math.max(1, cellHeight - inset * 2),
      );
    }
  }
  /** "01:40 4167.35" header above the hovered candle's column. */
  private drawHeader(
    ctx: CanvasRenderingContext2D,
    time: number,
    left: number,
    width: number,
    top: number,
    vpr: number,
  ) {
    if (!this.hover) {
      return;
    }
    const formatter = this.chart.options().localization?.timeFormatter;
    const clock = formatter
      ? formatter(time as Time)
      : new Date(time * 1000).toISOString().slice(11, 16);
    const label = `${clock} ${this.series.priceFormatter().format(this.hover.price)}`;
    ctx.font = `600 ${10 * vpr}px Arial, sans-serif`;
    const boxWidth = ctx.measureText(label).width + 10 * vpr;
    const boxHeight = 16 * vpr;
    const boxLeft = left + width / 2 - boxWidth / 2;
    const boxTop = Math.max(vpr, top - boxHeight - 4 * vpr);
    ctx.fillStyle = this.colors.dark ? '#1b2230' : '#f2f4f8';
    ctx.fillRect(boxLeft, boxTop, boxWidth, boxHeight);
    ctx.strokeStyle = this.colors.dark ? '#3a4558' : '#c6cdd8';
    ctx.lineWidth = Math.max(1, vpr);
    ctx.strokeRect(boxLeft, boxTop, boxWidth, boxHeight);
    ctx.fillStyle = this.colors.dark ? '#e7ecf3' : '#17212f';
    ctx.textAlign = 'center';
    ctx.fillText(label, boxLeft + boxWidth / 2, boxTop + boxHeight / 2);
  }
  /** Display bins and scale per grid, display step and mode (not per frame). */
  private liquidityLayer(grid: LiquidityGrid, step: number) {
    const mode = this.settings.liquidityScale;
    const cached = this.liquidityCache;
    if (cached?.grid === grid && cached.step === step && cached.mode === mode) {
      return cached;
    }
    const bins = new Map<number, LiquidityLevel[]>();
    for (const [time, levels] of grid.columns) {
      bins.set(time, step > grid.step ? liquidityBins(levels, step) : levels);
    }
    this.liquidityCache = {
      grid,
      step,
      mode,
      bins,
      scale: liquidityScale(bins.values(), mode),
    };

    return this.liquidityCache;
  }
  private drawLiquidity(target: CanvasRenderingTarget2D) {
    const grid = this.liquidity;
    if (!grid || !this.settings.liquidity || !grid.columns.size) {
      return;
    }
    const data = this.ohlc ?? (this.ohlc = this.series.data());
    const timeScale = this.chart.timeScale();
    const range = timeScale.getVisibleLogicalRange();
    const reference = data.at(-1);
    if (!range || !reference || !('close' in reference)) {
      return;
    }
    const y0 = this.series.priceToCoordinate(reference.close);
    const y1 = this.series.priceToCoordinate(reference.close + grid.step);
    if (y0 == null || y1 == null) {
      return;
    }
    const layer = this.liquidityLayer(
      grid,
      liquidityDisplayStep(grid.step, Math.abs(y1 - y0) / grid.step),
    );
    const opacity = this.settings.liquidityOpacity / 100;
    const start = Math.max(0, Math.floor(range.from) - 1);
    const end = Math.min(data.length - 1, Math.ceil(range.to) + 1);
    const bucket = Math.max(1, grid.bucketSeconds);
    target.useBitmapCoordinateSpace(
      ({
        context: ctx,
        bitmapSize,
        horizontalPixelRatio: hpr,
        verticalPixelRatio: vpr,
      }) => {
        const spacing = timeScale.options().barSpacing * hpr;
        ctx.save();
        for (let i = start; i <= end; i++) {
          const bar = data[i];
          if (!bar || typeof bar.time !== 'number') {
            continue;
          }
          const offset = (((bar.time - grid.anchor) % bucket) + bucket) % bucket;
          const levels = layer.bins.get(bar.time - offset);
          const coordinate = timeScale.logicalToCoordinate(i as Logical);
          if (!levels || coordinate == null) {
            continue;
          }
          const left = Math.floor(coordinate * hpr - spacing / 2);
          const width = Math.ceil(coordinate * hpr + spacing / 2) - left;
          if (left + width < 0 || left > bitmapSize.width) {
            continue;
          }
          for (const [price, volume] of levels) {
            const top = this.series.priceToCoordinate(price + layer.step);
            const bottom = this.series.priceToCoordinate(price);
            if (top == null || bottom == null) {
              continue;
            }
            const upper = Math.floor(Math.min(top, bottom) * vpr);
            const lower = Math.ceil(Math.max(top, bottom) * vpr);
            if (lower < 0 || upper > bitmapSize.height) {
              continue;
            }
            ctx.fillStyle = liquidityColor(
              layer.scale(volume),
              opacity,
              this.colors.dark,
            );
            ctx.fillRect(left, upper, width, Math.max(1, lower - upper));
          }
        }
        ctx.restore();
      },
    );
  }
  private draw(target: CanvasRenderingTarget2D) {
    const data = this.ohlc ?? (this.ohlc = this.series.data());
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range || !data.length) {
      return;
    }
    const start = Math.max(0, Math.floor(range.from) - 1);
    const end = Math.min(data.length - 1, Math.ceil(range.to) + 1);
    const reference = data[end];
    if (!reference || !('close' in reference)) {
      return;
    }
    let referencePrice = reference.close;
    for (let i = start; i <= end; i++) {
      const bar = data[i];
      if (bar && 'high' in bar) {
        referencePrice = Math.max(referencePrice, bar.high);
      }
    }
    const py = this.series.priceToCoordinate(referencePrice);
    const nextY = this.series.priceToCoordinate(referencePrice + this.tickSize);
    if (py == null || nextY == null) {
      return;
    }
    const step = readableFootprintStep(
      this.tickSize,
      Math.abs(nextY - py) / this.tickSize,
      this.rowTicks,
    );
    const background = footprintBackground(this.colors.background, this.colors.dark);
    const textColor = footprintTextColor(this.colors.text, background);
    target.useBitmapCoordinateSpace(
      ({
        context: ctx,
        bitmapSize,
        horizontalPixelRatio: hpr,
        verticalPixelRatio: vpr,
      }) => {
        const y = (price: number) => {
          const value = this.series.priceToCoordinate(price);

          return value == null ? null : value * vpr;
        };
        const spacing = this.chart.timeScale().options().barSpacing * hpr;
        const half = Math.max(2, Math.min(spacing * 0.45, 160 * hpr));
        const gap = 3 * hpr;
        const features = this.settings;
        const renderMode = footprintRenderMode(
          this.settings.mode,
          spacing / hpr,
          bitmapSize.width / hpr,
        );
        const deltaMode = renderMode !== 'bid-ask';
        // Narrowest zoom: normal OHLC candles; the footprint opens in a window.
        const windowMode = renderMode === 'window';
        const fontSize = deltaMode
          ? Math.max(8, Math.min(11, (spacing / hpr - 6) / 3.8))
          : 11;
        const font = fontSize * vpr;
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.rect(0, 0, bitmapSize.width, bitmapSize.height);
        ctx.clip();
        ctx.font = `${font}px Arial, sans-serif`;
        ctx.textBaseline = 'middle';
        if (features.heatmap && !windowMode) {
          // Traded volume per price bin, behind candles and cells. Not DOM liquidity.
          const scale = this.heatScale(step);
          const opacity = this.settings.heatmapOpacity / 100;
          for (let i = start; i <= end; i++) {
            const bar = data[i]!;
            const profile =
              typeof bar.time === 'number' ? this.profiles.get(bar.time) : undefined;
            const coordinate = profile
              ? this.chart.timeScale().logicalToCoordinate(i as Logical)
              : null;
            if (!profile?.rows.length || coordinate == null) {
              continue;
            }
            const left = coordinate * hpr - (deltaMode ? 0 : spacing / 2);
            if (left + spacing < 0 || left > bitmapSize.width) {
              continue;
            }
            for (const row of this.levels(profile, step).rows) {
              const volume = row.sell + row.buy + row.neutral;
              const yt = y(row.price + step);
              const yb = y(row.price);
              if (!volume || yt == null || yb == null) {
                continue;
              }
              ctx.fillStyle = heatmapColor(scale(volume), opacity);
              ctx.fillRect(
                Math.floor(left),
                Math.floor(Math.min(yt, yb)),
                Math.ceil(spacing),
                Math.max(1, Math.ceil(Math.abs(yb - yt))),
              );
            }
          }
        }
        for (let i = start; i <= end; i++) {
          const bar = data[i]!;
          if (!('open' in bar) || typeof bar.time !== 'number') {
            continue;
          }
          const coordinate = this.chart.timeScale().logicalToCoordinate(i as Logical);
          if (coordinate == null) {
            continue;
          }
          const x = coordinate * hpr;
          const top = y(bar.high);
          const bottom = y(bar.low);
          const open = y(bar.open);
          const close = y(bar.close);
          if (
            top == null ||
            bottom == null ||
            open == null ||
            close == null ||
            x + (deltaMode ? spacing : half) < 0 ||
            x - half > bitmapSize.width
          ) {
            continue;
          }
          const drawCandle = () => {
            const rising = bar.close >= bar.open;
            const fill = rising ? this.colors.up : this.colors.down;
            const border =
              (rising ? this.colors.borderUp : this.colors.borderDown) || fill;
            const width = windowMode
              ? Math.max(1, Math.round(spacing * 0.7))
              : Math.max(1, Math.min(Math.round(5 * hpr), Math.round(spacing * 0.6)));
            const left = Math.round(x - width / 2);
            const bodyTop = Math.round(Math.min(open, close));
            const height = Math.max(
              1,
              Math.round(vpr),
              Math.round(Math.max(open, close)) - bodyTop,
            );
            ctx.globalAlpha = 1;
            if (this.colors.showWicks !== false) {
              const wickWidth = Math.max(1, Math.round(hpr));
              ctx.fillStyle = border;
              ctx.fillRect(
                Math.round(x - wickWidth / 2),
                Math.round(top),
                wickWidth,
                Math.max(1, Math.round(bottom) - Math.round(top)),
              );
            }
            ctx.fillStyle = fill;
            ctx.fillRect(left, bodyTop, width, height);
            if (this.colors.showBorders !== false) {
              // Integer, non-overlapping edge strips preserve thin borders and
              // hollow candle fills at fractional display scaling and on dojis.
              ctx.fillStyle = border;
              const edge = Math.max(1, Math.round(hpr));
              const leftWidth = Math.min(edge, width);
              const rightWidth = Math.min(edge, width - leftWidth);
              ctx.fillRect(left, bodyTop, leftWidth, height);
              if (rightWidth) {
                ctx.fillRect(left + width - rightWidth, bodyTop, rightWidth, height);
              }
              const inner = width - leftWidth - rightWidth;
              const cap = Math.min(height, Math.max(1, Math.round(vpr)));
              if (inner > 0) {
                ctx.fillRect(left + leftWidth, bodyTop, inner, cap);
                const bottomCap = Math.min(cap, height - cap);
                if (bottomCap > 0) {
                  ctx.fillRect(
                    left + leftWidth,
                    bodyTop + height - bottomCap,
                    inner,
                    bottomCap,
                  );
                }
              }
            }
          };
          const profile = this.profiles.get(bar.time);
          if (!profile?.rows.length || windowMode) {
            drawCandle();
            continue;
          }
          const cached = this.levels(profile, step);
          const rows = cached.rows;
          const summary = cached.summary;
          const maxDelta = cached.maxDelta;
          const imbalance = cached.imbalance;
          const columnLeft = deltaMode ? x + gap : x - half;
          const columnWidth = deltaMode ? Math.max(1, spacing - gap * 2) : half * 2;
          for (let j = 0; j < rows.length; j++) {
            const row = rows[j]!;
            const yt = y(row.price + step);
            const yb = y(row.price);
            if (yt == null || yb == null) {
              continue;
            }
            const upper = Math.min(yt, yb);
            const height = Math.abs(yb - yt);
            if (upper > bitmapSize.height || upper + height < 0) {
              continue;
            }
            const center = upper + height / 2;
            const cellWidth = half - gap;
            const opacity = (value: number) =>
              value > 0
                ? 0.08 + 0.38 * Math.sqrt(value / Math.max(1, summary.maximum))
                : 0;
            if (deltaMode) {
              const delta = row.buy - row.sell;
              const color =
                delta > 0 ? this.signUp : delta < 0 ? this.signDown : this.colors.text;
              const alpha =
                delta === 0
                  ? 0
                  : 0.08 + 0.38 * Math.sqrt(Math.abs(delta) / Math.max(1, maxDelta));
              const left = x + gap;
              const width = Math.max(1, spacing - gap * 2);
              ctx.fillStyle = color;
              ctx.globalAlpha = alpha;
              if (alpha > 0) {
                ctx.fillRect(left, upper, width, Math.max(1, height - vpr));
              }
              ctx.globalAlpha = 1;
              if (j === summary.poc && !features.highlights) {
                ctx.strokeStyle = this.colors.dark ? '#8794a8' : '#768295';
                ctx.lineWidth = Math.max(1, vpr);
                ctx.strokeRect(left, upper, width, Math.max(1, height - vpr));
              }
              this.drawMarkers(
                ctx,
                j,
                cached,
                left,
                upper,
                width,
                height,
                vpr,
                features.highlights,
              );
              ctx.textAlign = 'center';
              ctx.font = `${Math.abs(delta) >= 0.6 * (row.buy + row.sell) && delta !== 0 ? '600 ' : ''}${font}px Arial, sans-serif`;
              ctx.fillStyle = footprintTextColor(
                color,
                footprintCellBackground(color, alpha, background),
              );
              ctx.fillText(
                `${delta > 0 ? '+' : ''}${footprintNumber(delta)}`,
                left + width / 2,
                center,
                Math.max(1, width - 2 * hpr),
              );
              ctx.font = `${font}px Arial, sans-serif`;
              continue;
            }
            for (const [value, left, color] of [
              [row.sell, x - half, this.signDown],
              [row.buy, x + gap, this.signUp],
            ] as const) {
              if (value <= 0) {
                continue;
              }
              ctx.fillStyle = color;
              ctx.globalAlpha = opacity(value);
              ctx.fillRect(left, upper, cellWidth, Math.max(1, height - vpr));
            }
            ctx.globalAlpha = 1;
            if (j === summary.poc && !features.highlights) {
              ctx.strokeStyle = this.colors.dark ? '#8794a8' : '#768295';
              ctx.lineWidth = Math.max(1, vpr);
              ctx.strokeRect(x - half, upper, half * 2, Math.max(1, height - vpr));
            }
            this.drawMarkers(
              ctx,
              j,
              cached,
              x - half,
              upper,
              half * 2,
              height,
              vpr,
              features.highlights,
            );
            const buyImbalance = imbalance.buy[j];
            const sellImbalance = imbalance.sell[j];
            ctx.textAlign = 'right';
            ctx.font = `${sellImbalance ? '600 ' : ''}${font}px Arial, sans-serif`;
            ctx.fillStyle = footprintTextColor(
              sellImbalance ? this.signDown : this.colors.text,
              footprintCellBackground(this.signDown, opacity(row.sell), background),
            );
            ctx.fillText(
              row.sell ? footprintNumber(row.sell) : '·',
              x - gap * 2,
              center,
              cellWidth - gap,
            );
            ctx.textAlign = 'left';
            ctx.font = `${buyImbalance ? '600 ' : ''}${font}px Arial, sans-serif`;
            ctx.fillStyle = footprintTextColor(
              buyImbalance ? this.signUp : this.colors.text,
              footprintCellBackground(this.signUp, opacity(row.buy), background),
            );
            ctx.fillText(
              row.buy ? footprintNumber(row.buy) : '·',
              x + gap * 2,
              center,
              cellWidth - gap,
            );
            ctx.font = `${font}px Arial, sans-serif`;
          }
          if (features.deltaBar) {
            const topRow = rows.at(-1)!;
            const yt = y(topRow.price + step);
            const yb = y(rows[0]!.price);
            if (yt != null && yb != null) {
              const barWidth = Math.max(2, Math.round(3 * hpr));
              const barLeft = Math.round(columnLeft + columnWidth - barWidth);
              const upper = Math.min(yt, yb);
              const length = Math.abs(yb - yt);
              const color = summary.delta >= 0 ? this.signUp : this.signDown;
              const share =
                summary.buy + summary.sell > 0
                  ? Math.abs(summary.delta) / (summary.buy + summary.sell)
                  : 0;
              ctx.fillStyle = color;
              ctx.globalAlpha = 0.28;
              ctx.fillRect(barLeft, upper, barWidth, Math.max(1, length));
              ctx.globalAlpha = 0.95;
              const filled = Math.max(vpr, length * share);
              ctx.fillRect(
                barLeft,
                summary.delta >= 0 ? upper + length - filled : upper,
                barWidth,
                filled,
              );
              ctx.globalAlpha = 1;
            }
          }
          if (features.header && this.hover?.time === bar.time) {
            this.drawHeader(
              ctx,
              bar.time,
              columnLeft,
              columnWidth,
              y(rows.at(-1)!.price + step) ?? top,
              vpr,
            );
          }
          const lastRow = rows[0];
          const lastY = lastRow ? y(lastRow.price) : null;
          const footer = Math.max(bottom, lastY ?? bottom) + 12 * vpr;
          const footerX = deltaMode ? x + spacing / 2 : x;
          const footerWidth = deltaMode ? Math.max(1, spacing - gap * 2) : half * 2;
          ctx.textAlign = 'center';
          ctx.font = `${Math.min(10, fontSize) * vpr}px Arial, sans-serif`;
          ctx.fillStyle = textColor;
          ctx.fillText(
            `V ${footprintNumber(summary.total)}`,
            footerX,
            footer,
            footerWidth,
          );
          ctx.fillStyle = footprintTextColor(
            summary.delta >= 0 ? this.signUp : this.signDown,
            background,
          );
          ctx.fillText(
            `Δ ${summary.delta > 0 ? '+' : ''}${footprintNumber(summary.delta)}`,
            footerX,
            footer + 13 * vpr,
            footerWidth,
          );
          ctx.font = `${font}px Arial, sans-serif`;
          // Paint OHLC after the footprint cells and POC outline so the candle
          // keeps its configured fill, border and wick colors while data loads.
          drawCandle();
        }
        ctx.restore();
      },
    );
  }
}
