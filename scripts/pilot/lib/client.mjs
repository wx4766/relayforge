/**
 * Minimal HTTP client for the Phase 7 local pilot. Uses real HTTPS through the
 * production nginx config (`NODE_EXTRA_CA_CERTS=deploy/certs/fullchain.pem`).
 */
import { createHash, randomUUID } from 'node:crypto';
import { BASE_URL } from './config.mjs';

export class ApiError extends Error {
  constructor(method, path, status, body) {
    super(
      `${method} ${path} -> HTTP ${status}: ${typeof body === 'string' ? body : JSON.stringify(body)}`,
    );
    this.status = status;
    this.body = body;
  }
}

export class Api {
  constructor(baseUrl = BASE_URL) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.token = null;
  }

  setToken(token) {
    this.token = token;
    return this;
  }

  async request(
    method,
    path,
    { token = this.token, body, idempotencyKey, expect, headers = {} } = {},
  ) {
    const requestHeaders = { accept: 'application/json', ...headers };
    if (body !== undefined) requestHeaders['content-type'] = 'application/json';
    if (token) requestHeaders.authorization = `Bearer ${token}`;
    if (idempotencyKey) requestHeaders['idempotency-key'] = idempotencyKey;
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: requestHeaders,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = text;
    }
    const allowed = Array.isArray(expect) ? expect : expect ? [expect] : null;
    if (allowed ? !allowed.includes(response.status) : !response.ok) {
      throw new ApiError(method, path, response.status, payload);
    }
    return { status: response.status, body: payload };
  }

  async get(path, options = {}) {
    return (await this.request('GET', path, options)).body;
  }

  async post(path, body, options = {}) {
    return (await this.request('POST', path, { ...options, body: body ?? {} })).body;
  }

  async patch(path, body, options = {}) {
    return (await this.request('PATCH', path, { ...options, body })).body;
  }

  async login(email, password) {
    const result = await this.request('POST', '/auth/login', {
      token: null,
      body: { email, password },
      expect: [200, 201],
    });
    return result.body;
  }

  async agentAuth(credentialId, secret) {
    const result = await this.request('POST', '/agent/auth', {
      token: null,
      body: { credentialId, secret },
      expect: [200, 201],
    });
    return result.body;
  }

  async uploadArtifact(token, projectId, { name, artifactType, contentType, bytes, workItemId }) {
    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), 'utf8');
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const ticket = await this.post(
      `/projects/${projectId}/artifacts`,
      {
        name,
        artifactType,
        contentType,
        sizeBytes: buffer.length,
        sha256,
        ...(workItemId ? { workItemId } : {}),
      },
      { token: token ?? this.token, idempotencyKey: randomUUID() },
    );
    const upload = ticket.upload ?? {};
    const headers = { ...(upload.headers ?? {}) };
    if (contentType) headers['content-type'] = contentType;
    const put = await fetch(upload.url, {
      method: upload.method ?? 'PUT',
      headers,
      body: buffer,
    });
    if (!put.ok) {
      throw new Error(
        `Artifact staging PUT failed (${put.status}): ${await put.text().catch(() => '')}`,
      );
    }
    const artifactId = ticket.artifact.id;
    const finalized = await this.post(
      `/projects/${projectId}/artifacts/${artifactId}/finalize`,
      undefined,
      { token: token ?? this.token },
    );
    return finalized;
  }

  async downloadArtifact(token, projectId, artifactId) {
    const ticket = await this.post(
      `/projects/${projectId}/artifacts/${artifactId}/download-url`,
      undefined,
      { token: token ?? this.token, idempotencyKey: randomUUID() },
    );
    const url = ticket.url ?? ticket.download?.url;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Artifact download failed (${response.status})`);
    return Buffer.from(await response.arrayBuffer());
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}
