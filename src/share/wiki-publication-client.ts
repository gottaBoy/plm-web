import { parseWikiPublicationJson } from './wiki-publication-json';

export type WikiShareKind = 'page' | 'space';
export type WikiPublicationFormat = 'MD' | 'HTML' | 'EXCEL';
export type WikiPublicationErrorCode =
  | 'invalid-request'
  | 'invalid-response'
  | 'denied'
  | 'expired'
  | 'network'
  | 'cancelled'
  | 'closed';

export interface WikiPublication {
  readonly id: string;
  readonly space_id: string;
  readonly parent_id: string | null;
  readonly publish_name: string;
  readonly publish_content: string;
  readonly publish_format_type: WikiPublicationFormat;
}

export interface WikiPublicationClientOptions {
  servicePath: string;
  kind: WikiShareKind;
  shareId: string;
  fetch?: typeof fetch;
}

export interface WikiPublicationSearch {
  q?: string;
  page?: number;
  size?: number;
}

export class WikiPublicationError extends Error {
  readonly code: WikiPublicationErrorCode;

  constructor(code: WikiPublicationErrorCode) {
    super(code);
    this.name = 'WikiPublicationError';
    this.code = code;
  }
}

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024 + 64 * 1024;
const MAX_PUBLICATION_CHARACTERS = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10000;
const PUBLICATION_KEYS = [
  'id',
  'parent_id',
  'publish_content',
  'publish_format_type',
  'publish_name',
  'space_id',
];
const MESSAGES: Record<WikiPublicationErrorCode, readonly [string, string]> = {
  'invalid-request': ['分享请求无效。', 'The share request is invalid.'],
  'invalid-response': [
    '无法读取分享内容。',
    'The shared content could not be read.',
  ],
  denied: [
    '分享不可用或访问已被撤销。',
    'The share is unavailable or access was revoked.',
  ],
  expired: ['访问已过期，请重新验证。', 'Access expired. Please verify again.'],
  network: ['连接失败，请重试。', 'The connection failed. Please try again.'],
  cancelled: ['请求已取消。', 'The request was cancelled.'],
  closed: ['分享会话已关闭。', 'The share session is closed.'],
};

export function wikiPublicationErrorMessage(
  error: unknown,
  language: string,
): string {
  const code =
    error instanceof WikiPublicationError &&
    Object.prototype.hasOwnProperty.call(MESSAGES, error.code)
      ? error.code
      : 'network';
  return MESSAGES[code][/^en(?:-|$)/i.test(language) ? 1 : 0];
}

function fail(code: WikiPublicationErrorCode): never {
  throw new WikiPublicationError(code);
}

function exactMatch(pattern: RegExp, value: string): boolean {
  return pattern.exec(value)?.[0] === value;
}

function nativeId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !exactMatch(/^[A-Za-z0-9_-]{1,128}$/, value)
  ) {
    fail('invalid-request');
  }
  return value;
}

function exactObject(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('invalid-response');
  }
  const actual = Object.keys(value).sort();
  if (
    actual.length !== keys.length ||
    actual.some((key, index) => key !== keys[index])
  ) {
    fail('invalid-response');
  }
  return value as Record<string, unknown>;
}

function publication(value: unknown): WikiPublication {
  const row = exactObject(value, PUBLICATION_KEYS);
  try {
    nativeId(row.id);
    nativeId(row.space_id);
    if (row.parent_id !== null) nativeId(row.parent_id);
  } catch {
    fail('invalid-response');
  }
  if (
    typeof row.publish_name !== 'string' ||
    typeof row.publish_content !== 'string' ||
    row.publish_name.length + row.publish_content.length >
      MAX_PUBLICATION_CHARACTERS ||
    !['MD', 'HTML', 'EXCEL'].includes(row.publish_format_type as string)
  ) {
    fail('invalid-response');
  }
  return Object.freeze({ ...row }) as unknown as WikiPublication;
}

async function jsonBody(response: Response): Promise<unknown> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let consumed = false;
  try {
    if (
      response.redirected ||
      !/^application\/json(?:\s*;|$)/i.test(
        response.headers.get('Content-Type') || '',
      ) ||
      !(response.headers.get('Cache-Control') || '')
        .split(',')
        .some(value => value.trim().toLowerCase() === 'no-store') ||
      !response.body
    ) {
      fail('invalid-response');
    }
    const declared = response.headers.get('Content-Length');
    if (
      declared !== null &&
      (!/^[0-9]+$/.test(declared) || Number(declared) > MAX_RESPONSE_BYTES)
    ) {
      fail('invalid-response');
    }
    reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const chunks: string[] = [];
    let bytes = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) fail('invalid-response');
      chunks.push(decoder.decode(next.value, { stream: true }));
    }
    chunks.push(decoder.decode());
    consumed = true;
    return parseWikiPublicationJson(chunks.join(''));
  } finally {
    try {
      if (!consumed) {
        if (reader) await reader.cancel();
        else if (response.body) await response.body.cancel();
      }
    } finally {
      reader?.releaseLock();
    }
  }
}

export function createWikiPublicationClient(
  options: WikiPublicationClientOptions,
) {
  const { servicePath, kind, shareId, fetch: transport } = options;
  if (
    typeof servicePath !== 'string' ||
    !exactMatch(/^\/(?:[A-Za-z0-9_-]+\/)*wiki_public\/?$/, servicePath) ||
    !['page', 'space'].includes(kind)
  ) {
    fail('invalid-request');
  }
  const share = nativeId(shareId);
  const base = new URL(
    servicePath.replace(/\/$/, ''),
    globalThis.location.origin,
  );
  if (!['http:', 'https:'].includes(base.protocol)) fail('invalid-request');
  const sharePath = `${base.href}/shares/${kind}/${share}`;
  const send = transport || globalThis.fetch.bind(globalThis);
  const active = new Set<AbortController>();
  let generation = 0;
  let capability: string | undefined;
  let grantedAt = 0;
  let deadline = 0;
  let closed = false;

  function invalidate() {
    const pending = [...active];
    active.clear();
    generation += 1;
    capability = undefined;
    deadline = 0;
    grantedAt = 0;
    pending.forEach(controller => controller.abort());
  }

  function open() {
    if (closed) fail('closed');
  }

  function current(stamp: number) {
    open();
    if (generation !== stamp) fail('cancelled');
  }

  function access(stamp: number): string {
    current(stamp);
    const now = performance.now();
    if (!capability || now < grantedAt || now >= deadline) {
      invalidate();
      fail('expired');
    }
    return capability;
  }

  function decode<T>(
    stamp: number,
    value: unknown,
    read: (input: unknown) => T,
  ): T {
    current(stamp);
    try {
      return read(value);
    } catch {
      current(stamp);
      invalidate();
      fail('invalid-response');
    }
  }

  async function request(
    path: string,
    method: 'GET' | 'POST',
    stamp: number,
    token?: string,
    body?: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    current(stamp);
    if (signal?.aborted) fail('cancelled');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    active.add(controller);
    const timer = setTimeout(abort, REQUEST_TIMEOUT_MS);
    let response: Response | undefined;
    let result: unknown;
    try {
      response = await send(`${sharePath}${path}`, {
        method,
        credentials: 'omit',
        redirect: 'error',
        mode: 'same-origin',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: {
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(token === undefined ? {} : { 'X-Wiki-Share-Capability': token }),
        },
        body,
        signal: controller.signal,
      });
      current(stamp);
      if (controller.signal.aborted) fail('cancelled');
      if (response.status !== 200) {
        if (response.body) await response.body.cancel();
        current(stamp);
        if (controller.signal.aborted) fail('cancelled');
        fail(response.ok ? 'invalid-response' : 'denied');
      }
      result = await jsonBody(response);
      current(stamp);
      if (controller.signal.aborted) fail('cancelled');
    } catch (error) {
      if (error instanceof WikiPublicationError) {
        if (error.code === 'invalid-response' || error.code === 'denied') {
          current(stamp);
          invalidate();
        }
        throw error;
      }
      current(stamp);
      if (controller.signal.aborted) fail('cancelled');
      invalidate();
      fail(response ? 'invalid-response' : 'network');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      active.delete(controller);
      if (response?.body && !response.body.locked) {
        await response.body.cancel().catch(() => undefined);
      }
    }
    current(stamp);
    if (signal?.aborted) fail('cancelled');
    return result;
  }

  async function check(signal?: AbortSignal) {
    open();
    const stamp = generation;
    const response = await request(
      '/check',
      'GET',
      stamp,
      undefined,
      undefined,
      signal,
    );
    current(stamp);
    return decode(stamp, response, input => {
      const value = exactObject(input, ['effective', 'password_required']);
      if (
        value.effective !== 1 ||
        typeof value.password_required !== 'boolean'
      ) {
        fail('invalid-response');
      }
      return Object.freeze({
        effective: 1 as const,
        passwordRequired: value.password_required,
      });
    });
  }

  async function admit(password?: string, signal?: AbortSignal) {
    open();
    invalidate();
    if (
      password !== undefined &&
      (typeof password !== 'string' || password.length > 256)
    ) {
      fail('invalid-request');
    }
    const body = JSON.stringify(password === undefined ? {} : { password });
    if (new TextEncoder().encode(body).length > 4096) fail('invalid-request');
    const stamp = generation;
    const startedAt = performance.now();
    const response = await request(
      '/admit',
      'POST',
      stamp,
      undefined,
      body,
      signal,
    );
    current(stamp);
    const value = decode(stamp, response, input => {
      const result = exactObject(input, ['capability', 'expires_in']);
      if (
        typeof result.capability !== 'string' ||
        result.capability.length > 1024 ||
        !exactMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, result.capability) ||
        !Number.isInteger(result.expires_in) ||
        (result.expires_in as number) < 1 ||
        (result.expires_in as number) > 600
      ) {
        fail('invalid-response');
      }
      return result as { capability: string; expires_in: number };
    });
    current(stamp);
    grantedAt = startedAt;
    deadline = startedAt + value.expires_in * 1000;
    if (performance.now() >= deadline) {
      invalidate();
      fail('expired');
    }
    capability = value.capability;
    return Object.freeze({
      expiresIn: Math.max(0, Math.floor((deadline - performance.now()) / 1000)),
    });
  }

  async function getPage(
    pageId: string,
    signal?: AbortSignal,
  ): Promise<WikiPublication> {
    const id = nativeId(pageId);
    const stamp = generation;
    const token = access(stamp);
    const response = await request(
      `/pages/${id}`,
      'GET',
      stamp,
      token,
      undefined,
      signal,
    );
    current(stamp);
    const row = decode(stamp, response, value => {
      const result = publication(value);
      if (result.id !== id || (kind === 'space' && result.space_id !== share)) {
        fail('invalid-response');
      }
      return result;
    });
    access(stamp);
    return row;
  }

  async function search(
    input: WikiPublicationSearch = {},
    signal?: AbortSignal,
  ): Promise<readonly WikiPublication[]> {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      fail('invalid-request');
    }
    const { q = '', page = 0, size = 20 } = input;
    if (
      typeof q !== 'string' ||
      q.length > 200 ||
      !Number.isInteger(page) ||
      page < 0 ||
      page > 25 ||
      !Number.isInteger(size) ||
      size < 1 ||
      size > 50 ||
      Object.keys(input).some(key => !['q', 'page', 'size'].includes(key))
    ) {
      fail('invalid-request');
    }
    const stamp = generation;
    const token = access(stamp);
    const result = await request(
      '/pages/search',
      'POST',
      stamp,
      token,
      JSON.stringify({ q, page, size }),
      signal,
    );
    current(stamp);
    const rows = decode(stamp, result, value => {
      if (!Array.isArray(value) || value.length > size)
        fail('invalid-response');
      const publications = value.map(publication);
      const ids = new Set(publications.map(row => row.id));
      const spaces = new Set(publications.map(row => row.space_id));
      const characters = publications.reduce(
        (sum, row) =>
          sum + row.publish_name.length + row.publish_content.length,
        0,
      );
      if (
        ids.size !== publications.length ||
        spaces.size > 1 ||
        characters > MAX_PUBLICATION_CHARACTERS ||
        (kind === 'space' && publications.some(row => row.space_id !== share))
      ) {
        fail('invalid-response');
      }
      return Object.freeze(publications);
    });
    access(stamp);
    return rows;
  }

  return Object.freeze({
    check,
    admit,
    getPage,
    search,
    close() {
      closed = true;
      invalidate();
    },
  });
}
