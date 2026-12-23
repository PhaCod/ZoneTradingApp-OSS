/**
 * HTTP client for ZoneTradingApp `/api/agent/*` endpoints.
 *
 * Reads `ZONETRADING_API_URL` (default `http://127.0.0.1:3000`) and
 * `ZONETRADING_AGENT_TOKEN` (`zt_pat_...`), attaches `Authorization: Bearer <token>`,
 * and formats auth/scope/risk errors into actionable, secret-free messages.
 */

export const DEFAULT_API_URL = 'http://127.0.0.1:3000';
export const DEFAULT_TIMEOUT_MS = 30_000;

const SECRET_PATTERNS = [
  /zt_pat_[A-Za-z0-9_-]+/g,
  /zt_sjwt_[A-Za-z0-9._-]+/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\bgsk_[A-Za-z0-9_-]+/g,
  /\bsk-[A-Za-z0-9_-]{12,}/g,
];

/**
 * Redacts the active bearer token and any secret-like token patterns from text.
 *
 * @param {string} text
 * @param {string} [activeToken]
 * @returns {string}
 */
export function redactSecrets(text, activeToken = '') {
  let out = String(text ?? '');
  if (activeToken && activeToken.length > 0) {
    out = out.split(activeToken).join('[REDACTED]');
    // Also redact the secret suffix after `zt_pat_<tokenId>_` if present
    if (activeToken.startsWith('zt_pat_')) {
      const parts = activeToken.split('_');
      const secretPart = parts.slice(3).join('_');
      if (secretPart && secretPart.length >= 6) {
        out = out.split(secretPart).join('[REDACTED]');
      }
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]');
  }
  return out;
}

export class ZoneTradingApiError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, code?: string, details?: Record<string, unknown> }} [meta]
   */
  constructor(message, meta = {}) {
    super(message);
    this.name = 'ZoneTradingApiError';
    this.status = meta.status ?? 0;
    this.code = meta.code ?? 'api_error';
    this.details = meta.details ?? {};
  }
}

/**
 * Formats an HTTP error response from `/api/agent/*` into a clear, actionable,
 * secret-free message matching Contract Section 1.4.
 *
 * @param {number} status
 * @param {unknown} payload
 * @param {string} activeToken
 * @returns {ZoneTradingApiError}
 */
export function formatApiError(status, payload, activeToken = '') {
  const rawDetail =
    payload && typeof payload === 'object' && 'detail' in payload
      ? /** @type {Record<string, unknown>} */ (payload).detail
      : payload;

  const detail =
    rawDetail && typeof rawDetail === 'object' && !Array.isArray(rawDetail)
      ? /** @type {Record<string, unknown>} */ (rawDetail)
      : { message: typeof rawDetail === 'string' ? rawDetail : '' };

  const code = typeof detail.code === 'string' ? detail.code : `http_${status}`;
  const baseMessage =
    typeof detail.message === 'string' && detail.message.trim()
      ? detail.message.trim()
      : `Request failed with HTTP ${status}.`;

  let formatted;

  if (status === 401) {
    const tokenIdSuffix =
      typeof detail.tokenId === 'string' && detail.tokenId ? ` (tokenId: ${detail.tokenId})` : '';
    if (code === 'agent_token_revoked') {
      formatted =
        `Authentication failed (401 agent_token_revoked)${tokenIdSuffix}: ${baseMessage} ` +
        'This Agent Token was revoked. Generate a new token in ZoneTradingApp Settings -> AI Agents and update ZONETRADING_AGENT_TOKEN.';
    } else if (code === 'agent_token_expired') {
      formatted =
        `Authentication failed (401 agent_token_expired)${tokenIdSuffix}: ${baseMessage} ` +
        'This Agent Token has expired. Generate a new token in ZoneTradingApp Settings -> AI Agents and update ZONETRADING_AGENT_TOKEN.';
    } else {
      formatted =
        `Authentication failed (401 ${code})${tokenIdSuffix}: ${baseMessage} ` +
        'Verify that ZONETRADING_AGENT_TOKEN is set to a valid zt_pat_ token from ZoneTradingApp Settings -> AI Agents.';
    }
  } else if (status === 403) {
    if (code === 'agent_scope_required') {
      const requiredScope =
        typeof detail.requiredScope === 'string' ? detail.requiredScope : 'unknown';
      const grantedScopes = Array.isArray(detail.grantedScopes)
        ? detail.grantedScopes.map(String).join(', ') || 'none'
        : 'unknown';
      formatted =
        `Permission denied (403 agent_scope_required): ${baseMessage} ` +
        `Required scope: '${requiredScope}'. Granted scopes: [${grantedScopes}]. ` +
        `Create a token with the '${requiredScope}' scope in ZoneTradingApp Settings -> AI Agents.`;
    } else if (code === 'human_session_required') {
      formatted =
        `Permission denied (403 human_session_required): ${baseMessage} ` +
        'This action requires an authenticated human session in ZoneTradingApp and cannot be performed with an Agent Token.';
    } else {
      formatted = `Permission denied (403 ${code}): ${baseMessage}`;
    }
  } else if (status === 422 && code === 'agent_risk_rejected') {
    const violations = Array.isArray(detail.violations) ? detail.violations : [];
    if (violations.length > 0) {
      const lines = violations.map((v, idx) => {
        if (v && typeof v === 'object') {
          const item = /** @type {Record<string, unknown>} */ (v);
          const vCode = item.code ?? item.rule ?? `violation_${idx + 1}`;
          const vMsg = item.message ?? JSON.stringify(item);
          return `- [${vCode}] ${vMsg}`;
        }
        return `- ${String(v)}`;
      });
      formatted =
        `Risk gate rejected request (422 agent_risk_rejected): ${baseMessage}\n` +
        `Violations:\n${lines.join('\n')}`;
    } else {
      formatted = `Risk gate rejected request (422 agent_risk_rejected): ${baseMessage}`;
    }
  } else if (status === 429) {
    const retryAfter =
      typeof detail.retryAfterSeconds === 'number'
        ? `${detail.retryAfterSeconds}s`
        : 'shortly';
    formatted =
      `Rate limit exceeded (429 ${code}): ${baseMessage} ` +
      `Back off and retry after ${retryAfter}.`;
  } else {
    formatted = `ZoneTrading API error (HTTP ${status} ${code}): ${baseMessage}`;
  }

  return new ZoneTradingApiError(redactSecrets(formatted, activeToken), {
    status,
    code,
    details: detail,
  });
}

/**
 * Creates a ZoneTradingApp `/api/agent/*` HTTP client.
 *
 * @param {{
 *   apiUrl?: string,
 *   token?: string,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number
 * }} [options]
 */
export function createZoneTradingClient(options = {}) {
  const rawUrl = options.apiUrl ?? process.env.ZONETRADING_API_URL ?? DEFAULT_API_URL;
  const apiUrl = String(rawUrl).trim().replace(/\/+$/, '') || DEFAULT_API_URL;
  const token = String(options.token ?? process.env.ZONETRADING_AGENT_TOKEN ?? '').trim();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  /**
   * @param {'GET'|'POST'|'PUT'|'DELETE'} method
   * @param {string} path
   * @param {{ query?: Record<string, unknown>, body?: unknown }} [reqOptions]
   * @returns {Promise<unknown>}
   */
  async function request(method, path, reqOptions = {}) {
    if (!token) {
      throw new ZoneTradingApiError(
        'Missing ZONETRADING_AGENT_TOKEN environment variable. Create a scoped token in ZoneTradingApp Settings -> AI Agents and configure ZONETRADING_AGENT_TOKEN.',
        { status: 401, code: 'agent_token_missing' },
      );
    }

    const url = new URL(path.startsWith('/') ? `${apiUrl}${path}` : `${apiUrl}/${path}`);
    if (reqOptions.query && typeof reqOptions.query === 'object') {
      for (const [key, value] of Object.entries(reqOptions.query)) {
        if (value !== undefined && value !== null && value !== '') {
          url.searchParams.set(key, String(value));
        }
      }
    }

    const headers = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    };

    const init = {
      method,
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    };

    if (reqOptions.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(reqOptions.body);
    }

    let response;
    try {
      response = await fetchImpl(url.toString(), init);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      throw new ZoneTradingApiError(
        redactSecrets(
          `Failed to connect to ZoneTradingApp at ${apiUrl}: ${errMsg}`,
          token,
        ),
        { status: 0, code: 'network_error' },
      );
    }

    const contentType = response.headers.get('content-type') || '';
    const rawText = await response.text();
    let parsed = null;
    if (rawText.length > 0) {
      if (contentType.includes('application/json')) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          parsed = { message: rawText };
        }
      } else {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          parsed = { message: rawText };
        }
      }
    }

    if (!response.ok) {
      throw formatApiError(response.status, parsed, token);
    }

    return parsed ?? {};
  }

  return {
    apiUrl,
    request,
    redact(text) {
      return redactSecrets(text, token);
    },
  };
}
