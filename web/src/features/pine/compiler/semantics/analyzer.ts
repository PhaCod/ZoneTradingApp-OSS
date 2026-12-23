// ZoneTrading Pine compiler: scope and version checks (independent implementation).
import type { DiagnosticBag, SourceSpan } from '../diagnostics.ts';
import type {
  Block,
  Expression,
  PineVersion,
  Script,
  Statement,
  TypeRef,
} from '../syntax/ast.ts';
import { isNativeRoot } from '../native.ts';

/** The one published library whose functions the engine provides (as ta.*). */
export const isAvailableLibrary = (path: string) => /^TradingView\/ta\/\d+$/.test(path);
import { builtinTable, declarationFunctions, V5_MOVED } from './builtins.ts';

type SymbolKind = 'variable' | 'function' | 'type' | 'enum' | 'import' | 'parameter';

interface Scope {
  symbols: Map<string, SymbolKind>;
  parent?: Scope;
  /** Function scopes may not reassign variables declared outside them. */
  isFunction: boolean;
  isLoop: boolean;
}

const MUTATING_BUILTINS = new Set([
  'open',
  'high',
  'low',
  'close',
  'volume',
  'time',
  'bar_index',
]);

export function analyze(script: Script, diagnostics: DiagnosticBag): void {
  new Analyzer(script.version, diagnostics).run(script);
}

class Analyzer {
  private readonly version: PineVersion;
  private readonly diagnostics: DiagnosticBag;
  private readonly builtins: ReturnType<typeof builtinTable>;
  private scope: Scope;

  constructor(version: PineVersion, diagnostics: DiagnosticBag) {
    this.version = version;
    this.diagnostics = diagnostics;
    this.builtins = builtinTable(version);
    this.scope = { symbols: new Map(), isFunction: false, isLoop: false };
  }

  run(script: Script) {
    this.checkDeclarationCall(script);
    this.statements(script.body);
  }

  private checkDeclarationCall(script: Script) {
    const allowed = declarationFunctions(this.version);
    const calls = script.body.flatMap((statement) =>
      statement.kind === 'expression' &&
      statement.expression.kind === 'call' &&
      statement.expression.callee.kind === 'identifier'
        ? [statement.expression.callee]
        : [],
    );
    const declarations = calls.filter((callee) =>
      callee.kind === 'identifier' ? allowed.includes(callee.name) : false,
    );
    if (!declarations.length) {
      this.diagnostics.error(
        'missing-declaration',
        `Script must declare ${allowed.map((name) => `${name}()`).join(', ')}`,
        script.span,
      );
    } else if (declarations.length > 1) {
      this.diagnostics.error(
        'duplicate-declaration',
        'Only one declaration statement is allowed per script',
        declarations[1]!.span,
      );
    }
  }

  // ---------- scope helpers ----------

  private push(isFunction = false, isLoop = false) {
    this.scope = {
      symbols: new Map(),
      parent: this.scope,
      isFunction,
      isLoop: isLoop || (!isFunction && this.scope.isLoop),
    };
  }

  private pop() {
    this.scope = this.scope.parent ?? this.scope;
  }

  private lookup(name: string): { kind: SymbolKind; scope: Scope } | null {
    for (let scope: Scope | undefined = this.scope; scope; scope = scope.parent) {
      const kind = scope.symbols.get(name);
      if (kind) {
        return { kind, scope };
      }
    }

    return null;
  }

  private declare(name: string, kind: SymbolKind, span: SourceSpan) {
    if (this.scope.symbols.has(name)) {
      this.diagnostics.error(
        'redeclared',
        `Identifier '${name}' is already defined`,
        span,
      );

      return;
    }
    this.scope.symbols.set(name, kind);
  }

  private requireVersion(minimum: PineVersion, feature: string, span: SourceSpan) {
    if (this.version < minimum) {
      this.diagnostics.error(
        'version-feature',
        `${feature} requires Pine Script v${minimum} or later`,
        span,
      );
    }
  }

  // ---------- statements ----------

  private statements(body: Statement[]) {
    for (const statement of body) {
      this.statement(statement);
    }
  }

  private block(block: Block, isFunction = false, isLoop = false, declare?: () => void) {
    this.push(isFunction, isLoop);
    declare?.();
    this.statements(block.body);
    this.pop();
  }

  private statement(statement: Statement) {
    switch (statement.kind) {
      case 'declaration':
        if (statement.type) {
          this.typeRef(statement.type);
        }
        this.expression(statement.value);
        this.declare(statement.name, 'variable', statement.nameSpan);
        break;
      case 'tuple-declaration':
        this.expression(statement.value);
        for (const item of statement.names) {
          if (item.name !== '_') {
            this.declare(item.name, 'variable', item.span);
          }
        }
        break;
      case 'assignment':
        this.assignmentTarget(statement.target);
        this.expression(statement.value);
        break;
      case 'function':
        if (statement.isMethod) {
          this.requireVersion(5, 'Methods', statement.span);
        }
        if (this.scope.parent) {
          this.diagnostics.error(
            'local-function',
            'Functions can only be declared in the global scope',
            statement.nameSpan,
          );
        }
        if (!statement.isMethod) {
          this.declare(statement.name, 'function', statement.nameSpan);
        }
        this.block(statement.body, true, false, () => {
          for (const param of statement.params) {
            if (param.type) {
              this.typeRef(param.type);
            }
            if (param.defaultValue) {
              this.expression(param.defaultValue);
            }
            this.declare(param.name, 'parameter', param.span);
          }
        });
        break;
      case 'type':
        this.requireVersion(5, 'User-defined types', statement.span);
        this.declare(statement.name, 'type', statement.span);
        for (const field of statement.fields) {
          this.typeRef(field.type);
          if (field.defaultValue) {
            this.expression(field.defaultValue);
          }
        }
        break;
      case 'enum':
        this.requireVersion(6, 'Enums', statement.span);
        this.declare(statement.name, 'enum', statement.span);
        break;
      case 'import':
        this.requireVersion(5, 'Libraries', statement.span);
        this.declare(statement.alias, 'import', statement.span);
        if (!isAvailableLibrary(statement.path)) {
          this.diagnostics.error(
            'unavailable-library',
            `Library '${statement.path}' is not available; only TradingView/ta can be imported`,
            statement.span,
          );
        }
        break;
      case 'expression':
        this.expression(statement.expression);
        break;
      case 'break':
      case 'continue':
        if (!this.scope.isLoop) {
          this.diagnostics.error(
            'loop-control',
            `'${statement.kind}' can only be used inside a loop`,
            statement.span,
          );
        }
        break;
    }
  }

  private assignmentTarget(target: Expression) {
    let root = target;
    while (root.kind === 'member' || root.kind === 'history') {
      root = root.kind === 'member' ? root.object : root.target;
    }
    if (root.kind !== 'identifier') {
      this.expression(target);

      return;
    }
    const found = this.lookup(root.name);
    if (!found) {
      if (target === root && this.builtins.names.has(root.name)) {
        this.diagnostics.error(
          'assign-builtin',
          `Cannot modify built-in variable '${root.name}'`,
          root.span,
        );
      } else if (!this.builtins.names.has(root.name)) {
        this.diagnostics.error(
          'undeclared',
          `Undeclared identifier '${root.name}'`,
          root.span,
        );
      }
    } else if (target === root) {
      if (found.kind !== 'variable' && found.kind !== 'parameter') {
        this.diagnostics.error(
          'assign-kind',
          `Cannot assign to '${root.name}'`,
          root.span,
        );
      } else if (found.kind === 'parameter') {
        this.diagnostics.error(
          'assign-parameter',
          `Cannot modify function parameter '${root.name}'`,
          root.span,
        );
      } else if (this.crossesFunction(found.scope)) {
        this.diagnostics.error(
          'assign-global',
          `Cannot modify global variable '${root.name}' in function`,
          root.span,
        );
      }
    }
    if (target !== root) {
      this.expression(target);
    } else if (MUTATING_BUILTINS.has(root.name) && !found) {
      // Reported above.
    }
  }

  private crossesFunction(owner: Scope): boolean {
    for (
      let scope: Scope | undefined = this.scope;
      scope && scope !== owner;
      scope = scope.parent
    ) {
      if (scope.isFunction) {
        return true;
      }
    }

    return false;
  }

  private typeRef(type: TypeRef) {
    if (type.args.length) {
      this.requireVersion(5, 'Generic type arguments', type.span);
    }
    for (const arg of type.args) {
      this.typeRef(arg);
    }
  }

  // ---------- expressions ----------

  private identifier(name: string, span: SourceSpan, asCallee: boolean) {
    if (this.lookup(name) || this.builtins.names.has(name) || isNativeRoot(name)) {
      return;
    }
    const moved = this.version >= 5 ? V5_MOVED[name] : undefined;
    const hint = moved ? `. Did you mean '${moved}'?` : '';
    if (asCallee) {
      this.diagnostics.error(
        'unknown-function',
        `Could not find function or function reference '${name}'${hint}`,
        span,
      );
    } else {
      this.diagnostics.error(
        'undeclared',
        `Undeclared identifier '${name}'${hint}`,
        span,
      );
    }
  }

  private expression(expression: Expression): void {
    switch (expression.kind) {
      case 'number':
      case 'string':
      case 'bool':
      case 'color':
        return;
      case 'identifier':
        this.identifier(expression.name, expression.span, false);

        return;
      case 'member': {
        // Only the root is resolved here; member catalogues come with typed checking.
        let root: Expression = expression;
        while (root.kind === 'member') {
          root = root.object;
        }
        this.expression(root);

        return;
      }
      case 'call':
        for (const type of expression.typeArgs) {
          this.typeRef(type);
        }
        if (expression.typeArgs.length) {
          this.requireVersion(5, 'Generic type arguments', expression.span);
        }
        if (expression.callee.kind === 'identifier') {
          this.identifier(expression.callee.name, expression.callee.span, true);
        } else {
          this.expression(expression.callee);
        }
        for (const arg of expression.args) {
          this.expression(arg.value);
          if (
            arg.name === 'when' &&
            this.version >= 6 &&
            expression.callee.kind === 'member' &&
            expression.callee.object.kind === 'identifier' &&
            expression.callee.object.name === 'strategy'
          ) {
            this.diagnostics.error(
              'removed-parameter',
              "The 'when' parameter was removed in Pine v6; wrap the call in an if block",
              arg.value.span,
            );
          }
        }

        return;
      case 'history':
        this.expression(expression.target);
        this.expression(expression.offset);

        return;
      case 'unary':
        this.expression(expression.operand);

        return;
      case 'binary':
        this.expression(expression.left);
        this.expression(expression.right);

        return;
      case 'ternary':
        this.expression(expression.condition);
        this.expression(expression.whenTrue);
        this.expression(expression.whenFalse);

        return;
      case 'tuple':
        for (const item of expression.items) {
          this.expression(item);
        }

        return;
      case 'if':
        this.expression(expression.condition);
        this.block(expression.then);
        if (expression.otherwise?.kind === 'if') {
          this.expression(expression.otherwise);
        } else if (expression.otherwise) {
          this.block(expression.otherwise);
        }

        return;
      case 'switch':
        if (expression.subject) {
          this.expression(expression.subject);
        }
        for (const item of expression.cases) {
          if (item.match) {
            this.expression(item.match);
          }
          this.block(item.body);
        }

        return;
      case 'for':
        this.expression(expression.from);
        this.expression(expression.to);
        if (expression.step) {
          this.expression(expression.step);
        }
        this.block(expression.body, false, true, () =>
          this.declare(expression.counter, 'variable', expression.span),
        );

        return;
      case 'for-in':
        this.expression(expression.collection);
        this.block(expression.body, false, true, () => {
          for (const name of expression.names) {
            this.declare(name, 'variable', expression.span);
          }
        });

        return;
      case 'while':
        this.expression(expression.condition);
        this.block(expression.body, false, true);

        return;
    }
  }
}
