// ZoneTrading Pine compiler. Independent implementation written from the public
// Pine Script language reference; it contains no third-party engine code.

export type PineSeverity = 'error' | 'warning' | 'info';

/** 1-based line/column positions, matching the editor gutter. */
export interface SourceSpan {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

export interface PineDiagnostic extends SourceSpan {
  severity: PineSeverity;
  code: string;
  message: string;
}

export class DiagnosticBag {
  readonly items: PineDiagnostic[] = [];

  add(severity: PineSeverity, code: string, message: string, span: SourceSpan) {
    // One report per position and code keeps recovery noise out of the editor.
    if (
      this.items.some(
        (item) =>
          item.code === code && item.line === span.line && item.column === span.column,
      )
    ) {
      return;
    }
    this.items.push({ severity, code, message, ...span });
  }

  error(code: string, message: string, span: SourceSpan) {
    this.add('error', code, message, span);
  }

  warning(code: string, message: string, span: SourceSpan) {
    this.add('warning', code, message, span);
  }

  get hasErrors() {
    return this.items.some((item) => item.severity === 'error');
  }

  sorted(): PineDiagnostic[] {
    return [...this.items].sort((a, b) => a.line - b.line || a.column - b.column);
  }
}

export function spanOf(start: SourceSpan, end: SourceSpan = start): SourceSpan {
  return {
    line: start.line,
    column: start.column,
    endLine: end.endLine,
    endColumn: end.endColumn,
  };
}
