export const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

export function notifyAuthChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('fairdrop-auth-changed'));
  }
}

/**
 * Error thrown by apiFetch for any non-2xx response.
 * `code` is the API's machine-readable `error` field (e.g. NOT_QUALIFIED, QR_EXPIRED) so the UI can map it
 * to a friendly message and a next step; `message` keeps the server's human text for fallback.
 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly body: Record<string, unknown>;

  constructor(status: number, code: string, message: string, body: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}

/** True when the endpoint is simply not there yet (older API build): callers hide the section. */
export function isMissingEndpoint(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.status === 405) && (e.code === 'HTTP_404' || e.code === 'NOT_FOUND' || e.code === 'HTTP_405' || e.code === 'Not Found');
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { message: text || `HTTP ${res.status}` };
  }

  if (!res.ok) {
    const code = typeof data?.error === 'string' && data.error ? data.error : `HTTP_${res.status}`;
    const message = (typeof data?.message === 'string' && data.message) || code;
    throw new ApiError(res.status, code, message, data && typeof data === 'object' ? data : {});
  }
  return data as T;
}
