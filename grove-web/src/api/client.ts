import { waitForIosTransport } from '../ios/transport';
import { isIosClient } from '../utils/platform';
import { swapMachineView } from '../utils/machineView';
import { invalidateAgentCatalog } from './agentCatalogChanges';
// API client base configuration
// Priority:
//   1. window.__GROVE_API_BASE__ — injected by `grove web --remote-url` into index.html
//   2. VITE_API_URL             — set by `grove web --dev` via vite proxy env
//   3. '' (empty)               — production/GUI mode: use relative URLs
const API_BASE_URL: string =
  (typeof window !== 'undefined' && (window as unknown as Record<string, unknown>).__GROVE_API_BASE__ as string) ||
  import.meta.env.VITE_API_URL ||
  '';

const MACHINE_BASE_KEY = 'grove:machine-api-base';
const MACHINE_NAME_KEY = 'grove:machine-name';
const HOME_VIEW = 'home';

function storedMachineBase(): string | null {
  try {
    return sessionStorage.getItem(MACHINE_BASE_KEY);
  } catch {
    return null;
  }
}

/** JSON from a machine other than the one this window is pointed at. */
export async function requestAt<T>(base: string, path: string, init?: RequestInit): Promise<T> {
  const url = new URL(`${base}${path}`, window.location.origin).href;
  const signed = await getSignedHeaders(init?.method ?? 'GET', url);
  const response = await fetch(url, { ...init, headers: { ...signed, ...init?.headers } });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string; message?: string } | null;
    throw new Error(body?.message ?? body?.error ?? `Request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

/** The paired machine this window shows, reached through its local proxy; null at home. */
let machineBase = storedMachineBase();

export function getApiBaseUrl(): string { return machineBase ?? API_BASE_URL; }
export function getMachineApiBase(): string | null { return machineBase; }
export function getHomeApiBase(): string { return API_BASE_URL; }
/** The name of the paired machine this window shows, as it was when opened; null at home. */
export function getMachineName(): string | null {
  if (!machineBase) return null;
  try { return sessionStorage.getItem(MACHINE_NAME_KEY); } catch { return null; }
}

/**
 * A root-relative path on the selected machine; unchanged at home. For URLs the
 * browser loads itself. `<img>`, frames and new tabs send no Origin, so the
 * machine's port refuses `/api/` ones: load those through `apiClient`.
 */
export function machineUrl(path: string): string {
  return machineBase && path.startsWith('/') ? `${machineBase}${path}` : path;
}

/**
 * The URL a media element may load itself, with as many range requests as it
 * likes; null where requests must go through `apiClient`. A signature is good
 * for one request only, so a signed URL can't be streamed.
 */
export function streamableFileUrl(path: string): string | null {
  return machineBase || API_BASE_URL || isIosClient || getSigningKey() || getRadioToken() ? null : path;
}

const machineListeners = new Set<() => void>();
let homeIsRemote = false;

export function subscribeMachineApiBase(listener: () => void): () => void {
  machineListeners.add(listener);
  return () => { machineListeners.delete(listener); };
}

/**
 * Point this window's API at a paired machine, or back home with null. The page
 * stays: only the server behind it changes. Listeners rebuild everything that
 * holds that server's data. Survives a reload, not a new session.
 */
export function setMachineApiBase(base: string | null, name?: string) {
  try {
    if (base && name) sessionStorage.setItem(MACHINE_NAME_KEY, name);
    else if (!base) sessionStorage.removeItem(MACHINE_NAME_KEY);
  } catch {
    // Only the name in messages is lost.
  }
  if (base === machineBase) return;
  const leavingHome = machineBase === null;
  swapMachineView(machineBase ?? HOME_VIEW, base ?? HOME_VIEW);
  machineBase = base;
  // Agents still being read are the last machine's.
  invalidateAgentCatalog();
  try {
    if (base) sessionStorage.setItem(MACHINE_BASE_KEY, base);
    else sessionStorage.removeItem(MACHINE_BASE_KEY);
  } catch {
    // The switch still holds until the next reload.
  }
  // A paired machine is always remote; home goes back to what it was.
  const flags = window as unknown as Record<string, unknown>;
  if (leavingHome) homeIsRemote = flags.__GROVE_REMOTE__ === true;
  if (base || homeIsRemote) flags.__GROVE_REMOTE__ = true;
  else delete flags.__GROVE_REMOTE__;
  for (const listener of machineListeners) listener();
}

export interface ApiError {
  status: number;
  message: string;
  // Parsed JSON body if available
  data?: unknown;
}

type ErrorPayload = { message: string; data?: unknown; code?: string };

// ─── Secret Key management (HMAC-SHA256) ─────────────────────────────────────

const SK_KEY = 'grove_auth_sk';
const DEVICE_ID_KEY = 'grove_auth_device_id';
const DEVICE_SIGNING_KEY = 'grove_auth_device_key';
const REMEMBERED_DEVICE_KEY = `grove_auth_remembered:${new URL(API_BASE_URL || window.location.origin, window.location.origin).origin}`;

type RememberedDevice = { id: string; signingKey?: string };
function rememberedDevice(): RememberedDevice | null {
  try {
    const device = JSON.parse(localStorage.getItem(REMEMBERED_DEVICE_KEY) || 'null') as RememberedDevice | null;
    if (!device || !/^[a-f0-9]{64}$/i.test(device.id)
      || (device.signingKey !== undefined && !/^[a-f0-9]{64}$/i.test(device.signingKey))) return null;
    return device;
  } catch { return null; }
}

export function rememberDeviceSession(id: string, signingKey: string | undefined) {
  localStorage.setItem(REMEMBERED_DEVICE_KEY, JSON.stringify({ id, signingKey }));
}

export function restoreRememberedDeviceSession() {
  const device = rememberedDevice();
  if (!device) return;
  setDeviceSession(device.id, device.signingKey);
}

export function forgetRememberedDeviceSession(id: string) {
  if (rememberedDevice()?.id === id) localStorage.removeItem(REMEMBERED_DEVICE_KEY);
}

export function getDeviceSigningKey() { return sessionStorage.getItem(DEVICE_SIGNING_KEY); }

export const AUTH_EXPIRED_EVENT = 'grove-auth-expired';
export const AUTH_CHANGED_EVENT = 'grove-auth-changed';
let authTransitions = 0;
export const isAuthTransitionPending = () => authTransitions > 0;
export async function withAuthTransition<T>(operation: () => Promise<T>): Promise<T> {
  authTransitions++;
  try { return await operation(); } finally {
    authTransitions--;
    window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
  }
}

export function getDeviceId(): string | null {
  return sessionStorage.getItem(DEVICE_ID_KEY);
}

export function setDeviceSession(id: string, signingKey?: string) {
  sessionStorage.setItem(DEVICE_ID_KEY, id);
  if (signingKey) sessionStorage.setItem(DEVICE_SIGNING_KEY, signingKey);
  else sessionStorage.removeItem(DEVICE_SIGNING_KEY);
  clearSecretKey();
  window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
}

export function clearDeviceSession() {
  const id = getDeviceId();
  if (id) forgetRememberedDeviceSession(id);
  clearTabAuthorization();
}

/** Auxiliary webviews must not remove another window's remembered device. */
export function clearTabAuthorization() {
  sessionStorage.removeItem(DEVICE_ID_KEY);
  sessionStorage.removeItem(DEVICE_SIGNING_KEY);
  clearSecretKey();
  clearRadioToken();
  window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
}

function getSigningKey(): string | null {
  return sessionStorage.getItem(DEVICE_SIGNING_KEY) || getSecretKey();
}

export function getSecretKey(): string | null {
  return sessionStorage.getItem(SK_KEY);
}

export function setSecretKey(sk: string) {
  sessionStorage.setItem(SK_KEY, sk);
  window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
}

export function clearSecretKey() {
  sessionStorage.removeItem(SK_KEY);
}

/** Extract secret key from URL hash fragment: /#sk=xxx */
export function extractSkFromUrl(): string | null {
  const hash = window.location.hash;
  if (!hash) return null;
  const match = hash.match(/[#&]sk=([^&]*)/);
  return match ? match[1] : null;
}

/** Extract page intent from URL hash fragment: /#sk=xxx&page=radio */
export function extractPageFromUrl(): string | null {
  const hash = window.location.hash;
  if (!hash) return null;
  const match = hash.match(/[#&]page=([^&]*)/);
  return match ? match[1] : null;
}

const PAGE_INTENT_KEY = 'grove_page_intent';

export function getPageIntent(): string | null {
  return sessionStorage.getItem(PAGE_INTENT_KEY);
}

export function setPageIntent(page: string) {
  sessionStorage.setItem(PAGE_INTENT_KEY, page);
}

export function clearPageIntent() {
  sessionStorage.removeItem(PAGE_INTENT_KEY);
}

// ─── Radio token management ────────────────────────────────────────────────

const RADIO_TOKEN_KEY = 'grove_radio_token';

/** Extract radio token from URL hash fragment: /#page=radio&token=xxx */
export function extractRadioTokenFromUrl(): string | null {
  const hash = window.location.hash;
  if (!hash) return null;
  const match = hash.match(/[#&]token=([^&]*)/);
  return match ? decodeURIComponent(match[1]) : null;
}

export function getRadioToken(): string | null {
  return sessionStorage.getItem(RADIO_TOKEN_KEY);
}

export function setRadioToken(token: string) {
  sessionStorage.setItem(RADIO_TOKEN_KEY, token);
}

export function clearRadioToken() {
  sessionStorage.removeItem(RADIO_TOKEN_KEY);
}


// ─── HMAC-SHA256 signing ─────────────────────────────────────────────────────

import { hmacSha256Hex } from './hmac';

/** Compute HMAC-SHA256(sk, message) and return hex string. */
export async function computeHmac(message: string): Promise<string | null> {
  const sk = getSigningKey();
  if (!sk) return null;
  return hmacSha256Hex(sk, message);
}

/** Generate a random nonce (16 hex chars). */
function generateNonce(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Build the canonical path-and-query that goes into the HMAC message.
 *
 * Query parameters are sorted by `(key, value)` ascending and rejoined with
 * `&`. `excludeKeys` are dropped — used by `appendHmacToUrl` to skip the
 * signature parameters themselves (`ts/nonce/sig`) when re-signing a URL
 * that may already carry them. Mirror of the Rust `canonical_path` helper
 * in `src/api/auth.rs`; the two must stay in lockstep.
 */
export function canonicalPath(path: string, excludeKeys: string[] = []): string {
  const qIdx = path.indexOf('?');
  if (qIdx < 0) return path;
  const pathname = path.substring(0, qIdx);
  const query = path.substring(qIdx + 1);
  if (!query) return pathname;
  const pairs: [string, string][] = [];
  for (const part of query.split('&')) {
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    const key = eqIdx < 0 ? part : part.substring(0, eqIdx);
    const value = eqIdx < 0 ? '' : part.substring(eqIdx + 1);
    if (excludeKeys.includes(key) || key.startsWith('_sm_')) continue;
    pairs.push([key, value]);
  }
  if (pairs.length === 0) return pathname;
  pairs.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });
  return `${pathname}?${pairs.map(([k, v]) => `${k}=${v}`).join('&')}`;
}

/** Sign a request and return {timestamp, nonce, signature}. */
async function signRequest(
  method: string,
  path: string,
  base?: string,
): Promise<{ timestamp: string; nonce: string; signature: string; deviceId: string | null } | null> {
  const sk = getSigningKey();
  if (!sk) return null;
  const deviceId = sessionStorage.getItem(DEVICE_SIGNING_KEY) ? getDeviceId() : null;
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = generateNonce();
  // Match fetch's URL serialization before signing: Unicode and spaces are
  // percent-encoded on the wire, while existing escapes remain unchanged.
  // Keep query bytes intact (URLSearchParams would re-encode them).
  const url = new URL(base !== undefined ? `${base}${path}` : machineUrl(path), window.location.origin);
  const canonical = canonicalPath(url.pathname + url.search);
  const message = `${timestamp}|${nonce}|${method}|${canonical}`;
  const signature = await hmacSha256Hex(sk, message);
  if (!signature) return null;
  return { timestamp, nonce, signature, deviceId };
}

/** Build HMAC auth headers for an HTTP request. */
export async function getSignedHeaders(
  method: string,
  path: string,
  /** The server it goes to, when not the one this window shows. */
  base?: string,
): Promise<Record<string, string>> {
  await waitForIosTransport();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  // Radio server mode: use Bearer token instead of HMAC
  const radioToken = getRadioToken();
  if (radioToken) {
    headers['Authorization'] = `Bearer ${radioToken}`;
    return headers;
  }

  const sig = await signRequest(method, path, base);
  if (sig) {
    headers['X-Timestamp'] = sig.timestamp;
    headers['X-Nonce'] = sig.nonce;
    headers['X-Signature'] = sig.signature;
    if (sig.deviceId) headers['X-Device-Id'] = sig.deviceId;
  }
  return headers;
}

/** Build auth-only headers (no Content-Type — for FormData uploads). */
async function getAuthOnlyHeaders(
  method: string,
  path: string,
  base?: string,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};

  // Radio server mode: use Bearer token instead of HMAC
  const radioToken = getRadioToken();
  if (radioToken) {
    headers['Authorization'] = `Bearer ${radioToken}`;
    return headers;
  }

  const sig = await signRequest(method, path, base);
  if (sig) {
    headers['X-Timestamp'] = sig.timestamp;
    headers['X-Nonce'] = sig.nonce;
    headers['X-Signature'] = sig.signature;
    if (sig.deviceId) headers['X-Device-Id'] = sig.deviceId;
  }
  return headers;
}

/** Append HMAC signature as query params to a WebSocket URL (async). */
export async function appendHmacToUrl(url: string): Promise<string> {
  await waitForIosTransport();
  url = machineUrl(url);
  // Radio server mode (phone pages): there is no HMAC secret — auth is a
  // session Bearer token. WebSocket connections can't set headers, so the
  // token rides as a `?token=` query param (the radio_server auth middleware
  // accepts either). Only triggers when a radio token is present, so desktop /
  // web HMAC behavior below is untouched.
  const radioToken = getRadioToken();
  if (radioToken) {
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}token=${encodeURIComponent(radioToken)}`;
  }

  const deviceId = sessionStorage.getItem(DEVICE_SIGNING_KEY) && getDeviceId();
  if (deviceId) {
    const parsed = new URL(url, window.location.origin);
    parsed.searchParams.set('device_id', deviceId);
    url = parsed.toString();
  }

  // Extract pathname + query for signing. The signature must cover existing
  // query params (e.g. `?session_id=…`) so a MITM can't swap them.
  let pathWithQuery: string;
  try {
    const parsed = new URL(url, window.location.origin);
    pathWithQuery = parsed.pathname + (parsed.search || '');
  } catch {
    const pathMatch = url.match(/wss?:\/\/[^/]+(\/[^#]*)/);
    pathWithQuery = pathMatch ? pathMatch[1] : '/';
  }

  // ts/nonce/sig are about to be appended; they must NOT contribute to the
  // signature itself. Mirrors the server-side exclude list in auth.rs.
  const canonical = canonicalPath(pathWithQuery, ['ts', 'nonce', 'sig']);

  const sk = getSigningKey();
  if (!sk) return url;
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = generateNonce();
  const message = `${timestamp}|${nonce}|GET|${canonical}`;
  const signature = await hmacSha256Hex(sk, message);
  if (!signature) return url;

  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}ts=${timestamp}&nonce=${nonce}&sig=${signature}`;
}

// ─── Internal helpers ───────────────────────────────────────────────────────

type RequestAuthorization = { deviceId: string | null; masterKey: string | null };
const responseAuthorizations = new WeakMap<Response, RequestAuthorization>();

export async function fetchWithAuthorization(url: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  const deviceId = headers.get('X-Device-Id') ?? (headers.has('X-Signature') ? null : getDeviceId());
  const masterKey = headers.has('X-Signature') && !deviceId ? getSecretKey() : null;
  const response = await fetch(url, init);
  // An unauthenticated or previous-session request must not expire a newer login.
  responseAuthorizations.set(response, headers.has('Authorization') ? { deviceId: null, masterKey: null } : { deviceId, masterKey });
  return response;
}

// Shared error handling for API calls and authentication endpoints.
export async function extractErrorPayload(response: Response): Promise<ErrorPayload> {
  let payload: ErrorPayload = { message: response.statusText };
  let code = response.headers.get('x-grove-auth-error');
  try {
    const text = await response.text();
    if (text) {
      try {
        const json = JSON.parse(text);
        code ??= json.code;
        payload = { message: json.message || json.error || json.detail || text, data: json };
      } catch { payload = { message: text }; }
    }
  } catch { /* Keep the status message if the response body is unavailable. */ }
  const rejectedDevice = response.headers.get('x-grove-device-id');
  const authorization = responseAuthorizations.get(response);
  const currentDevice = authorization?.deviceId && authorization.deviceId === getDeviceId()
    && (!rejectedDevice || rejectedDevice === authorization.deviceId);
  const currentMaster = authorization?.masterKey && authorization.masterKey === getSecretKey() && !rejectedDevice;
  if (response.status === 401 && code === 'AUTH_REVOKED' && !getRadioToken()
    && !isAuthTransitionPending() && (currentDevice || currentMaster)) {
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
  }
  return { ...payload, code: typeof code === 'string' ? code : undefined };
}

export class ApiClient {
  /** `base`: always this server, whichever one the window shows. */
  private readonly fixedBase?: string;
  constructor(fixedBase?: string) { this.fixedBase = fixedBase; }

  private get baseUrl(): string {
    return this.fixedBase ?? getApiBaseUrl();
  }

  async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    const response = await fetchWithAuthorization(`${this.baseUrl}${path}`, {
      method: 'GET',
      headers: await getSignedHeaders('GET', path, this.fixedBase),
      // Grove data is user-specific and changes at any time (MCP writes,
      // other tabs, background sync). We always want the freshest response;
      // never let the browser serve a stale cached copy.
      cache: 'no-store',
      signal,
    });

    if (!response.ok) {
      const payload = await extractErrorPayload(response);
      throw {
        status: response.status,
        message: payload.message,
        data: payload.data,
      } as ApiError;
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('application/json')) {
      throw {
        status: response.status,
        message: path.startsWith('/api/')
          ? 'Expected JSON from the Grove API, but the running backend returned a page. Restart Grove to load the current backend routes.'
          : 'Expected JSON response',
      } as ApiError;
    }

    return response.json();
  }

  async head(path: string): Promise<void> {
    const response = await fetchWithAuthorization(`${this.baseUrl}${path}`, {
      method: 'HEAD',
      headers: await getSignedHeaders('HEAD', path, this.fixedBase),
      cache: 'no-store',
    });

    if (!response.ok) {
      const payload = await extractErrorPayload(response);
      throw {
        status: response.status,
        message: payload.message,
        data: payload.data,
      } as ApiError;
    }
  }

  /**
   * Fetch a text response (assumes UTF-8 encoding).
   * Uses `response.text()` which decodes the body as UTF-8 by default.
   * For binary content, use download URLs instead.
   */
  async getText(path: string): Promise<string> {
    const response = await fetchWithAuthorization(`${this.baseUrl}${path}`, {
      method: 'GET',
      headers: await getSignedHeaders('GET', path, this.fixedBase),
    });

    if (!response.ok) {
      const payload = await extractErrorPayload(response);
      throw {
        status: response.status,
        message: payload.message,
        data: payload.data,
      } as ApiError;
    }

    return response.text();
  }

  /** Fetch binary files with the same authentication as other API requests. */
  async getBlob(path: string, signal?: AbortSignal): Promise<Blob> {
    return (await this.getResponse(path, signal)).blob();
  }

  /** The authenticated response itself, for callers that read its body as it arrives. */
  async getResponse(path: string, signal?: AbortSignal): Promise<Response> {
    const response = await fetchWithAuthorization(`${this.baseUrl}${path}`, {
      method: 'GET',
      headers: await getSignedHeaders('GET', path, this.fixedBase),
      cache: 'no-store',
      signal,
    });
    if (!response.ok) {
      const payload = await extractErrorPayload(response);
      throw { status: response.status, message: payload.message, data: payload.data } as ApiError;
    }
    return response;
  }

  async patch<T, R>(path: string, data: T, signal?: AbortSignal): Promise<R> {
    const response = await fetchWithAuthorization(`${this.baseUrl}${path}`, {
      method: 'PATCH',
      headers: await getSignedHeaders('PATCH', path, this.fixedBase),
      body: JSON.stringify(data),
      signal,
    });

    if (!response.ok) {
      const payload = await extractErrorPayload(response);
      throw {
        status: response.status,
        message: payload.message,
        data: payload.data,
      } as ApiError;
    }

    // 204 No Content / empty body 路径：response.json() 会抛 SyntaxError，
    // callers that declared `Promise<void>` 不需要 body。与 put / delete /
    // post 同样模式：先取 text，empty 则返 undefined，否则 JSON.parse。
    const text = await response.text();
    if (text) return JSON.parse(text) as R;
    return undefined as R;
  }

  async post<T, R>(path: string, data?: T, signal?: AbortSignal): Promise<R> {
    const response = await fetchWithAuthorization(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: await getSignedHeaders('POST', path, this.fixedBase),
      body: data ? JSON.stringify(data) : undefined,
      signal,
    });

    if (!response.ok) {
      const payload = await extractErrorPayload(response);
      throw {
        status: response.status,
        message: payload.message,
        data: payload.data,
      } as ApiError;
    }

    // Handle empty body (e.g. 201/204 responses)
    const text = await response.text();
    if (text) {
      return JSON.parse(text) as R;
    }
    return undefined as R;
  }

  /**
   * POST that returns the raw (signed) Response so the caller can read a
   * streaming body — e.g. the plugin exec NDJSON stream. Throws on non-2xx.
   */
  async postStream<T>(path: string, data?: T): Promise<Response> {
    const response = await fetchWithAuthorization(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: await getSignedHeaders('POST', path, this.fixedBase),
      body: data ? JSON.stringify(data) : undefined,
    });
    if (!response.ok) {
      const payload = await extractErrorPayload(response);
      throw {
        status: response.status,
        message: payload.message,
        data: payload.data,
      } as ApiError;
    }
    return response;
  }

  async postNoContent(path: string): Promise<void> {
    const response = await fetchWithAuthorization(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: await getSignedHeaders('POST', path, this.fixedBase),
    });

    if (!response.ok) {
      const payload = await extractErrorPayload(response);
      throw {
        status: response.status,
        message: payload.message,
        data: payload.data,
      } as ApiError;
    }
  }

  async delete<T = void>(path: string): Promise<T> {
    const response = await fetchWithAuthorization(`${this.baseUrl}${path}`, {
      method: 'DELETE',
      headers: await getSignedHeaders('DELETE', path, this.fixedBase),
    });

    if (!response.ok) {
      const payload = await extractErrorPayload(response);
      throw {
        status: response.status,
        message: payload.message,
        data: payload.data,
      } as ApiError;
    }

    // Try to parse JSON response, return undefined for void type
    const text = await response.text();
    if (text) {
      return JSON.parse(text) as T;
    }
    return undefined as T;
  }

  /**
   * XHR reports upload progress; fetch does not. It is no use where it isn't
   * available or the iOS app's transport is in play: there the upload goes
   * through fetch, without progress.
   */
  private canReportProgress(): boolean {
    const iosTransport = (window as Window & { __GROVE_TRANSPORT_READY__?: boolean }).__GROVE_TRANSPORT_READY__ !== undefined;
    return typeof XMLHttpRequest !== 'undefined' && !iosTransport;
  }

  /** POST JSON, reporting upload progress (0..1) where that is possible. */
  async postWithProgress<T, R>(path: string, data: T, onProgress: (fraction: number) => void, signal?: AbortSignal): Promise<R> {
    if (!this.canReportProgress()) return this.post<T, R>(path, data, signal);
    return this.sendWithProgress<R>(path, await getSignedHeaders('POST', path, this.fixedBase), JSON.stringify(data), onProgress, signal);
  }

  /** POST multipart form data, reporting upload progress (0..1) where that is possible. */
  async postFormDataWithProgress<R>(
    path: string,
    formData: FormData,
    onProgress: (fraction: number) => void,
    signal?: AbortSignal,
  ): Promise<R> {
    if (!this.canReportProgress()) {
      const result = await this.postFormData<R>(path, formData, signal);
      onProgress(1);
      return result;
    }
    return this.sendWithProgress<R>(path, await getAuthOnlyHeaders('POST', path, this.fixedBase), formData, onProgress, signal);
  }

  private async sendWithProgress<R>(
    path: string,
    headers: Record<string, string>,
    body: XMLHttpRequestBodyInit,
    onProgress: (fraction: number) => void,
    signal?: AbortSignal,
  ): Promise<R> {
    signal?.throwIfAborted();
    const deviceId = headers['X-Device-Id'] ?? (headers['X-Signature'] ? null : getDeviceId());
    const masterKey = headers['X-Signature'] && !deviceId ? getSecretKey() : null;
    const xhr = new XMLHttpRequest();
    const done = new Promise<{ status: number; statusText: string; body: string; headers: Headers }>((resolve, reject) => {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) onProgress(Math.min(1, event.loaded / event.total));
      };
      xhr.onload = () => {
        if (xhr.status === 0) { reject(new TypeError('Network request failed')); return; }
        const responseHeaders = new Headers();
        for (const line of xhr.getAllResponseHeaders().trim().split(/[\r\n]+/)) {
          const at = line.indexOf(':');
          if (at > 0) responseHeaders.append(line.slice(0, at).trim(), line.slice(at + 1).trim());
        }
        resolve({ status: xhr.status, statusText: xhr.statusText, body: xhr.responseText, headers: responseHeaders });
      };
      xhr.onerror = () => reject(new TypeError('Network request failed'));
      xhr.onabort = () => reject(new DOMException('The upload was aborted.', 'AbortError'));
    });
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.open('POST', `${this.baseUrl}${path}`);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.send(body);
    const result = await done;
    if (result.status < 200 || result.status >= 300) {
      const response = new Response(result.body, { status: result.status, statusText: result.statusText, headers: result.headers });
      responseAuthorizations.set(response, headers['Authorization'] ? { deviceId: null, masterKey: null } : { deviceId, masterKey });
      const payload = await extractErrorPayload(response);
      throw { status: result.status, message: payload.message, data: payload.data } as ApiError;
    }
    onProgress(1);
    return (result.body ? JSON.parse(result.body) : undefined) as R;
  }

  async postFormData<R>(path: string, formData: FormData, signal?: AbortSignal): Promise<R> {
    const response = await fetchWithAuthorization(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: await getAuthOnlyHeaders('POST', path, this.fixedBase),
      body: formData,
      signal,
    });

    if (!response.ok) {
      const payload = await extractErrorPayload(response);
      throw {
        status: response.status,
        message: payload.message,
        data: payload.data,
      } as ApiError;
    }

    return response.json();
  }

  /**
   * POST raw binary data (e.g. a PNG blob) with auth headers and an explicit
   * Content-Type. Returns `true` on 2xx, `false` on 409 (treat-as-stale).
   * Throws on other non-2xx responses.
   */
  async postBinary(
    path: string,
    body: Blob | ArrayBuffer,
    contentType: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const headers = await getAuthOnlyHeaders('POST', path, this.fixedBase);
    headers['Content-Type'] = contentType;
    const response = await fetchWithAuthorization(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers,
      body,
      signal,
    });
    if (response.ok) return true;
    if (response.status === 409) return false;
    const payload = await extractErrorPayload(response);
    throw {
      status: response.status,
      message: payload.message,
      data: payload.data,
    } as ApiError;
  }

  /**
   * PUT with `keepalive: true` — survives page unload so we can flush
   * in-flight debounced saves. Browser caps the body at ~64 KB; callers that
   * might exceed this should fall back to regular `put`. No-response callers
   * only.
   */
  async putKeepalive<T>(path: string, data: T): Promise<void> {
    const response = await fetchWithAuthorization(`${this.baseUrl}${path}`, {
      method: 'PUT',
      headers: await getSignedHeaders('PUT', path, this.fixedBase),
      body: JSON.stringify(data),
      keepalive: true,
    });
    if (!response.ok) {
      const payload = await extractErrorPayload(response);
      throw {
        status: response.status,
        message: payload.message,
        data: payload.data,
      } as ApiError;
    }
  }

  async put<T, R>(path: string, data: T): Promise<R> {
    const response = await fetchWithAuthorization(`${this.baseUrl}${path}`, {
      method: 'PUT',
      headers: await getSignedHeaders('PUT', path, this.fixedBase),
      body: JSON.stringify(data),
    });

    if (!response.ok) {
      const payload = await extractErrorPayload(response);
      throw {
        status: response.status,
        message: payload.message,
        data: payload.data,
      } as ApiError;
    }

    // Handle 204 No Content (empty body)
    const text = await response.text();
    if (text) {
      return JSON.parse(text) as R;
    }
    return undefined as R;
  }
}

// Default client instance
export const apiClient = new ApiClient();

/** WebSocket host for `apiAt(base)`'s server. */
export const apiHostAt = (base?: string | null) => (base === null || base === undefined ? getApiHost() : getApiHost(base));

const fixedClients = new Map<string, ApiClient>();
/** The client for one server; null or undefined for the one this window shows. */
export function apiAt(base?: string | null): ApiClient {
  if (base === null || base === undefined) return apiClient;
  let client = fixedClients.get(base);
  if (!client) { client = new ApiClient(base); fixedClients.set(base, client); }
  return client;
}

/// Get the API host for WebSocket connections.
/// Priority: __GROVE_API_BASE__ > VITE_API_URL > window.location.host
export function getApiHost(base: string | null = machineBase): string {
  // With its path: a machine reached through this server sits under one.
  if (base) {
    const url = new URL(base, window.location.origin);
    return `${url.host}${url.pathname.replace(/\/$/, '')}`;
  }
  // Remote mode: injected by grove web --remote-url
  const remoteBase = (typeof window !== 'undefined' && (window as unknown as Record<string, unknown>).__GROVE_API_BASE__) as string | undefined;
  if (remoteBase) {
    try {
      const url = new URL(remoteBase);
      return url.host;
    } catch {
      // fallback
    }
  }
  const envUrl = import.meta.env.VITE_API_URL;
  if (envUrl) {
    try {
      const url = new URL(envUrl, window.location.origin);
      return url.host;
    } catch {
      // fallback
    }
  }
  return window.location.host;
}
