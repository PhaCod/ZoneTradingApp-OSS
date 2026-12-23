/**
 * Issue #19 & #20 Real E2E & Streamable HTTP tests:
 * 1. Streamable HTTP transport bound to 127.0.0.1 with strict Origin allowlist (403 on evil Origin)
 * 2. MCP Resources (resources/list, resources/read) & Prompts (prompts/list, prompts/get)
 * 3. Real E2E CI: spawns real local FastAPI server (BE.agent_routes + paper_broker + real dist/cli.mjs)
 *    and runs `node mcp/zonetrading-mcp/src/index.mjs` against it over stdio!
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createZoneTradingClient } from '../src/client.mjs';
import { startHttpServer } from '../src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_ENTRYPOINT = path.resolve(__dirname, '..', 'src', 'index.mjs');
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const CORE_DIR = path.join(REPO_ROOT, 'core');
const VENV_PYTHON = path.join(CORE_DIR, '.venv', 'bin', 'python');

describe('Issue #19 & #20: Streamable HTTP, Resources/Prompts & Real FastAPI E2E', () => {
  it('enforces 127.0.0.1 bind and rejects unknown Origin headers with HTTP 403', async () => {
    const fakeClient = createZoneTradingClient({
      apiUrl: 'http://127.0.0.1:9',
      token: 'zt_pat_http_test_secret123',
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: true, mode: 'paper' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });

    const srv = await startHttpServer({
      host: '127.0.0.1',
      port: 0,
      client: fakeClient,
    });

    try {
      assert.equal(srv.host, '127.0.0.1');

      // Evil external origin -> blocked with 403 (anti-CSRF / anti-DNS-rebinding)
      const evilRes = await fetch(srv.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil-attacker.example',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      assert.equal(evilRes.status, 403);

      // Localhost origin -> allowed
      const okRes = await fetch(srv.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'prompts/list' }),
      });
      assert.equal(okRes.status, 200);
      const promptsBody = await okRes.json();
      assert.equal(promptsBody.result.prompts.length, 3);

      // Prompt get
      const promptGet = await fetch(srv.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'prompts/get',
          params: { name: 'pre-trade-risk-review', arguments: { symbol: 'XAUUSD' } },
        }),
      });
      const promptData = await promptGet.json();
      assert.match(promptData.result.messages[0].content.text, /XAUUSD/);

      // Resources list & read
      const resList = await fetch(srv.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'resources/list' }),
      });
      const resListBody = await resList.json();
      assert.equal(resListBody.result.resources.length, 3);

      const resRead = await fetch(srv.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 5,
          method: 'resources/read',
          params: { uri: 'zonetrading://portfolio/summary' },
        }),
      });
      const resReadBody = await resRead.json();
      assert.equal(resReadBody.result.contents[0].uri, 'zonetrading://portfolio/summary');
    } finally {
      await srv.close();
    }
  });

  it('runs real MCP server over stdio against a real local FastAPI BE.agent_routes server', async () => {
    if (!fs.existsSync(VENV_PYTHON)) {
      return;
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-mcp-real-'));
    const dbPath = path.join(tmpDir, 'real_e2e.sqlite3');

    // Launch real FastAPI server + mint real user + real PAT via Python
    const pyScript = `
import json, os, socket, sys, threading, time
import uvicorn
from fastapi import FastAPI
os.environ["OPENCHARTS_USERS_DB"] = ${JSON.stringify(dbPath)}
from BE import agent_auth, agent_routes, user_sync

# Create real user & real scoped PAT
reg = user_sync.register(user_sync.RegisterInput(email="mcp_real@example.com", password="StrongPass123!"))
user_id = reg["user"]["id"]
tok = agent_auth.create_token(user_id, name="Real MCP E2E", scopes=sorted(agent_auth.AGENT_SCOPE_SET))

app = FastAPI()
app.include_router(agent_routes.router)
app.dependency_overrides[agent_routes.get_paper_quote_provider] = lambda: (
    lambda sym: ({"bid": 2650.0, "ask": 2650.5, "last": 2650.25}, {"tickSize": 0.01, "contractSize": 100.0, "minLot": 0.01, "lotStep": 0.01, "stopsLevel": 1.0})
)

sock = socket.socket()
sock.bind(("127.0.0.1", 0))
port = sock.getsockname()[1]
sock.close()

config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
server = uvicorn.Server(config)
t = threading.Thread(target=server.run, daemon=True)
t.start()
while not server.started:
    time.sleep(0.02)
print(json.dumps({"port": port, "token": tok["token"]}), flush=True)
while True:
    time.sleep(1)
`;

    const backend = spawn(VENV_PYTHON, ['-c', pyScript], {
      cwd: CORE_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let mcpChild = null;
    try {
      const ready = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Real FastAPI startup timed out')), 10_000);
        let buf = '';
        backend.stdout.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          const nl = buf.indexOf('\n');
          if (nl !== -1) {
            clearTimeout(timer);
            resolve(JSON.parse(buf.slice(0, nl)));
          }
        });
        backend.stderr.on('data', () => {});
        backend.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`FastAPI exited early with code ${code}`));
        });
      });

      mcpChild = spawn(process.execPath, [MCP_ENTRYPOINT], {
        env: {
          ...process.env,
          ZONETRADING_API_URL: `http://127.0.0.1:${ready.port}`,
          ZONETRADING_AGENT_TOKEN: ready.token,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const pending = new Map();
      let outBuf = '';
      mcpChild.stdout.on('data', (chunk) => {
        outBuf += chunk.toString('utf8');
        let idx;
        while ((idx = outBuf.indexOf('\n')) !== -1) {
          const line = outBuf.slice(0, idx).trim();
          outBuf = outBuf.slice(idx + 1);
          if (line) {
            const msg = JSON.parse(line);
            const resolver = pending.get(msg.id);
            if (resolver) {
              pending.delete(msg.id);
              resolver(msg);
            }
          }
        }
      });

      let reqId = 1;
      const rpc = (method, params) =>
        new Promise((resolve, reject) => {
          const id = reqId++;
          const timer = setTimeout(() => reject(new Error(`Timeout on ${method}`)), 8000);
          pending.set(id, (msg) => {
            clearTimeout(timer);
            resolve(msg);
          });
          mcpChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        });

      const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
      assert.equal(init.result.serverInfo.name, 'zonetrading-mcp');

      // Real call 1: whoami
      const who = await rpc('tools/call', { name: 'whoami', arguments: {} });
      assert.notEqual(who.result.isError, true);
      const whoJson = JSON.parse(who.result.content[0].text);
      assert.equal(whoJson.tokenName, 'Real MCP E2E');

      // Real call 2: get_symbol_spec_and_quote
      const spec = await rpc('tools/call', {
        name: 'get_symbol_spec_and_quote',
        arguments: { symbol: 'XAUUSD' },
      });
      assert.notEqual(spec.result.isError, true);
      assert.equal(JSON.parse(spec.result.content[0].text).spread, 0.5);

      // Real call 3: write_trade_journal
      const jrn = await rpc('tools/call', {
        name: 'write_trade_journal',
        arguments: { symbol: 'XAUUSD', side: 'BUY', rationale: 'Real E2E journal test' },
      });
      assert.notEqual(jrn.result.isError, true);
      assert.equal(JSON.parse(jrn.result.content[0].text).actorType, 'agent');
    } finally {
      if (mcpChild) {
        mcpChild.kill();
      }
      backend.kill();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
