import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type {
  ISeriesPrimitivePaneView,
  Logical,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';
import { PluginBase } from '../../../terminal/lib/chart-plugins/plugin-base.ts';
import { bubbleDiameter, type VolumeBubble } from '../../calculations/bubbles.ts';

export interface BubblePaint {
  sensitivity: number;
  scale: number;
  opacity: number;
  showVolume: boolean;
  up: string;
  down: string;
}

/** Pixel-sized circles; native time/price transforms own panning, zoom and DPR. */
export class BubblePrimitive extends PluginBase {
  private marks: VolumeBubble[] = [];
  private paint: BubblePaint = {
    sensitivity: 1,
    scale: 1,
    opacity: 0.7,
    showVolume: false,
    up: '#089981',
    down: '#f23645',
  };
  private offset = 0;
  private view: ISeriesPrimitivePaneView = {
    zOrder: () => 'normal',
    renderer: () => ({ draw: (target) => this.draw(target) }),
  };

  override attached(params: SeriesAttachedParameter<Time>) {
    super.attached(params);
    this.requestUpdate();
  }

  paneViews() {
    return [this.view];
  }

  setData(marks: VolumeBubble[], paint: BubblePaint, offset: number) {
    this.marks = marks;
    this.paint = paint;
    this.offset = offset;
    this.requestUpdate();
  }

  private draw(target: CanvasRenderingTarget2D) {
    target.useBitmapCoordinateSpace(
      ({
        context: ctx,
        horizontalPixelRatio: hpr,
        verticalPixelRatio: vpr,
        bitmapSize,
      }) => {
        const scale = this.chart.timeScale();
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, bitmapSize.width, bitmapSize.height);
        ctx.clip();
        for (const mark of this.marks) {
          const x = scale.logicalToCoordinate((mark.index + this.offset) as Logical);
          const y = this.series.priceToCoordinate(mark.price);
          const radius =
            bubbleDiameter(mark.normalized * this.paint.sensitivity, this.paint.scale) /
            2;
          if (
            x == null ||
            y == null ||
            x + radius < 0 ||
            x - radius > bitmapSize.width / hpr
          ) {
            continue;
          }
          const color = mark.direction === 1 ? this.paint.up : this.paint.down;
          ctx.beginPath();
          ctx.ellipse(x * hpr, y * vpr, radius * hpr, radius * vpr, 0, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.globalAlpha = this.paint.opacity;
          ctx.fill();
          ctx.globalAlpha = Math.min(1, this.paint.opacity + 0.2);
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(1, vpr);
          ctx.stroke();
          if (this.paint.showVolume) {
            ctx.globalAlpha = 1;
            ctx.font = `500 ${10 * vpr}px Inter, sans-serif`;
            ctx.textAlign = 'center';
            ctx.fillStyle = color;
            ctx.fillText(
              Intl.NumberFormat('en', {
                notation: 'compact',
                maximumFractionDigits: 1,
              }).format(mark.volume),
              x * hpr,
              (y + radius + 12) * vpr,
            );
          }
        }
        ctx.restore();
      },
    );
  }
}
