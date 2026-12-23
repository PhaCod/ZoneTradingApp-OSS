import { describe, expect, it } from 'vitest';
import {
  buildProfile,
  DynamicProfileRuntime,
  findCandidates,
  nodeAt,
  type KeyLevel,
} from '../../../../src/features/terminal/lib/overlay-indicators/dynamicProfile.ts';
import { profileScene } from '../../../../src/features/terminal/lib/overlay-indicators/profileScene.ts';
import { normalizeOverlay } from '../../../../src/features/terminal/lib/overlay-indicators/settings.ts';
import type { IctBar } from '../../../../src/features/terminal/lib/ict/engine.ts';
const v = normalizeOverlay('DYNAMIC_PROFILE', {
  resolution: 20,
  smoothing: 0,
  refreshBars: 1,
});
const bar = (i: number, close = 30, volume = 100): IctBar => ({
  time: i * 60,
  open: close,
  high: close + 1,
  low: close - 1,
  close,
  volume,
});
describe('Dynamic Profile Pine port', () => {
  it.each(['Directional', 'Up / Down', 'Relative Volume'])(
    'uses absolute opacity for every %s row, independent of contrast or color alpha',
    (profileColorMode) => {
      const bars = Array.from({ length: 20 }, (_, i) => bar(i));
      const runtime = new DynamicProfileRuntime(v, 0.01);
      runtime.update(bars, [], 1, 60, 1200);
      for (const profileOpacity of [0, 50, 100]) {
        for (const contrastMode of ['Bright', 'Balanced', 'Soft', 'Custom']) {
          const values = normalizeOverlay('DYNAMIC_PROFILE', {
            ...v,
            profileOpacity,
            profileColorMode,
            contrastMode,
            green: '#00ff0010',
            red: '#ff000020',
            profilePlacement: 'Stick left',
            showBackground: false,
            showAccents: false,
          });
          const rows = profileScene(runtime, bars, values, false).boxes.filter(
            (b) => b.xSpace === 'pane-left',
          );
          expect(rows.length).toBeGreaterThan(0);
          for (const row of rows) {
            expect(row.layer).toBe('profile');
            expect(row.color.slice(7)).toBe(
              profileOpacity === 0 ? '00' : profileOpacity === 50 ? '80' : 'ff',
            );
            expect(row.border?.slice(7)).toBe(row.color.slice(7));
            expect(row.top - row.bottom).toBeCloseTo(runtime.profile!.step);
          }
        }
      }
    },
  );
  it('calculates more rows than the JavaScript function-argument limit without capping resolution', () => {
    const values = normalizeOverlay('DYNAMIC_PROFILE', {
      resolution: 200000,
      smoothing: 0,
    });
    const p = buildProfile(
      [{ ...bar(0, 1000, 500), low: 0, high: 2000 }],
      0,
      0,
      [],
      1,
      60,
      values,
      0.01,
    );
    expect(p.volumes).toHaveLength(200000);
    expect(p.valid).toBe(true);
    expect(p.total).toBeCloseTo(500, 6);
    expect(p.maximum).toBeCloseTo(0.0025, 8);
  });
  it('calculates volume-conserving POC/value area with the Pine tie-expansion rule', () => {
    const bars = Array.from({ length: 10 }, (_, i) => bar(i, 10, 0));
    bars[0] = { ...bar(0, 10, 0), high: 20, low: 0 };
    bars[8] = { ...bar(8, 5), high: 5, low: 5 };
    bars[9] = { ...bar(9, 15, 50), high: 15, low: 15 };
    const p = buildProfile(bars, 0, 9, [], 1, 60, v, 0.01);
    expect(p).toMatchObject({
      total: 150,
      maximum: 100,
      poc: 5.5,
      pocRow: 5,
      val: 5,
      vah: 16,
    });
    expect(p.upTotal).toBe(75);
    const missing = buildProfile(
      bars.map((b) => ({ ...b, volume: 0 })),
      0,
      9,
      [],
      1,
      60,
      v,
      0.01,
    );
    expect(missing.valid).toBe(false);
    expect(findCandidates(missing, v)).toEqual([]);
  });
  it('uses real lower candle tick volume and reports coverage', () => {
    const bars = Array.from({ length: 10 }, (_, i) => ({
      ...bar(i, 10),
      high: 20,
      low: 0,
    }));
    const lower = [
      { ...bar(9, 5, 300), time: 540, high: 5, low: 5 },
      { ...bar(9, 15, 50), time: 570, high: 15, low: 15 },
    ];
    const p = buildProfile(
      bars,
      0,
      9,
      lower,
      30,
      60,
      { ...v, useLowerTimeframe: true },
      0.01,
    );
    expect(p.lowerBars).toBe(1);
    expect(p.total).toBeCloseTo(1250);
    expect(p.pocRow).toBe(5);
  });
  it('selects stable leftmost plateau peaks and preserves one-row zones at radius zero', () => {
    expect(nodeAt([1, 5, 5, 2], 1, 1, true)).toBe(true);
    expect(nodeAt([1, 5, 5, 2], 2, 1, true)).toBe(false);
    expect(nodeAt([1, 2, 3], 0, 1, false)).toBe(false);
    const bars = Array.from({ length: 12 }, (_, i) => bar(i, 10));
    const p = buildProfile(bars, 0, 11, [], 1, 60, v, 0.01);
    const c = findCandidates(p, {
      ...v,
      enablePoc: false,
      enableValueArea: false,
      showRanked: true,
      highestRows: 1,
      rankedMode: 'Zones',
      zoneRadius: 0,
    });
    expect(c.some((row) => row.top > row.bottom)).toBe(true);
  });
  it('matches incremental closed-bar updates, ignores forming bars, and reconstructs replay rewind', () => {
    const bars = Array.from({ length: 80 }, (_, i) => ({
      ...bar(i, 100 + Math.sin(i * 0.3) * 5, 50 + i),
      high: 108 + Math.sin(i),
      low: 92 + Math.cos(i),
    }));
    const incremental = new DynamicProfileRuntime(v, 0.01);
    for (let i = 10; i <= bars.length; i++) {
      incremental.update(bars.slice(0, i), [], 1, 60, i * 60);
    }
    const fresh = new DynamicProfileRuntime(v, 0.01);
    fresh.update(bars, [], 1, 60, bars.length * 60);
    expect(incremental.profile).toEqual(fresh.profile);
    expect(incremental.levels).toEqual(fresh.levels);
    expect(incremental.signals).toEqual(fresh.signals);
    const snapshot = structuredClone(incremental.profile);
    incremental.update(
      [...bars, { ...bar(80, 999), high: 9999 }],
      [],
      1,
      60,
      80 * 60 + 10,
    );
    expect(incremental.profile).toEqual(snapshot);
    incremental.update(bars, [], 1, 60, 40 * 60);
    const rewind = new DynamicProfileRuntime(v, 0.01);
    rewind.update(bars.slice(0, 40), [], 1, 60, 40 * 60);
    expect(incremental.levels).toEqual(rewind.levels);
    expect(incremental.profile).toEqual(rewind.profile);
  });
  it('stops broken levels, preserves selected history, and allows a later retest when enabled', () => {
    for (const stop of [false, true]) {
      const values = {
        ...v,
        refreshBars: 100,
        showPeaks: false,
        showRanked: false,
        enableValueArea: false,
        enablePoc: false,
        keepHistory: true,
        stopOnBreak: stop,
        signalCooldown: 0,
      };
      const runtime = new DynamicProfileRuntime(values, 0.01);
      const bars = Array.from({ length: 10 }, (_, i) => bar(i));
      runtime.update(bars, [], 1, 60, 600);
      runtime.levels.push({
        row: 0,
        kind: 1,
        price: 20,
        top: 20,
        bottom: 20,
        share: 10,
        strength: 50,
        upShare: 50,
        born: 0,
        lastSeen: 0,
        side: 1,
        lastSignal: -100000,
        breakBar: -1,
        breakSide: 0,
        touchSide: 0,
        touches: 0,
        active: true,
        touching: false,
        pendingTouch: false,
        pendingRetest: false,
        visible: true,
      } as KeyLevel);
      bars.push({ ...bar(10, 19), high: 31, low: 18 });
      runtime.update(bars, [], 1, 60, 660);
      expect(runtime.signals.at(-1)).toMatchObject({ priority: 3, bullish: false });
      expect(runtime.levels[0]!.active).toBe(!stop);
      if (!stop) {
        bars.push({ ...bar(11, 19.5), high: 21, low: 18 });
        runtime.update(bars, [], 1, 60, 720);
        expect(runtime.signals.at(-1)).toMatchObject({ priority: 2, bullish: false });
      }
    }
  });
  it('extends levels and the profile from current replay bar or the latest closed profile snapshot', () => {
    const bars = Array.from({ length: 20 }, (_, i) => bar(i));
    const runtime = new DynamicProfileRuntime({ ...v, enablePoc: true }, 0.01);
    runtime.update(bars, [], 1, 60, 19 * 60);
    const live = profileScene(
      runtime,
      bars,
      {
        ...v,
        enablePoc: true,
        extendFromCurrent: true,
        extendBars: 15,
        showAccents: false,
        showLevelLabels: false,
      },
      false,
    );
    const fixed = profileScene(
      runtime,
      bars,
      {
        ...v,
        enablePoc: true,
        extendFromCurrent: false,
        levelExtension: 5,
        showAccents: false,
        showLevelLabels: false,
      },
      false,
    );
    expect(live.lines.some((l) => l.x2 === 34)).toBe(true);
    expect(fixed.lines.some((l) => l.x2 === runtime.profile!.updated + 5)).toBe(true);
  });
  it('keeps signal markers transparent and adds padded, rounded level tags', () => {
    const bars = Array.from({ length: 20 }, (_, i) => bar(i));
    const runtime = new DynamicProfileRuntime({ ...v, enablePoc: true }, 0.01);
    runtime.update(bars, [], 1, 60, 1200);
    runtime.signals = [
      { index: 5, price: 30, bullish: true, priority: 1, text: 'Reject' },
      { index: 8, price: 30, bullish: false, priority: 3, text: 'Break' },
    ];
    for (const signalDisplay of ['Markers', 'Markers + Text']) {
      const scene = profileScene(
        runtime,
        bars,
        {
          ...v,
          enablePoc: true,
          showSignals: true,
          signalDisplay,
          showLevelLabels: true,
          labelMetric: 'Volume Share',
        },
        false,
      );
      const markers = scene.texts.filter((t) => t.x === 5 || t.x === 8);
      expect(markers).toHaveLength(2);
      expect(markers.every((t) => !t.background && t.behindBoxes)).toBe(true);
      const tags = scene.texts.filter((t) => t.text.includes('VOL'));
      expect(tags.length).toBeGreaterThan(0);
      expect(
        tags.every((t) => t.paddingX === 6 && t.paddingY === 3 && t.radius === 3),
      ).toBe(true);
    }
  });
  it.each(['Stick right', 'Stick left'])(
    'anchors the %s histogram and tags to pane pixels without moving historical levels',
    (profilePlacement) => {
      const bars = Array.from({ length: 20 }, (_, i) => bar(i));
      const runtime = new DynamicProfileRuntime({ ...v, enablePoc: true }, 0.01);
      runtime.update(bars, [], 1, 60, 1200);
      for (const profileColorMode of ['Directional', 'Up / Down']) {
        const values = normalizeOverlay('DYNAMIC_PROFILE', {
          ...v,
          enablePoc: true,
          profilePlacement,
          profileColorMode,
          pinnedProfileWidth: 160,
          profileEdgePadding: 8,
          showBackground: false,
          showLevelLabels: true,
          showSignals: false,
        });
        const scene = profileScene(runtime, bars, values, false);
        const space = profilePlacement === 'Stick right' ? 'pane-right' : 'pane-left';
        const rows = scene.boxes.filter((b) => b.xSpace === space);
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows) {
          expect(row.left).toBeGreaterThanOrEqual(
            profilePlacement === 'Stick right' ? -168 : 8,
          );
          expect(row.right).toBeLessThanOrEqual(
            profilePlacement === 'Stick right' ? -8 : 168,
          );
        }
        expect(scene.texts.every((t) => t.xSpace === space)).toBe(true);
        expect(
          scene.lines.some((l) => l.xSpace === 'logical' && l.x2Space === space),
        ).toBe(true);
        expect(
          scene.lines.some((l) => l.xSpace === 'logical' && !l.x2Space && l.x2 === 34),
        ).toBe(true);
      }
    },
  );
});
