import {
  BookmarkPlus,
  Check,
  Code2,
  Copy,
  Loader2,
  Play,
  Sparkles,
} from 'lucide-react';
import { isValidElement, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { Button, Chip } from '../../../../shared/ui/index.ts';
import type {
  CompileStrategyResponse,
  StrategySpec,
} from '../../../agent-console/chatApi.ts';

const APPLY_PINE_CODE_EVENT = 'zonetrading:apply-pine-code';

export interface ChatMarkdownProps {
  content: string;
  onApplyPineCode?: (code: string) => void;
  onSavePineStrategy?: (code: string) => Promise<void> | void;
  onCompileStrategySpec?: (spec: StrategySpec) => Promise<CompileStrategyResponse>;
}

function isPineLanguage(lang: string): boolean {
  const normalized = lang.trim().toLowerCase();

  return normalized === 'pine' || normalized === 'pinescript';
}

function isStrategySpecCandidate(value: unknown): value is StrategySpec {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  const hasSymbols =
    Array.isArray(obj.symbols) &&
    obj.symbols.length > 0 &&
    obj.symbols.every((item) => typeof item === 'string' && item.trim().length > 0);
  const hasTimeframe =
    typeof obj.timeframe === 'string' && obj.timeframe.trim().length > 0;
  const hasExitRules =
    Array.isArray(obj.exitRules) &&
    obj.exitRules.length > 0 &&
    obj.exitRules.every((item) => typeof item === 'string' && item.trim().length > 0);

  return hasSymbols && hasTimeframe && hasExitRules;
}

function extractStrategySpecFromJson(raw: string): StrategySpec | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isStrategySpecCandidate(parsed)) {
      return parsed;
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      if (isStrategySpecCandidate(record.strategySpec)) {
        return record.strategySpec;
      }
      if (isStrategySpecCandidate(record.spec)) {
        return record.spec;
      }
    }
  } catch {
    // Not valid JSON or not a StrategySpec.
  }

  return null;
}

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join('');
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }

  return '';
}

interface CodeBlockProps {
  code: string;
  language: string;
  onApplyPineCode?: (code: string) => void;
  onSavePineStrategy?: (code: string) => Promise<void> | void;
  onCompileStrategySpec?: (spec: StrategySpec) => Promise<CompileStrategyResponse>;
}

function ActionableCodeBlock({
  code,
  language,
  onApplyPineCode,
  onSavePineStrategy,
  onCompileStrategySpec,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const [applied, setApplied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saved' | 'error'>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);

  const [compiling, setCompiling] = useState(false);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [compiledResult, setCompiledResult] =
    useState<CompileStrategyResponse | null>(null);

  const isPine = isPineLanguage(language);
  const strategySpec =
    language.toLowerCase() === 'json' || language === ''
      ? extractStrategySpecFromJson(code)
      : null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  };

  const handleApplyPine = () => {
    if (onApplyPineCode) {
      onApplyPineCode(code);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(APPLY_PINE_CODE_EVENT, {
          detail: { code },
        }),
      );
    }
    setApplied(true);
    window.setTimeout(() => setApplied(false), 1800);
  };

  const handleSaveStrategy = async () => {
    if (!onSavePineStrategy || saving) {
      return;
    }
    setSaving(true);
    setSaveState('idle');
    setSaveError(null);
    try {
      await onSavePineStrategy(code);
      setSaveState('saved');
    } catch (err) {
      setSaveState('error');
      setSaveError(
        err instanceof Error ? err.message : 'Failed to save strategy.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleCompileSpec = async () => {
    if (!strategySpec || !onCompileStrategySpec || compiling) {
      return;
    }
    setCompiling(true);
    setCompileError(null);
    try {
      const result = await onCompileStrategySpec(strategySpec);
      setCompiledResult(result);
    } catch (err) {
      setCompileError(
        err instanceof Error
          ? err.message
          : 'Failed to compile StrategySpec to Pine v6.',
      );
    } finally {
      setCompiling(false);
    }
  };

  return (
    <div
      data-testid="markdown-code-block"
      data-language={language || 'text'}
      className="my-2 overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface,var(--background))]"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border)] bg-[var(--background)]/70 px-2 py-1">
        <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-wide text-[var(--muted)]">
          <Code2
            size={11}
            aria-hidden="true"
          />
          <span>{language || 'code'}</span>
        </span>

        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="code-copy-btn"
            onPress={() => {
              void handleCopy();
            }}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded border border-[var(--border)] px-1.5 text-[10px] text-[var(--foreground)]"
          >
            {copied ? <Check size={10} /> : <Copy size={10} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </Button>

          {isPine && (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="pine-apply-btn"
                onPress={handleApplyPine}
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded border border-[var(--accent)]/40 bg-[var(--accent)]/10 px-1.5 text-[10px] font-medium text-[var(--accent)]"
              >
                {applied ? <Check size={10} /> : <Play size={10} />}
                <span>{applied ? 'Applied' : 'Apply to Pine Editor'}</span>
              </Button>

              {onSavePineStrategy && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="pine-save-strategy-btn"
                  isDisabled={saving}
                  onPress={() => {
                    void handleSaveStrategy();
                  }}
                  className="inline-flex h-6 cursor-pointer items-center gap-1 rounded border border-[var(--border)] px-1.5 text-[10px] text-[var(--foreground)]"
                >
                  {saving ? (
                    <Loader2
                      size={10}
                      className="animate-spin"
                    />
                  ) : saveState === 'saved' ? (
                    <Check size={10} />
                  ) : (
                    <BookmarkPlus size={10} />
                  )}
                  <span>
                    {saving
                      ? 'Saving…'
                      : saveState === 'saved'
                        ? 'Saved'
                        : 'Save to Strategies'}
                  </span>
                </Button>
              )}
            </>
          )}

          {strategySpec && onCompileStrategySpec && (
            <Button
              type="button"
              variant="primary"
              size="sm"
              data-testid="compile-strategy-spec-btn"
              isDisabled={compiling}
              onPress={() => {
                void handleCompileSpec();
              }}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded bg-[var(--accent)] px-2 text-[10px] font-medium text-white disabled:opacity-50"
            >
              {compiling ? (
                <Loader2
                  size={10}
                  className="animate-spin"
                />
              ) : (
                <Sparkles size={10} />
              )}
              <span>{compiling ? 'Compiling…' : 'Compile to Pine v6'}</span>
            </Button>
          )}
        </div>
      </div>

      <pre className="overflow-x-auto p-2.5 font-mono text-[11px] leading-relaxed text-[var(--foreground)]">
        <code>{code}</code>
      </pre>

      {saveState === 'saved' && (
        <div
          data-testid="pine-save-feedback"
          className="border-t border-[var(--border)] px-2 py-1"
        >
          <Chip color="success">Saved to Strategies</Chip>
        </div>
      )}

      {saveError && (
        <div
          role="alert"
          data-testid="pine-save-error"
          className="border-t border-red-500/30 bg-red-500/10 px-2 py-1 text-[10px] text-red-400"
        >
          {saveError}
        </div>
      )}

      {compileError && (
        <div
          role="alert"
          data-testid="compile-strategy-error"
          className="border-t border-red-500/30 bg-red-500/10 px-2 py-1 text-[10px] text-red-400"
        >
          {compileError}
        </div>
      )}

      {compiledResult && (
        <div
          data-testid="compiled-strategy-result"
          className="border-t border-[var(--accent)]/30 bg-[var(--accent)]/5 p-2"
        >
          <div className="mb-1 flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[10px] font-semibold text-[var(--accent)]">
              Compiled Pine v6
            </span>
            <Chip color={compiledResult.ok ? 'success' : 'warning'}>
              {compiledResult.ok ? 'Validated' : 'Compiled with warnings'}
            </Chip>
          </div>
          {compiledResult.explanation && (
            <p className="mb-1.5 text-[11px] text-[var(--muted)]">
              {compiledResult.explanation}
            </p>
          )}
          <ActionableCodeBlock
            code={compiledResult.source}
            language="pine"
            onApplyPineCode={onApplyPineCode}
            onSavePineStrategy={onSavePineStrategy}
          />
        </div>
      )}
    </div>
  );
}

export function ChatMarkdown({
  content,
  onApplyPineCode,
  onSavePineStrategy,
  onCompileStrategySpec,
}: ChatMarkdownProps) {
  return (
    <div
      data-testid="chat-markdown"
      className="space-y-1.5 break-words text-xs leading-relaxed [&_a]:text-[var(--accent)] [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-[var(--accent)]/50 [&_blockquote]:pl-2 [&_blockquote]:text-[var(--muted)] [&_h1]:text-sm [&_h1]:font-semibold [&_h2]:text-xs [&_h2]:font-semibold [&_h3]:text-xs [&_h3]:font-medium [&_ol]:list-decimal [&_ol]:pl-4 [&_p]:my-1 [&_table]:w-full [&_table]:border-collapse [&_table]:text-[11px] [&_td]:border [&_td]:border-[var(--border)] [&_td]:px-1.5 [&_td]:py-1 [&_th]:border [&_th]:border-[var(--border)] [&_th]:bg-[var(--surface,var(--background))] [&_th]:px-1.5 [&_th]:py-1 [&_th]:text-left [&_ul]:list-disc [&_ul]:pl-4"
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
            >
              {children}
            </a>
          ),
          code: ({ className, children }) => (
            <code
              className={`rounded bg-[var(--border)]/50 px-1 py-0.5 font-mono text-[11px] ${className ?? ''}`}
            >
              {children}
            </code>
          ),
          pre: ({ children }) => {
            let language = '';
            let rawCode: string;

            if (
              isValidElement<{ className?: string; children?: ReactNode }>(
                children,
              )
            ) {
              const cls = children.props.className ?? '';
              const match = /language-([\w-]+)/i.exec(cls);
              language = match?.[1] ?? '';
              rawCode = extractText(children.props.children).replace(/\n$/, '');
            } else {
              rawCode = extractText(children).replace(/\n$/, '');
            }

            return (
              <ActionableCodeBlock
                code={rawCode}
                language={language}
                onApplyPineCode={onApplyPineCode}
                onSavePineStrategy={onSavePineStrategy}
                onCompileStrategySpec={onCompileStrategySpec}
              />
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
