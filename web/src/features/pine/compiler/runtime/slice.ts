// ZoneTrading Pine runtime: statement slicing for request.security contexts.
//
// A requested context runs the script on other bars only to obtain the values of its
// request.security expressions. Top-level statements that cannot affect those values
// (plots, drawings, unrelated calculations) are skipped there. The slice is
// conservative: a statement is kept when it declares, assigns or mutates (through a
// method or an array/map/matrix/drawing function) any name the requests depend on,
// following user functions transitively.
import type { Script, Statement } from '../syntax/ast.ts';

const SECURITY = new Set(['request.security', 'request.security_lower_tf', 'security']);
const DECLARATIONS = new Set(['indicator', 'study', 'strategy', 'library']);
/** Namespaces whose functions mutate their first argument. */
const MUTATING = new Set([
  'array',
  'map',
  'matrix',
  'label',
  'line',
  'box',
  'table',
  'polyline',
  'linefill',
]);

interface Facts {
  uses: Set<string>;
  writes: Set<string>;
  calls: Set<string>;
  security: boolean;
}

type AnyNode = { kind?: string; [key: string]: unknown };

function dotted(node: AnyNode | undefined): string | null {
  if (!node) {
    return null;
  }
  if (node.kind === 'identifier') {
    return node.name as string;
  }
  if (node.kind === 'member') {
    const object = dotted(node.object as AnyNode);

    return object === null ? null : `${object}.${node.property as string}`;
  }

  return null;
}

function root(node: AnyNode | undefined): string | null {
  let current = node;
  while (current?.kind === 'member' || current?.kind === 'history') {
    current = (current.kind === 'member' ? current.object : current.target) as AnyNode;
  }

  return current?.kind === 'identifier' ? (current.name as string) : null;
}

function collect(node: unknown, facts: Facts) {
  if (Array.isArray(node)) {
    for (const item of node) {
      collect(item, facts);
    }

    return;
  }
  if (!node || typeof node !== 'object') {
    return;
  }
  const value = node as AnyNode;
  switch (value.kind) {
    case 'identifier':
      facts.uses.add(value.name as string);
      break;
    case 'declaration':
      facts.writes.add(value.name as string);
      break;
    case 'tuple-declaration':
      for (const item of value.names as { name: string }[]) {
        facts.writes.add(item.name);
      }
      break;
    case 'assignment': {
      const target = root(value.target as AnyNode);
      if (target) {
        facts.writes.add(target);
      }
      break;
    }
    case 'call': {
      const callee = value.callee as AnyNode;
      const name = dotted(callee);
      if (name) {
        facts.calls.add(name);
        if (SECURITY.has(name)) {
          facts.security = true;
        }
        const namespace = name.split('.')[0]!;
        const first = (value.args as { name?: string; value: AnyNode }[])[0];
        if (MUTATING.has(namespace) && name.includes('.') && first && !first.name) {
          const receiver = root(first.value);
          if (receiver) {
            facts.writes.add(receiver);
          }
        }
      }
      if (callee.kind === 'member') {
        // `x.push(...)`, `obj.method()`: the receiver may be mutated.
        const receiver = root(callee.object as AnyNode);
        if (receiver) {
          facts.writes.add(receiver);
          facts.calls.add((callee.property as string) ?? '');
        }
      }
      break;
    }
    default:
      break;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key !== 'span' && key !== 'nameSpan' && key !== 'propertySpan' && child) {
      if (typeof child === 'object') {
        collect(child, facts);
      }
    }
  }
}

function factsOf(node: unknown): Facts {
  const facts: Facts = {
    uses: new Set(),
    writes: new Set(),
    calls: new Set(),
    security: false,
  };
  collect(node, facts);

  return facts;
}

/**
 * The top-level statements a request.security context must execute, or null when
 * the script has no request (nothing to slice).
 */
export function securitySlice(script: Script): Set<Statement> | null {
  const functions = new Map<string, Facts>();
  for (const statement of script.body) {
    if (statement.kind === 'function') {
      const facts = factsOf(statement.body);
      const existing = functions.get(statement.name);
      if (existing) {
        facts.uses.forEach((name) => existing.uses.add(name));
        facts.calls.forEach((name) => existing.calls.add(name));
        facts.writes.forEach((name) => existing.writes.add(name));
        existing.security ||= facts.security;
      } else {
        functions.set(statement.name, facts);
      }
    }
  }
  // Function facts include the functions they call.
  const expanded = new Map<string, Facts>();
  const expand = (name: string, seen: Set<string>): Facts | undefined => {
    const done = expanded.get(name);
    if (done) {
      return done;
    }
    const own = functions.get(name);
    if (!own || seen.has(name)) {
      return own;
    }
    seen.add(name);
    const result: Facts = {
      uses: new Set(own.uses),
      writes: new Set(own.writes),
      calls: new Set(own.calls),
      security: own.security,
    };
    for (const callee of own.calls) {
      const other = expand(callee, seen);
      if (other) {
        other.uses.forEach((item) => result.uses.add(item));
        other.writes.forEach((item) => result.writes.add(item));
        result.security ||= other.security;
      }
    }
    expanded.set(name, result);

    return result;
  };
  const statements = script.body.map((statement) => {
    const facts = factsOf(statement);
    for (const callee of [...facts.calls]) {
      const other = expand(callee, new Set());
      if (other) {
        other.uses.forEach((item) => facts.uses.add(item));
        other.writes.forEach((item) => facts.writes.add(item));
        facts.security ||= other.security;
      }
    }

    return { statement, facts };
  });
  if (!statements.some((item) => item.facts.security)) {
    return null;
  }
  // Only global variables link statements: names declared inside blocks and functions
  // are local to them.
  const globals = new Set<string>();
  for (const statement of script.body) {
    if (statement.kind === 'declaration') {
      globals.add(statement.name);
    } else if (statement.kind === 'tuple-declaration') {
      statement.names.forEach((item) => globals.add(item.name));
    }
  }
  for (const { facts } of statements) {
    for (const set of [facts.uses, facts.writes]) {
      for (const name of [...set]) {
        if (!globals.has(name)) {
          set.delete(name);
        }
      }
    }
  }
  const kept = new Set<Statement>();
  const needed = new Set<string>();
  const keep = (statement: Statement, facts: Facts) => {
    kept.add(statement);
    facts.uses.forEach((name) => needed.add(name));
  };
  for (const { statement, facts } of statements) {
    const declaration =
      statement.kind === 'expression' &&
      statement.expression.kind === 'call' &&
      DECLARATIONS.has(dotted(statement.expression.callee as unknown as AnyNode) ?? '');
    if (
      facts.security ||
      declaration ||
      ['function', 'type', 'enum', 'import'].includes(statement.kind)
    ) {
      keep(statement, statement.kind === 'function' ? emptyFacts() : facts);
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const { statement, facts } of statements) {
      if (kept.has(statement)) {
        continue;
      }
      for (const name of facts.writes) {
        if (needed.has(name)) {
          keep(statement, facts);
          changed = true;
          break;
        }
      }
    }
  }

  return kept;
}

function emptyFacts(): Facts {
  return { uses: new Set(), writes: new Set(), calls: new Set(), security: false };
}
