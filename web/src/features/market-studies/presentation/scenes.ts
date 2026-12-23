import type { Candle } from '../../../shared/types/market.ts';
import type { JsonObject } from '../../../shared/types/json.ts';
import { emptyScene, type Scene } from '../../terminal/lib/overlay-indicators/scene.ts';
import { numberInput } from '../calculations/series.ts';
import { calculateStructure } from '../calculations/structure.ts';
import { profileColorWithOpacity } from '../../terminal/lib/profileOpacity.ts';
import { calculateTrendlines, trendlinePrice } from '../calculations/trendlines.ts';

const ink = (inputs: JsonObject, key: string, fallback: string) =>
  typeof inputs[key] === 'string' ? inputs[key] : fallback;

export function structureScene(bars: readonly Candle[], inputs: JsonObject): Scene {
  const scene = emptyScene();
  const events = calculateStructure(bars, inputs).filter(
    (event) => inputs[event.kind === 'MSS' ? 'showMss' : 'showMsb'] !== false,
  );
  for (const event of events.slice(
    -Math.round(numberInput(inputs, 'maxEvents', 50, 1, 200)),
  )) {
    const color =
      event.direction === 1
        ? ink(inputs, 'bullColor', '#089981')
        : ink(inputs, 'bearColor', '#f23645');
    const kind = event.kind === 'MSS' ? 'mss' : 'msb';
    const opacity = numberInput(inputs, 'lineOpacity', 100, 5, 100) / 100;
    if (inputs.showLines !== false) {
      scene.lines.push({
        x1: event.anchor.index,
        x2: event.index,
        y1: event.anchor.price,
        y2: event.anchor.price,
        color: opacity === 1 ? color : profileColorWithOpacity(color, opacity * 100),
        style: ['solid', 'dashed', 'dotted'].includes(String(inputs[`${kind}LineStyle`]))
          ? String(inputs[`${kind}LineStyle`])
          : event.kind === 'MSS'
            ? 'solid'
            : 'dashed',
        width: numberInput(
          inputs,
          `${kind}LineWidth`,
          numberInput(inputs, 'lineWidth', 1, 1, 4),
          1,
          4,
        ),
      });
    }
    if (inputs.showLabels !== false) {
      scene.texts.push({
        x:
          inputs.textPosition === 'start'
            ? event.anchor.index
            : inputs.textPosition === 'end'
              ? event.index
              : (event.anchor.index + event.index) / 2,
        y: event.anchor.price,
        text:
          typeof inputs[`${kind}Text`] === 'string'
            ? String(inputs[`${kind}Text`]).slice(0, 40)
            : event.kind,
        color:
          inputs.textUseDirectionColor === false
            ? ink(inputs, 'textColor', '#96969f')
            : color,
        size: numberInput(inputs, 'textSize', 10, 8, 28),
        fontFamily: 'Inter Variable, Inter, sans-serif',
        offsetY:
          numberInput(inputs, 'textOffset', 9, 0, 60) *
          (inputs.textSide === 'above'
            ? -1
            : inputs.textSide === 'below'
              ? 1
              : -event.direction),
        bold:
          typeof inputs.textBold === 'boolean' ? inputs.textBold : event.kind === 'MSS',
      });
    }
  }

  return scene;
}

export function trendScene(bars: readonly Candle[], inputs: JsonObject): Scene {
  const scene = emptyScene();
  const result = calculateTrendlines(bars, inputs);
  const visible = (line: (typeof result.lines)[number]) =>
    inputs[line.side === 1 ? 'showSupport' : 'showResistance'] !== false &&
    inputs[
      line.stage === 'forming'
        ? 'showForming'
        : line.stage === 'confirmed'
          ? 'showConfirmed'
          : 'showBroken'
    ] !== false;
  const support = ink(inputs, 'supportColor', '#00a89d');
  const resistance = ink(inputs, 'resistanceColor', '#e8365f');
  for (const line of result.lines.filter(visible)) {
    const color =
      line.stage === 'broken'
        ? ink(inputs, 'brokenColor', '#5c6b80')
        : line.side === 1
          ? support
          : resistance;
    scene.lines.push({
      x1: line.anchor.index,
      x2: line.end,
      y1: line.anchor.price,
      y2: trendlinePrice(line, line.end),
      color,
      width: numberInput(
        inputs,
        `${line.stage}Width`,
        line.stage === 'confirmed' ? 2 : 1,
        1,
        4,
      ),
      style: ink(
        inputs,
        `${line.stage}Style`,
        line.stage === 'forming'
          ? 'dotted'
          : line.stage === 'confirmed'
            ? 'solid'
            : 'dashed',
      ),
    });
    if (
      inputs.showTouchCount !== false &&
      line.touches >= numberInput(inputs, 'touchesNeeded', 3, 3, 6)
    ) {
      scene.texts.push({
        x: line.end,
        y: trendlinePrice(line, line.end),
        text: `×${line.touches}`,
        color,
        size: 10,
        align: 'left',
        offsetX: 5,
      });
    }
  }
  for (const signal of result.signals) {
    if (
      inputs[
        signal.kind === 'touch'
          ? 'showTouches'
          : signal.kind === 'break'
            ? 'showBreakout'
            : 'showRetest'
      ] === false
    ) {
      continue;
    }
    const color =
      signal.grade === 'A'
        ? ink(inputs, 'breakColor', '#d99b1e')
        : signal.direction === 1
          ? support
          : resistance;
    scene.texts.push({
      x: signal.index,
      y: signal.price,
      text:
        signal.kind === 'touch'
          ? '●'
          : signal.kind === 'break'
            ? `B · ${signal.grade}`
            : 'R',
      color,
      size: signal.kind === 'touch' ? 8 : 10,
      offsetY: signal.direction === 1 ? 11 : -11,
      bold: true,
    });
  }
  if (inputs.showChannel !== false && result.channel && result.channel.every(visible)) {
    const [lower, upper] = result.channel;
    const start = Math.max(lower.anchor.index, upper.anchor.index);
    const end = Math.min(lower.end, upper.end);
    const color = ink(inputs, 'channelColor', '#d99b1e');
    if (end > start) {
      scene.polygons = [
        {
          color: /^#[0-9a-f]{6}$/i.test(color) ? `${color}1a` : color,
          points: [
            { x: start, y: trendlinePrice(lower, start) },
            { x: end, y: trendlinePrice(lower, end) },
            { x: end, y: trendlinePrice(upper, end) },
            { x: start, y: trendlinePrice(upper, start) },
          ],
        },
      ];
    }
  }

  return scene;
}
