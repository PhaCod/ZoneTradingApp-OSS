/**
 * Deterministic clean-up of model-written Pine before the Worker sees it. Every pass is
 * a pure text transform that rewrites a form TradingView itself rejects (or a transport
 * artefact) into its valid v5/v6 equivalent, so the stored script is portable and the
 * model is not spent on mechanical mistakes. Nothing here parses or runs Pine; the
 * bounded Worker still decides whether the result compiles, and the caller keeps the
 * unmodified source whenever this text fails where the original compiles.
 */
import { upgradePineSource } from '../../pine/runtime/legacy-upgrade.ts';
import {
  normalizePineTransport,
  repairCStyleSyntax,
} from '../../pine/runtime/source-repair.ts';

export type PinePreRepairFix =
  | 'transport'
  | 'c-syntax'
  | 'version-header'
  | 'legacy-version'
  | 'v4-names'
  | 'input-types'
  | 'transp'
  | 'block-indent'
  | 'continuation-indent';

export interface PinePreRepair {
  source: string;
  /** Applied passes, in order. Empty when the source was already clean. */
  fixes: PinePreRepairFix[];
}

const VERSION = /^[ \t]*\/\/\s*@version\s*=\s*(\d+)[ \t]*$/m;
const LEGACY_DECLARATION = /\bstudy\s*\(/;
const WHEN_ARGUMENT = /\bwhen\s*=(?!=)/;
/** Tokens that make the following line a continuation of the current statement. */
const TRAILING_CONTINUATION = /(?:\band|\bor|\bnot|[+\-*/%?:,]|==|!=|<=|>=|[<>])$/;
const LEADING_CONTINUATION = /^(?:and\b|or\b|[+*/%?:,.]|-(?!\d)|==|!=|<=|>=|[<>](?!=))/;

/** Code of one line with string contents and the trailing // comment removed. */
function codeOf(line: string): string {
  let output = '';
  let quote: string | null = null;
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (quote) {
      if (char === '\\') {
        index++;
      } else if (char === quote) {
        quote = null;
        output += char;
      }
      continue;
    }
    if (char === '/' && line[index + 1] === '/') {
      break;
    }
    if (char === '"' || char === "'") {
      quote = char;
    }
    output += char;
  }

  return output.trimEnd();
}

interface LineShape {
  /** Blank or comment-only. */
  empty: boolean;
  indent: number;
  tabs: boolean;
  /** Part of the statement that started on an earlier line. */
  continuation: boolean;
  /** Bracket depth at the start of the line. */
  depth: number;
  /** Index of the line that started this statement. */
  start: number;
}

/** Classify each line as a statement start or a wrapped continuation line. */
export function pineLineShapes(source: string): LineShape[] {
  const shapes: LineShape[] = [];
  let depth = 0;
  let previousCode = '';
  let start = 0;
  source.split('\n').forEach((line, index) => {
    const code = codeOf(line);
    const body = code.trim();
    const indent = /^[ \t]*/.exec(line)![0];
    if (!body) {
      shapes.push({
        empty: true,
        indent: indent.length,
        tabs: indent.includes('\t'),
        continuation: false,
        depth,
        start,
      });

      return;
    }
    const continuation =
      depth > 0 ||
      (TRAILING_CONTINUATION.test(previousCode) && !/=>$/.test(previousCode)) ||
      LEADING_CONTINUATION.test(body);
    if (!continuation) {
      start = index;
    }
    shapes.push({
      empty: false,
      indent: indent.length,
      tabs: indent.includes('\t'),
      continuation,
      depth,
      start,
    });
    for (const char of body) {
      if ('([{'.includes(char)) {
        depth++;
      } else if (')]}'.includes(char)) {
        depth = Math.max(0, depth - 1);
      }
    }
    previousCode = body;
  });

  return shapes;
}

const setIndent = (line: string, width: number) => ' '.repeat(width) + line.trimStart();

/**
 * Pine blocks use multiples of four spaces; a wrapped line outside brackets must use
 * any other width or it is read as a new block. Two-space blocks are doubled only when
 * every statement line agrees with that reading.
 */
function repairIndentation(source: string): {
  source: string;
  fixes: PinePreRepairFix[];
} {
  const lines = source.split('\n');
  const shapes = pineLineShapes(source);
  const fixes: PinePreRepairFix[] = [];
  const statements = shapes.filter((shape) => !shape.empty && !shape.continuation);
  const anyTabs = shapes.some((shape) => !shape.empty && shape.tabs);
  let output = lines;
  if (
    !anyTabs &&
    statements.some((shape) => shape.indent % 4 === 2) &&
    statements.every((shape) => shape.indent % 2 === 0)
  ) {
    output = lines.map((line, index) => {
      const shape = shapes[index]!;
      if (shape.empty) {
        return line;
      }
      if (!shape.continuation) {
        return setIndent(line, shape.indent * 2);
      }
      const owner = shapes[shape.start]!;

      return setIndent(line, owner.indent * 2 + Math.max(0, shape.indent - owner.indent));
    });
    fixes.push('block-indent');
  }
  const indents = output.map((line) => /^ */.exec(line)![0].length);
  let continuationFixed = false;
  output = output.map((line, index) => {
    const shape = shapes[index]!;
    if (shape.empty || !shape.continuation || shape.depth > 0 || shape.tabs) {
      return line;
    }
    const owner = indents[shape.start]!;
    const width = indents[index]!;
    if (width > owner && width % 4 !== 0) {
      return line;
    }
    continuationFixed = true;

    return setIndent(line, width > owner ? width + 2 : owner + 2);
  });
  if (continuationFixed) {
    fixes.push('continuation-indent');
  }

  return { source: output.join('\n'), fixes };
}

function trimBlankEdges(source: string): string {
  return source.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '');
}

/**
 * Header and name repairs: a missing `//@version`, v1-v4 sources (TradingView's own
 * v4-to-v5 conversion), v4 names under a v5/v6 header, typed `input()` variants and the
 * removed `transp=` argument. Sources that use the deprecated `when=` are left to the
 * Worker, because the conversion would rewrite those order calls as well.
 */
function repairVersionAndNames(source: string): {
  source: string;
  fixes: PinePreRepairFix[];
} {
  const fixes: PinePreRepairFix[] = [];
  const header = VERSION.exec(source);
  const declared = header ? Number(header[1]) : null;
  const code = source.replace(/\/\/.*$/gm, '');
  if (WHEN_ARGUMENT.test(code)) {
    if (declared == null) {
      fixes.push('version-header');

      return { source: `//@version=5\n${source}`, fixes };
    }

    return { source, fixes };
  }
  if (declared != null && declared < 5) {
    const upgraded = upgradePineSource(source).source;
    fixes.push('legacy-version');

    return { source: upgraded.replace(VERSION, '//@version=5'), fixes };
  }
  // Models omit the header on v4-flavoured code too: read those names as v4, then
  // declare v5 so the converted script keeps v5 semantics (integer division, na bools).
  const upgraded = upgradePineSource(source, { tolerantV4Names: true });
  const renamed = upgraded.renamed ?? [];
  if (upgraded.changed) {
    if (renamed.some((name) => name.startsWith('input'))) {
      fixes.push('input-types');
    }
    if (renamed.some((name) => !name.startsWith('input'))) {
      fixes.push('v4-names');
    }
    if (/\btransp\s*=/.test(code)) {
      fixes.push('transp');
    }
  }
  if (declared == null) {
    const version =
      renamed.length || LEGACY_DECLARATION.test(code) || upgraded.legacyVersion ? 5 : 6;
    fixes.push('version-header');

    return { source: `//@version=${version}\n${upgraded.source}`, fixes };
  }

  return { source: upgraded.source, fixes };
}

/** All passes in order. Idempotent: a repaired source comes back unchanged. */
export function preRepairPineSource(original: string): PinePreRepair {
  const fixes: PinePreRepairFix[] = [];
  const transport = normalizePineTransport(original);
  let source = trimBlankEdges(transport.source);
  if (transport.fixes.length) {
    fixes.push('transport');
  }
  const cStyle = repairCStyleSyntax(source);
  if (cStyle) {
    source = cStyle.source;
    fixes.push('c-syntax');
  }
  const versioned = repairVersionAndNames(source);
  source = versioned.source;
  fixes.push(...versioned.fixes);
  const indented = repairIndentation(source);
  source = indented.source;
  fixes.push(...indented.fixes);

  return { source, fixes };
}
