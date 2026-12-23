// ZoneTrading Pine runtime: static numeric typing (independent implementation).
//
// The runtime stores every number as a JS double, so the int/float distinction that
// changes division results is decided statically. v4 truncates int / int; v5 only
// when both operands are `const int`; v6 always returns a float.
import type {
  BinaryExpression,
  Block,
  Expression,
  Script,
  Statement,
} from '../syntax/ast.ts';

type Numeric = 'int' | 'float' | 'other';
const RANK = { const: 0, input: 1, simple: 2, series: 3 } as const;
type Qualifier = keyof typeof RANK;

interface Info {
  type: Numeric;
  qualifier: Qualifier;
}

const SERIES_INT = new Set([
  'bar_index',
  'last_bar_index',
  'time',
  'time_close',
  'timenow',
  'year',
  'month',
  'weekofyear',
  'dayofmonth',
  'dayofweek',
  'hour',
  'minute',
  'second',
]);
const INT_FUNCTIONS = new Set([
  'int',
  'math.round',
  'math.floor',
  'math.ceil',
  'array.size',
  'str.length',
  'str.pos',
  'ta.barssince',
  'ta.highestbars',
  'ta.lowestbars',
  'matrix.rows',
  'matrix.columns',
  'map.size',
  'timestamp',
  'round',
  'floor',
  'ceil',
  'barssince',
  'highestbars',
  'lowestbars',
]);
const SAME_TYPE_FUNCTIONS = new Set([
  'math.abs',
  'math.max',
  'math.min',
  'nz',
  'abs',
  'max',
  'min',
]);

const max = (a: Qualifier, b: Qualifier): Qualifier => (RANK[a] >= RANK[b] ? a : b);

function calleeName(expression: Expression): string | null {
  if (expression.kind === 'identifier') {
    return expression.name;
  }
  if (expression.kind === 'member') {
    const object = calleeName(expression.object);

    return object ? `${object}.${expression.property}` : null;
  }

  return null;
}

export function annotateIntegerDivision(script: Script): WeakSet<BinaryExpression> {
  const result = new WeakSet<BinaryExpression>();
  const variables = new Map<string, Info>();
  const version = script.version;

  const infer = (expression: Expression): Info => {
    switch (expression.kind) {
      case 'number':
        return { type: expression.integer ? 'int' : 'float', qualifier: 'const' };
      case 'identifier': {
        const known = variables.get(expression.name);
        if (known) {
          return known;
        }
        if (SERIES_INT.has(expression.name)) {
          return { type: 'int', qualifier: 'series' };
        }

        return { type: 'float', qualifier: 'series' };
      }
      case 'unary':
        return expression.operator === 'not'
          ? { type: 'other', qualifier: infer(expression.operand).qualifier }
          : infer(expression.operand);
      case 'binary': {
        const left = infer(expression.left);
        const right = infer(expression.right);
        const qualifier = max(left.qualifier, right.qualifier);
        if (['+', '-', '*', '%'].includes(expression.operator)) {
          return {
            type: left.type === 'int' && right.type === 'int' ? 'int' : 'float',
            qualifier,
          };
        }
        if (expression.operator === '/') {
          const bothInt = left.type === 'int' && right.type === 'int';
          const truncates =
            version === 4
              ? bothInt
              : version === 5 &&
                bothInt &&
                left.qualifier === 'const' &&
                right.qualifier === 'const';
          if (truncates) {
            result.add(expression);
          }

          return { type: truncates ? 'int' : 'float', qualifier };
        }

        return { type: 'other', qualifier };
      }
      case 'ternary': {
        const whenTrue = infer(expression.whenTrue);
        const whenFalse = infer(expression.whenFalse);
        infer(expression.condition);

        return {
          type: whenTrue.type === 'int' && whenFalse.type === 'int' ? 'int' : 'float',
          qualifier: 'series',
        };
      }
      case 'call': {
        const args = expression.args.map((arg) => infer(arg.value));
        const name = calleeName(expression.callee) ?? '';
        const qualifier = args.reduce<Qualifier>(
          (acc, arg) => max(acc, arg.qualifier),
          'const',
        );
        if (name === 'input.int' || (name === 'input' && args[0]?.type === 'int')) {
          return { type: 'int', qualifier: 'input' };
        }
        if (name.startsWith('input')) {
          return { type: 'float', qualifier: 'input' };
        }
        if (INT_FUNCTIONS.has(name)) {
          return {
            type: 'int',
            qualifier:
              name.includes('.') && !name.startsWith('math') && name !== 'int'
                ? 'series'
                : qualifier,
          };
        }
        if (SAME_TYPE_FUNCTIONS.has(name)) {
          return {
            type:
              args.length && args.every((arg) => arg.type === 'int') ? 'int' : 'float',
            qualifier,
          };
        }

        return { type: 'float', qualifier: 'series' };
      }
      case 'if':
        infer(expression.condition);
        block(expression.then);
        if (expression.otherwise?.kind === 'if') {
          infer(expression.otherwise);
        } else if (expression.otherwise) {
          block(expression.otherwise);
        }

        return { type: 'float', qualifier: 'series' };
      case 'switch':
        if (expression.subject) {
          infer(expression.subject);
        }
        for (const item of expression.cases) {
          if (item.match) {
            infer(item.match);
          }
          block(item.body);
        }

        return { type: 'float', qualifier: 'series' };
      case 'for':
        infer(expression.from);
        infer(expression.to);
        if (expression.step) {
          infer(expression.step);
        }
        variables.set(expression.counter, { type: 'int', qualifier: 'series' });
        block(expression.body);

        return { type: 'float', qualifier: 'series' };
      case 'for-in':
        infer(expression.collection);
        block(expression.body);

        return { type: 'float', qualifier: 'series' };
      case 'while':
        infer(expression.condition);
        block(expression.body);

        return { type: 'float', qualifier: 'series' };
      case 'history':
        infer(expression.offset);

        return { ...infer(expression.target), qualifier: 'series' };
      case 'member':
        return { type: 'float', qualifier: 'series' };
      case 'tuple':
        expression.items.forEach(infer);

        return { type: 'other', qualifier: 'series' };
      default:
        return { type: 'other', qualifier: 'const' };
    }
  };

  const statement = (item: Statement) => {
    switch (item.kind) {
      case 'declaration': {
        const info = infer(item.value);
        const declared = item.type?.name;
        variables.set(item.name, {
          type: declared === 'int' ? 'int' : declared === 'float' ? 'float' : info.type,
          qualifier: item.mode ? 'series' : (item.qualifier ?? info.qualifier),
        });
        break;
      }
      case 'tuple-declaration':
        infer(item.value);
        for (const name of item.names) {
          variables.set(name.name, { type: 'float', qualifier: 'series' });
        }
        break;
      case 'assignment': {
        infer(item.value);
        if (item.target.kind === 'identifier') {
          const known = variables.get(item.target.name);
          if (known) {
            variables.set(item.target.name, { ...known, qualifier: 'series' });
          }
        }
        break;
      }
      case 'function':
        for (const param of item.params) {
          variables.set(param.name, {
            type: param.type?.name === 'int' ? 'int' : 'float',
            qualifier: 'series',
          });
        }
        block(item.body);
        break;
      case 'type':
        item.fields.forEach((field) => field.defaultValue && infer(field.defaultValue));
        break;
      case 'expression':
        infer(item.expression);
        break;
      default:
        break;
    }
  };
  const block = (value: Block) => value.body.forEach(statement);
  script.body.forEach(statement);

  return result;
}
