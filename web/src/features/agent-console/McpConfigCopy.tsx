import { Check, Copy, Terminal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button, Tabs } from '../../shared/ui/index.ts';
import {
  buildMcpConfigSnippet,
  DEFAULT_ZONETRADING_API_URL,
  type McpClientFormat,
} from './mcpConfig.ts';

interface McpConfigCopyProps {
  apiUrl?: string;
  latestToken?: string | null;
}

const FORMAT_OPTIONS: ReadonlyArray<{
  id: McpClientFormat;
  label: string;
  hint: string;
}> = [
  {
    id: 'codex-toml',
    label: 'Codex (TOML)',
    hint: 'Add to ~/.codex/config.toml',
  },
  {
    id: 'codex-json',
    label: 'Codex (JSON)',
    hint: 'JSON mcp_servers configuration',
  },
  {
    id: 'claude-json',
    label: 'Claude Code / Desktop',
    hint: 'Add to claude_desktop_config.json or .mcp.json',
  },
];

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);

      return true;
    }
  } catch {
    return false;
  }

  return false;
}

export function McpConfigCopy({
  apiUrl = DEFAULT_ZONETRADING_API_URL,
  latestToken = null,
}: McpConfigCopyProps) {
  const [format, setFormat] = useState<McpClientFormat>('codex-toml');
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const activeOption =
    FORMAT_OPTIONS.find((item) => item.id === format) ?? FORMAT_OPTIONS[0]!;
  const snippet = buildMcpConfigSnippet(format, {
    apiUrl,
    token: latestToken,
  });

  const handleCopy = async () => {
    setCopyError(null);
    const ok = await copyText(snippet);
    if (!ok) {
      setCopyError('Clipboard unavailable. Select and copy the snippet manually.');

      return;
    }
    setCopied(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setCopied(false);
    }, 2000);
  };

  return (
    <section
      aria-label="MCP Client Setup"
      className="rounded-xl border border-[var(--border)] bg-[var(--surface,var(--background))] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <Terminal
            size={16}
            className="text-[var(--accent)]"
            aria-hidden="true"
          />
          <div>
            <h2 className="text-sm font-semibold text-[var(--foreground)]">
              MCP Client Configuration
            </h2>
            <p className="text-xs text-[var(--muted)]">
              Connect Codex, Claude Code, or Claude Desktop over stdio.
            </p>
          </div>
        </div>

        <Button
          type="button"
          variant="ghost"
          onPress={() => {
            void handleCopy();
          }}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] transition hover:border-[var(--accent)]"
        >
          {copied ? (
            <>
              <Check
                size={14}
                className="text-emerald-500"
                aria-hidden="true"
              />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy
                size={14}
                aria-hidden="true"
              />
              <span>Copy Config</span>
            </>
          )}
        </Button>
      </div>

      <Tabs
        label="MCP configuration format"
        value={format}
        onChange={(next) => {
          setFormat(next as McpClientFormat);
          setCopied(false);
        }}
        items={FORMAT_OPTIONS.map((option) => ({
          id: option.id,
          label: option.label,
        }))}
        className="mt-3"
      />

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
        <span>{activeOption.hint}</span>
        {latestToken ? (
          <span className="font-medium text-emerald-500">
            Using newly minted token (not persisted)
          </span>
        ) : (
          <span>Replace token placeholder with a scoped Agent PAT</span>
        )}
      </div>

      <pre
        data-testid="mcp-config-snippet"
        className="mt-2 overflow-x-auto rounded-lg border border-[var(--border)] bg-black/80 p-3 font-mono text-xs leading-relaxed text-slate-100"
      >
        <code>{snippet}</code>
      </pre>

      {copyError && (
        <p
          role="alert"
          className="mt-2 text-xs text-amber-500"
        >
          {copyError}
        </p>
      )}
    </section>
  );
}
