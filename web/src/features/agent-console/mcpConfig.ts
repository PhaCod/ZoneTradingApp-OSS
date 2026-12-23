export const DEFAULT_ZONETRADING_API_URL = 'http://127.0.0.1:3000';
export const TOKEN_PLACEHOLDER = 'zt_pat_REPLACE_WITH_YOUR_TOKEN';

export type McpClientFormat = 'codex-toml' | 'codex-json' | 'claude-json';

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function buildMcpConfigSnippet(
  format: McpClientFormat,
  options: {
    apiUrl?: string;
    token?: string | null;
  } = {},
): string {
  const apiUrl = options.apiUrl?.trim() || DEFAULT_ZONETRADING_API_URL;
  const token = options.token?.trim() || TOKEN_PLACEHOLDER;

  if (format === 'codex-toml') {
    return [
      '[mcp_servers.zonetrading]',
      'command = "node"',
      'args = ["mcp/zonetrading-mcp/src/index.mjs"]',
      '',
      '[mcp_servers.zonetrading.env]',
      `ZONETRADING_API_URL = "${escapeTomlString(apiUrl)}"`,
      `ZONETRADING_AGENT_TOKEN = "${escapeTomlString(token)}"`,
    ].join('\n');
  }

  if (format === 'codex-json') {
    return JSON.stringify(
      {
        mcp_servers: {
          zonetrading: {
            command: 'node',
            args: ['mcp/zonetrading-mcp/src/index.mjs'],
            env: {
              ZONETRADING_API_URL: apiUrl,
              ZONETRADING_AGENT_TOKEN: token,
            },
          },
        },
      },
      null,
      2,
    );
  }

  return JSON.stringify(
    {
      mcpServers: {
        zonetrading: {
          command: 'node',
          args: ['mcp/zonetrading-mcp/src/index.mjs'],
          env: {
            ZONETRADING_API_URL: apiUrl,
            ZONETRADING_AGENT_TOKEN: token,
          },
        },
      },
    },
    null,
    2,
  );
}
