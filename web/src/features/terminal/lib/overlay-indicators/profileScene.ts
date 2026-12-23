import type { IctBar } from '../ict/engine.ts';
import { volumeLabel } from '../ict/engine.ts';
import { profileColorWithOpacity } from '../profileOpacity.ts';
import type { DynamicProfileRuntime } from './dynamicProfile.ts';
import { nodeName, preserveHistory, usesZone, type KeyLevel } from './dynamicProfile.ts';
import { emptyScene, type Scene, type XSpace } from './scene.ts';
import type { Values } from './settings.ts';
export function alpha(color: string, transparency: number) {
  const base = color.slice(0, 7);
  const opacity = color.length === 9 ? parseInt(color.slice(7), 16) / 255 : 1;

  return (
    base +
    Math.round(Math.max(0, Math.min(1, (1 - transparency / 100) * opacity)) * 255)
      .toString(16)
      .padStart(2, '0')
  );
}

function mix(a: string, b: string, t: number) {
  return (
    '#' +
    [1, 3, 5]
      .map((i) =>
        Math.round(
          parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t,
        )
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

const pct = (value: number) => `${value.toFixed(1)}%`;
export function profileScene(
  runtime: DynamicProfileRuntime,
  bars: IctBar[],
  v: Values,
  dark: boolean,
): Scene {
  const scene = emptyScene();
  const p = runtime.profile;
  if (!bars.length || !p) {
    return scene;
  }
  const last = bars.length - 1;
  const price = bars[last]!.close;
  const n = (key: string) => Number(v[key]);
  const s = (key: string) => String(v[key]);
  const fg = dark ? '#d1d4dc' : '#131722';
  const bg = dark ? '#131722' : '#ffffff';
  const anchor = v.extendFromCurrent ? last : p.updated;
  const right = anchor + (v.extendFromCurrent ? n('extendBars') : n('levelExtension'));
  const pinned =
    v.profilePlacement === 'Stick right' || v.profilePlacement === 'Stick left';
  const placement =
    v.profilePlacement === 'Right' || v.profilePlacement === 'Stick right';
  const profileSpace: XSpace = pinned
    ? placement
      ? 'pane-right'
      : 'pane-left'
    : 'logical';
  const histWidth = pinned
    ? n('pinnedProfileWidth')
    : placement
      ? n('profileWidth')
      : Math.min(n('profileWidth'), p.bars);
  const histStart = pinned
    ? placement
      ? -n('profileEdgePadding') - histWidth
      : n('profileEdgePadding')
    : placement
      ? anchor + n('profileOffset')
      : p.left;
  const histEnd = histStart + histWidth;
  const contrast = s('contrastMode');
  const zoneAlpha =
    contrast === 'Custom'
      ? n('zoneFillTransparency')
      : contrast === 'Bright'
        ? 72
        : contrast === 'Balanced'
          ? 78
          : 84;
  const borderAlpha =
    contrast === 'Custom'
      ? n('zoneBorderTransparency')
      : contrast === 'Bright'
        ? 48
        : contrast === 'Balanced'
          ? 58
          : 68;
  const historyAlpha =
    contrast === 'Custom'
      ? n('inactiveTransparency')
      : contrast === 'Bright'
        ? 78
        : contrast === 'Balanced'
          ? 83
          : 88;
  const lineAlpha =
    contrast === 'Bright' || contrast === 'Custom'
      ? 4
      : contrast === 'Balanced'
        ? 12
        : 22;
  const color = (l: KeyLevel) =>
    l.kind === 0
      ? fg
      : l.side === 1
        ? s('green')
        : l.side === -1
          ? s('red')
          : mix(s('neut'), fg, 0.3);
  const rowColor = (up: number) =>
    mix(
      mix(s('neut'), fg, 0.6),
      s(up >= 0.5 ? 'green' : 'red'),
      Math.sqrt(Math.min(1, Math.abs(up - 0.5) * 5)),
    );
  const line = (
    x1: number,
    x2: number,
    y1: number,
    y2: number,
    col: string,
    width = n('lineWidth'),
    style = 'solid',
    xSpace: XSpace = 'logical',
    x2Space?: XSpace,
  ) => scene.lines.push({ x1, x2, y1, y2, color: col, width, style, xSpace, x2Space });
  const profileLine = (
    x1: number,
    x2: number,
    y1: number,
    y2: number,
    col: string,
    width = n('lineWidth'),
  ) =>
    scene.lines.push({
      x1,
      x2,
      y1,
      y2,
      color: col,
      width,
      style: 'solid',
      xSpace: profileSpace,
      layer: 'profile',
    });
  const unit = Math.max(runtime.atr, runtime.tick);
  if (p.valid) {
    if (
      v.showBackground &&
      (v.backgroundMode === 'Profile Range' || v.backgroundMode === 'Both')
    ) {
      scene.boxes.push({
        left: p.left,
        right: anchor,
        top: p.bottom + p.step * p.volumes.length,
        bottom: p.bottom,
        color: alpha(fg, 94),
        border: alpha(fg, 76),
        width: n('lineWidth'),
      });
    }
    if (
      v.showBackground &&
      (v.backgroundMode === 'Value Area' || v.backgroundMode === 'Both')
    ) {
      scene.boxes.push({
        left: p.left,
        right: anchor,
        top: p.vah,
        bottom: p.val,
        color: alpha(fg, 92),
      });
    }
    if (v.showProfile) {
      let prior: { x: number; y: number } | undefined;
      for (let i = 0; i < p.volumes.length; i++) {
        const vol = p.volumes[i]!;
        const share = vol / p.maximum;
        if (vol <= 0) {
          continue;
        }
        const width = Math.max(1, Math.round(share * histWidth));
        const left = placement ? histEnd - width : histStart;
        const edge = placement ? left : left + width;
        const bottom = p.bottom + i * p.step;
        const top = bottom + p.step;
        const up = p.ups[i]! / vol;
        const isPoc = i === p.pocRow;
        const col = v.profileColorMode === 'Relative Volume' ? fg : rowColor(up);
        const opacity = n('profileOpacity');
        const gap = (p.step * n('profileRowGap')) / 100;
        const border = profileColorWithOpacity(isPoc ? fg : col, opacity);
        if (v.profileColorMode === 'Up / Down') {
          const split = left + Math.round(width * up);
          if (split > left) {
            scene.boxes.push({
              layer: 'profile',
              left,
              right: split,
              top: top - gap,
              bottom: bottom + gap,
              color: profileColorWithOpacity(s('green'), opacity),
              border: isPoc ? border : profileColorWithOpacity(s('green'), opacity),
              width: n('lineWidth'),
              xSpace: profileSpace,
            });
          }
          if (left + width > split) {
            scene.boxes.push({
              layer: 'profile',
              left: split,
              right: left + width,
              top: top - gap,
              bottom: bottom + gap,
              color: profileColorWithOpacity(s('red'), opacity),
              border: isPoc ? border : profileColorWithOpacity(s('red'), opacity),
              width: n('lineWidth'),
              xSpace: profileSpace,
            });
          }
        } else {
          scene.boxes.push({
            layer: 'profile',
            left,
            right: left + width,
            top: top - gap,
            bottom: bottom + gap,
            color: profileColorWithOpacity(col, opacity),
            border,
            width: isPoc ? n('pocWidth') : n('lineWidth'),
            xSpace: profileSpace,
          });
        }
        if (v.showAccents && n('profileOpacity') > 0) {
          if (prior) {
            profileLine(
              prior.x,
              edge,
              prior.y,
              bottom,
              alpha(rowColor(p.upTotal / p.total), 25),
            );
          }
          profileLine(edge, edge, bottom, top, alpha(rowColor(p.upTotal / p.total), 25));
          prior = { x: edge, y: top };
        }
      }
      if (v.showAccents && n('profileOpacity') > 0) {
        const edge = placement ? histEnd : histStart;
        const tick = edge + (placement ? 3 : -3);
        const accent = rowColor(p.upTotal / p.total);
        profileLine(
          edge,
          edge,
          p.bottom,
          p.bottom + p.volumes.length * p.step,
          alpha(fg, 66),
        );
        profileLine(edge, edge, p.val, p.vah, alpha(accent, 8));
        profileLine(edge, tick, p.vah, p.vah, alpha(accent, 8));
        profileLine(edge, tick, p.val, p.val, alpha(accent, 8));
        profileLine(edge, tick, p.poc, p.poc, fg, n('pocWidth'));
      }
    }
  }
  for (const l of runtime.levels) {
    if ((l.active && !l.visible) || (!l.active && !preserveHistory(l.kind, v))) {
      continue;
    }
    const col = l.active ? color(l) : fg;
    const end = l.active ? right : (l.ended ?? l.lastSeen);
    const zone = usesZone(l.kind, v);
    const focus = v.focusNearby
      ? 1 - Math.min(1, Math.max(l.bottom - price, price - l.top, 0) / (unit * 4))
      : 0;
    if (zone) {
      scene.boxes.push({
        left: l.born,
        right: end,
        top: l.top,
        bottom: l.bottom,
        color: alpha(col, l.active ? zoneAlpha - focus * 6 : historyAlpha + 9),
        border: alpha(col, l.active ? borderAlpha - focus * 8 : historyAlpha),
        width: n('lineWidth'),
      });
    }
    if (!zone || v.showCenterLine) {
      line(
        l.born,
        end,
        l.price,
        l.price,
        alpha(col, l.active ? (zone ? 24 - focus * 10 : lineAlpha) : historyAlpha),
        l.kind === 0 ? n('pocWidth') : n('lineWidth'),
        !l.active || zone ? 'dotted' : l.kind < 0 && l.kind !== -2 ? 'dashed' : 'solid',
      );
    }
    if (l.active && v.showAccents) {
      const cap = Math.max(l.born, right - 3);
      if (zone) {
        line(right, right, l.bottom, l.top, alpha(col, 26 - focus * 14));
        line(cap, right, l.top, l.top, alpha(col, 20));
        line(cap, right, l.bottom, l.bottom, alpha(col, 20));
        if (v.visualStyle === 'Volume Balance') {
          const split = l.bottom + ((l.top - l.bottom) * l.upShare) / 100;
          scene.boxes.push(
            {
              left: Math.max(l.born, right - 2),
              right,
              top: split,
              bottom: l.bottom,
              color: alpha(s('green'), 20),
            },
            {
              left: Math.max(l.born, right - 2),
              right,
              top: l.top,
              bottom: split,
              color: alpha(s('red'), 20),
            },
          );
        } else {
          const half = (l.top - l.bottom) / (2 * (n('zoneRadius') * 2 + 1));
          scene.boxes.push({
            left: Math.max(l.born, right - 28),
            right,
            top: Math.min(l.top, l.price + half),
            bottom: Math.max(l.bottom, l.price - half),
            color: alpha(col, zoneAlpha - 4 - focus * 6),
          });
        }
      } else {
        const start = Math.max(l.born, right - 50);
        line(start, right, l.price, l.price, alpha(col, 88), l.kind === 0 ? 12 : 8);
        line(start, right, l.price, l.price, alpha(col, 74), l.kind === 0 ? 6 : 4);
        line(
          cap,
          right,
          l.price,
          l.price,
          col,
          l.kind === 0 ? n('pocWidth') : n('lineWidth'),
        );
      }
    }
  }
  if (v.showLevelLabels) {
    const labels: number[] = [];
    const x = pinned
      ? placement
        ? histStart - 8
        : histEnd + 8
      : v.showProfile && placement
        ? Math.max(right + 4, histEnd + 7)
        : right + 4;
    const gap = Math.max((unit * n('labelSizeInput')) / 24, runtime.tick * 4);
    const levels = runtime.levels
      .filter((l) => l.active && l.visible)
      .sort(
        (a, b) =>
          Math.max(a.bottom - price, price - a.top, 0) -
          Math.max(b.bottom - price, price - b.top, 0),
      );
    for (const l of levels) {
      if (labels.length >= n('maxLevelLabels')) {
        break;
      }
      if (labels.some((p) => Math.abs(p - l.price) < gap)) {
        continue;
      }
      labels.push(l.price);
      const col = color(l);
      const symbol =
        l.kind === 0
          ? '◆'
          : l.kind === 1 || l.kind === 3
            ? '●'
            : l.kind === -1 || l.kind === -3
              ? '○'
              : '─';
      const metric =
        v.labelMetric === 'Volume Share'
          ? ` ${pct(l.share)} VOL`
          : v.labelMetric === 'Row Strength'
            ? ` ${pct(l.strength)} ROW`
            : v.labelMetric === 'Up Volume'
              ? ` ${pct(l.upShare)} UP`
              : '';
      const text = `${symbol} ${nodeName(l.kind).toUpperCase()}${metric}${v.showPrices ? ` · ${Number(l.price.toFixed(6))}` : ''}`;
      line(
        right,
        x,
        l.price,
        l.price,
        alpha(col, 64),
        n('lineWidth'),
        'dotted',
        'logical',
        profileSpace,
      );
      scene.texts.push({
        x,
        y: l.price,
        text,
        color: dark ? col : mix(col, fg, 0.42),
        size: n('labelSizeInput'),
        align: pinned && placement ? 'right' : 'left',
        offsetX: n('textOffsetX'),
        offsetY: n('textOffsetY'),
        background: v.showAccents ? mix(bg, col, 0.14) : bg,
        paddingX: 6,
        paddingY: 3,
        radius: 3,
        xSpace: profileSpace,
      });
    }
  }
  for (const key of ['poc', 'vah', 'val'] as const) {
    if (
      key === 'poc'
        ? !(v.enablePoc && v.pocMode === 'Developing')
        : !(v.enableValueArea && v.valueAreaMode === 'Developing')
    ) {
      continue;
    }
    const col = key === 'poc' ? fg : s(key === 'vah' ? 'red' : 'green');
    for (let i = 1; i < runtime.paths.length; i++) {
      const a = runtime.paths[i - 1]!;
      const b = runtime.paths[i]!;
      line(
        a.index,
        b.index,
        a[key],
        a[key],
        alpha(col, lineAlpha),
        key === 'poc' ? n('pocWidth') : n('lineWidth'),
      );
      if (a[key] !== b[key]) {
        line(b.index, b.index, a[key], b[key], alpha(col, lineAlpha));
      }
    }
  }
  if (v.showSignals) {
    for (const signal of runtime.signals) {
      const symbol =
        signal.priority === 2
          ? '◆'
          : signal.bullish
            ? signal.priority === 1
              ? '△'
              : '▲'
            : signal.priority === 1
              ? '▽'
              : '▼';
      scene.texts.push({
        behindBoxes: true,
        x: signal.index,
        y: signal.price,
        text: symbol + (v.signalDisplay === 'Markers + Text' ? ` ${signal.text}` : ''),
        color: s(signal.bullish ? 'green' : 'red'),
        size: 12,
        baseline: signal.bullish ? 'top' : 'bottom',
      });
    }
  }

  return scene;
}
export function profileMetrics(
  runtime: DynamicProfileRuntime,
  bars: IctBar[],
  v: Values,
): [string, string][] {
  const p = runtime.profile;
  const price = bars.at(-1)?.close ?? 0;
  const unit = Math.max(runtime.atr, runtime.tick);
  const active = runtime.levels.filter((l) => l.active);
  const visible = active.filter((l) => l.visible);
  const above = visible
    .filter((l) => l.bottom > price)
    .sort((a, b) => a.bottom - b.bottom)[0];
  const below = visible.filter((l) => l.top < price).sort((a, b) => b.top - a.top)[0];
  const detail = (l: KeyLevel | undefined, above: boolean) =>
    l
      ? `${nodeName(l.kind)} ${Number((above ? l.bottom : l.top).toFixed(5))} · ${(Math.abs((above ? l.bottom : l.top) - price) / unit).toFixed(2)} ATR`
      : 'None';
  const rows: [string, string][] = [
    [
      'Value area',
      !p?.valid
        ? 'No volume profile'
        : price > p.vah
          ? 'Above value'
          : price < p.val
            ? 'Below value'
            : 'Inside value',
    ],
    ['POC distance', p?.valid ? `${((price - p.poc) / unit).toFixed(2)} ATR` : 'N/A'],
    ['Nearest above', detail(above, true)],
    ['Nearest below', detail(below, false)],
    [
      'Relative volume',
      runtime.relativeVolume == null ? 'N/A' : `${runtime.relativeVolume.toFixed(2)}x`,
    ],
  ];
  if (v.tableMode === 'Detailed') {
    rows.push(
      [
        'Profile',
        p
          ? `${v.profileMode} · ${p.bars} bars · age ${bars.length - 1 - p.updated}`
          : 'Waiting for closed bars',
      ],
      ['Profile volume', p?.valid ? volumeLabel(p.total) : 'N/A'],
      [
        'Sampling',
        p && v.useLowerTimeframe
          ? `${pct((100 * p.lowerBars) / p.bars)} LTF coverage`
          : 'Chart tick volume',
      ],
      [
        'Up / down estimate',
        p?.valid
          ? `${pct((100 * p.upTotal) / p.total)} / ${pct(100 * (1 - p.upTotal / p.total))}`
          : 'N/A',
      ],
      ['Active / stored', `${active.length} / ${runtime.levels.length}`],
      ['Last signal', runtime.lastSignal],
    );
  }

  return rows;
}
