const API_BASE = (window.__CIVICPULSE_CONFIG__?.API_BASE || '').replace(/\/$/, '');

export function getApiBase() {
  return API_BASE;
}

export function resolveAssetUrl(path) {
  if (!path) return '';
  if (/^https?:\/\//i.test(path)) return path;
  return `${API_BASE}${path.startsWith('/') ? '' : '/'}${path}`;
}

export class ApiError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let csrfToken = '';
let refreshPromise = null;
const inflightGets = new Map();

function readCookie(name) {
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : '';
}

export function setCsrfToken(token) {
  if (token) csrfToken = token;
}

export function getCsrfToken() {
  return csrfToken || readCookie('cp_csrf') || '';
}

async function ensureCsrfToken() {
  const existing = getCsrfToken();
  if (existing) return existing;
  try {
    const res = await fetch(`${API_BASE}/api/v1/auth/csrf`, { credentials: 'include' });
    if (res.ok) {
      const data = await res.json();
      if (data?.csrfToken) {
        csrfToken = data.csrfToken;
        return csrfToken;
      }
    }
  } catch {
    // Ignore network error here; main request will surface it
  }
  return getCsrfToken();
}

async function tryRefreshSession() {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      const token = await ensureCsrfToken();
      const res = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: token ? { 'X-CSRF-Token': token } : {},
      });
      if (!res.ok) return false;
      const data = await res.json().catch(() => null);
      if (data?.csrfToken) setCsrfToken(data.csrfToken);
      return true;
    })().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

async function parseErrorResponse(res) {
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    // Non-JSON error body
  }
  const err = payload?.error;
  const msg =
    err?.message ||
    (res.status === 401
      ? 'Your session has expired. Please sign in again.'
      : res.status === 403
        ? 'You do not have permission to perform this action.'
        : res.status === 404
          ? 'The requested resource was not found.'
          : res.status >= 500
            ? 'Server error occurred. Please try again shortly.'
            : `Request failed (${res.status})`);
  return new ApiError(res.status, err?.code || `HTTP_${res.status}`, msg, err?.details || null);
}

export async function apiRequest(path, options = {}) {
  const { method = 'GET', body, headers = {}, retryOn401 = true } = options;
  const upperMethod = method.toUpperCase();
  const url = `${API_BASE}/api/v1${path.startsWith('/') ? '' : '/'}${path}`;

  const exec = async () => {
    const reqHeaders = { ...headers };
    let reqBody = body;

    if (body && !(body instanceof FormData) && typeof body === 'object') {
      reqHeaders['Content-Type'] = 'application/json';
      reqBody = JSON.stringify(body);
    }

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(upperMethod)) {
      const token = getCsrfToken() || (await ensureCsrfToken());
      if (token) reqHeaders['X-CSRF-Token'] = token;
    }

    let res;
    try {
      res = await fetch(url, {
        method: upperMethod,
        credentials: 'include',
        headers: reqHeaders,
        body: reqBody,
      });
    } catch {
      throw new ApiError(0, 'NETWORK_ERROR', 'Network error: unable to reach the CivicPulse server.');
    }

    if (
      res.status === 401 &&
      retryOn401 &&
      !path.startsWith('/auth/login') &&
      !path.startsWith('/auth/register') &&
      !path.startsWith('/auth/refresh')
    ) {
      const refreshed = await tryRefreshSession();
      if (refreshed) {
        return apiRequest(path, { ...options, retryOn401: false });
      }
    }

    if (!res.ok) {
      throw await parseErrorResponse(res);
    }

    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (data?.csrfToken) setCsrfToken(data.csrfToken);
    return data;
  };

  if (upperMethod === 'GET') {
    if (inflightGets.has(url)) {
      return inflightGets.get(url);
    }
    const p = exec().finally(() => inflightGets.delete(url));
    inflightGets.set(url, p);
    return p;
  }

  return exec();
}

export async function downloadExport(path, fallbackFilename) {
  const url = `${API_BASE}/api/v1${path.startsWith('/') ? '' : '/'}${path}`;
  let res;
  try {
    res = await fetch(url, { method: 'GET', credentials: 'include' });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Network error while downloading file.');
  }

  if (res.status === 401) {
    const refreshed = await tryRefreshSession();
    if (refreshed) {
      res = await fetch(url, { method: 'GET', credentials: 'include' });
    }
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  const blob = await res.blob();
  const disp = res.headers.get('content-disposition') || '';
  const match = disp.match(/filename="?([^";]+)"?/i);
  const filename = match ? match[1] : fallbackFilename;

  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
}
