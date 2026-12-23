import type { BridgeObject } from './api.ts';

/**
 * Trade plans drawn as chart objects (entry / stop / target lines sharing a name
 * pattern, for example `PLAN_E_14`, `PLAN_S_14`, `PLAN_T1_14` or `PO3_R_slH_7`,
 * `PO3_R_tpH_7`). They are shown with ZoneTrading's own Position (SL/TP) tool.
 */
export type TradePlan = {
  id: string;
  side: 'long' | 'short';
  entry: number;
  stop: number;
  target: number;
  /** Other targets (closer than `target`), drawn as lines by the Position tool. */
  targets: number[];
  start: number;
  end: number;
  /** Object names this plan replaces. */
  names: string[];
};

type Role = 'entry' | 'stop' | 'target';

const TREND = 2;
const HLINE = 1;
const ROLES: readonly [Role, RegExp][] = [
  ['entry', /^(e|en|ent|entry|ep|open)$/],
  ['stop', /^(s|sl|stop|stoploss)(h|l|v|ln|line)?$/],
  ['target', /^(t|tp|tgt|target|take)\d*(h|l|v|ln|line)?$/],
];

function roleOf(name: string): { role: Role; key: string } | null {
  const tokens = name.split(/[_\s\-.:]+/).filter(Boolean);
  let found: { role: Role; index: number } | null = null;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!.toLowerCase();
    const match = ROLES.find(([, pattern]) => pattern.test(token));
    if (match) {
      if (found) {
        return null; // ambiguous (for example `S_…_SL` signal markers)
      }
      found = { role: match[0], index };
    }
  }
  if (!found) {
    return null;
  }
  const key = tokens.map((token, index) => (index === found!.index ? '#' : token));

  return { role: found.role, key: key.join('_') };
}

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 1e-9 + 1e-12;
}

type Line = { object: BridgeObject; p0: [number, number]; p1: [number, number] };

function lineOf(object: BridgeObject): Line | null {
  if (object.t !== TREND && object.t !== HLINE) {
    return null;
  }
  const [a, b] = object.p ?? [];
  if (!a || a[1] === null) {
    return null;
  }
  if (object.t === HLINE) {
    return { object, p0: [0, a[1]], p1: [0, a[1]] };
  }
  if (!b || b[1] === null) {
    return null;
  }

  return { object, p0: [a[0], a[1]], p1: [b[0], b[1]] };
}

export function findTradePlans(objects: readonly BridgeObject[]): TradePlan[] {
  const groups = new Map<string, { role: Role; line: Line }[]>();
  for (const object of objects) {
    const line = lineOf(object);
    const role = line ? roleOf(object.n) : null;
    if (line && role) {
      const group = groups.get(role.key) ?? [];
      group.push({ role: role.role, line });
      groups.set(role.key, group);
    }
  }
  const plans: TradePlan[] = [];
  for (const [key, members] of groups) {
    const level = (role: Role) =>
      members
        .filter((item) => item.role === role && close(item.line.p0[1], item.line.p1[1]))
        .map((item) => item.line.p0[1]);
    let entry = level('entry')[0];
    const stop = level('stop')[0];
    const targets = level('target');
    if (stop === undefined || !targets.length) {
      continue;
    }
    if (entry === undefined) {
      // A leg from the entry to the stop or target line gives the entry price.
      for (const item of members) {
        const { p0, p1 } = item.line;
        if (item.role === 'entry' || close(p0[1], p1[1])) {
          continue;
        }
        const anchor = item.role === 'stop' ? stop : targets[0]!;
        const other = close(p0[1], anchor) ? p1[1] : close(p1[1], anchor) ? p0[1] : null;
        if (other !== null) {
          entry = other;
          break;
        }
      }
    }
    if (entry === undefined) {
      continue;
    }
    const long = targets[0]! > entry;
    if (long ? stop >= entry : stop <= entry) {
      continue;
    }
    const valid = targets.filter((target) => (long ? target > entry : target < entry));
    if (!valid.length) {
      continue;
    }
    const far = long ? Math.max(...valid) : Math.min(...valid);
    const times = members
      .flatMap((item) => [item.line.p0[0], item.line.p1[0]])
      .filter((time) => time > 0);
    if (!times.length) {
      continue;
    }
    plans.push({
      id: `plan:${key}`,
      side: long ? 'long' : 'short',
      entry,
      stop,
      target: far,
      targets: valid.filter((target) => target !== far),
      start: Math.min(...times),
      end: Math.max(...times),
      names: members.map((item) => item.line.object.n),
    });
  }

  return plans;
}
