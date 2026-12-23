"""The app window's own page while the local server is not reachable.

The app panel lives in the chart page, so a stopped or failed server would leave
WebView2's "can't reach this page" error with no way back. The chart process
watches the server instead: while it is unreachable the window shows this
built-in page (state, reason, Start / use another port, window buttons), and as
soon as the server answers again it returns to the app.
"""

from __future__ import annotations

import json
import socket
from urllib.parse import urlsplit

LOCAL_PREFIXES = ("http://127.0.0.1:", "http://localhost:")

DEFAULT_STRINGS = {
    "host.offline.title": "ZoneTrading Server is not running",
    "host.offline.hint": "The app opens again by itself as soon as the server runs.",
    "status.label": "Status",
    "status.stopped": "Stopped",
    "status.starting": "Starting…",
    "status.running": "Running",
    "status.stopping": "Stopping…",
    "status.error": "Error",
    "button.start": "Start",
    "button.use_port": "Use port {port}",
    "port.in_use": "Port {port} is in use.",
}


def is_local_url(url: object) -> bool:
    return isinstance(url, str) and url.startswith(LOCAL_PREFIXES)


def server_reachable(url: str, timeout: float = 0.5) -> bool:
    parts = urlsplit(url)
    if not parts.hostname or not parts.port:
        return False
    try:
        with socket.create_connection((parts.hostname, parts.port), timeout=timeout):
            return True
    except OSError:
        return False


def offline_page(strings: dict[str, str] | None = None) -> str:
    merged = {**DEFAULT_STRINGS, **(strings or {})}
    used = {key: merged[key] for key in DEFAULT_STRINGS}
    data = json.dumps(used, ensure_ascii=False).replace("</", "<\\/")
    return _PAGE.replace("__STRINGS__", data)


_PAGE = """<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>ZoneTrading Server</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    display: flex; flex-direction: column;
    background: #0f1115; color: #e6e8ee;
    font: 13px/1.5 "Segoe UI", system-ui, sans-serif;
    user-select: none;
  }
  .bar { display: flex; align-items: center; height: 36px; flex: none; }
  .bar .title { flex: 1; padding-left: 14px; color: #9aa1b1; font-size: 12px; }
  .bar button {
    width: 46px; height: 36px; border: 0; background: none; color: #e6e8ee;
    font: 14px "Segoe MDL2 Assets", "Segoe UI Symbol", sans-serif; cursor: default;
  }
  .bar button:hover { background: rgb(255 255 255 / 8%); }
  .bar button.close:hover { background: #c42b1c; color: #fff; }
  main { flex: 1; display: grid; place-items: center; padding: 24px; }
  .card {
    width: min(460px, 100%); padding: 24px 26px; border: 1px solid #262a33;
    border-radius: 10px; background: #151820;
  }
  h1 { margin: 0 0 6px; font-size: 16px; font-weight: 600; }
  p { margin: 0; color: #9aa1b1; }
  .state { display: flex; gap: 8px; align-items: center; margin: 18px 0 6px; }
  .chip {
    padding: 1px 8px; border-radius: 999px; background: #262a33; font-size: 12px;
  }
  .chip[data-state="running"] { background: #12382a; color: #4ade80; }
  .chip[data-state="error"] { background: #3d1518; color: #f87171; }
  .chip[data-state="starting"], .chip[data-state="stopping"] {
    background: #3a2d10; color: #fbbf24;
  }
  .reason { color: #f87171; white-space: pre-wrap; min-height: 1.5em; }
  .actions { display: flex; gap: 8px; margin-top: 16px; }
  .actions button {
    height: 30px; padding: 0 14px; border: 1px solid #2f3440; border-radius: 6px;
    background: #1c2029; color: #e6e8ee; font: inherit; cursor: pointer;
  }
  .actions button.primary { border-color: #2563eb; background: #2563eb; color: #fff; }
  .actions button:disabled { opacity: 0.5; cursor: default; }
  .actions button[hidden] { display: none; }
</style>
</head>
<body>
<div class="bar" id="bar">
  <span class="title">ZoneTrading Server</span>
  <button id="min" aria-label="Minimize">&#xE921;</button>
  <button id="max" aria-label="Maximize">&#xE922;</button>
  <button id="close" class="close" aria-label="Close">&#xE8BB;</button>
</div>
<main>
  <div class="card">
    <h1 id="title"></h1>
    <p id="hint"></p>
    <div class="state"><span id="label"></span><span class="chip" id="chip">…</span></div>
    <div class="reason" id="reason"></div>
    <div class="actions">
      <button class="primary" id="start" disabled></button>
      <button id="port" hidden></button>
    </div>
  </div>
</main>
<script>
  const S = __STRINGS__;
  const t = (key, values = {}) =>
    (S[key] || key).replace(/\\{(\\w+)\\}/g, (_, name) => String(values[name] ?? ''));
  const $ = (id) => document.getElementById(id);
  const api = () => (window.pywebview && window.pywebview.api) || null;
  let suggested = null;
  $('title').textContent = t('host.offline.title');
  $('hint').textContent = t('host.offline.hint');
  $('label').textContent = t('status.label');
  $('start').textContent = t('button.start');
  async function call(method, params) {
    const bridge = api();
    if (!bridge) return null;
    try { return await bridge.desktop(method, params || {}); } catch { return null; }
  }
  async function refresh() {
    const reply = await call('snapshot');
    if (!reply || !reply.ok) return;
    const server = reply.result.server;
    const chip = $('chip');
    chip.dataset.state = server.state;
    chip.textContent = t('status.' + server.state);
    let reason = '';
    if (server.state === 'error') {
      reason = /^port .* in use$/.test(server.reason)
        ? t('port.in_use', { port: server.port }) : server.reason;
    }
    $('reason').textContent = reason;
    $('start').disabled = server.state !== 'stopped' && server.state !== 'error';
    suggested = server.suggestedPort || null;
    $('port').hidden = !suggested;
    if (suggested) $('port').textContent = t('button.use_port', { port: suggested });
  }
  $('start').onclick = () => { $('start').disabled = true; call('server_start').then(refresh); };
  $('port').onclick = () => suggested && call('server_use_port', { port: suggested }).then(refresh);
  const command = (name) => api() && api().window_command(name);
  $('min').onclick = () => command('minimize');
  $('max').onclick = () => command('maximize');
  $('close').onclick = () => command('close');
  $('bar').addEventListener('mousedown', (event) => {
    if (event.button === 0 && !event.target.closest('button') && api()) {
      api().window_begin('caption');
    }
  });
  $('bar').addEventListener('dblclick', (event) => {
    if (!event.target.closest('button')) command('maximize');
  });
  window.addEventListener('pywebviewready', () => {
    refresh();
    setInterval(refresh, 1000);
  });
</script>
</body>
</html>
"""
