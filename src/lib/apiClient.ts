/**
 * In-memory authenticated API client for Soilwise backend endpoints.
 * Keeps ephemeral session tokens strictly in JS memory (never localStorage or sessionStorage)
 * and automatically attaches Authorization: Bearer + same-origin verification headers.
 */
let cachedSessionToken: string | null = null;
let cachedTokenExpiresAt = 0;
let pendingTokenPromise: Promise<string> | null = null;

async function fetchFreshClientToken(): Promise<string> {
  if (pendingTokenPromise) {
    return pendingTokenPromise;
  }

  pendingTokenPromise = (async () => {
    const resp = await fetch('/api/auth/session-token', {
      method: 'GET',
      headers: {
        'X-Requested-With': 'Soilwise',
      },
      credentials: 'same-origin',
    });

    if (!resp.ok) {
      throw new Error('Unable to initialize secure API session.');
    }

    const data = (await resp.json().catch(() => ({}))) as {
      token?: string;
      expiresInSeconds?: number;
    };

    if (!data.token) {
      throw new Error('Secure API session token unavailable.');
    }

    const ttlMs = Math.max(60_000, ((data.expiresInSeconds ?? 900) - 30) * 1000);
    cachedSessionToken = data.token;
    cachedTokenExpiresAt = Date.now() + ttlMs;
    return data.token;
  })().finally(() => {
    pendingTokenPromise = null;
  });

  return pendingTokenPromise;
}

async function getValidClientToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedSessionToken && Date.now() < cachedTokenExpiresAt) {
    return cachedSessionToken;
  }
  return fetchFreshClientToken();
}

export function clearInMemoryApiToken(): void {
  cachedSessionToken = null;
  cachedTokenExpiresAt = 0;
}

export async function secureApiFetch(
  input: string,
  init: RequestInit = {},
): Promise<Response> {
  const token = await getValidClientToken(false);
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  headers.set('X-Requested-With', 'Soilwise');

  const firstResp = await fetch(input, {
    ...init,
    headers,
    credentials: 'same-origin',
  });

  if (firstResp.status === 401) {
    const refreshedToken = await getValidClientToken(true);
    const retryHeaders = new Headers(init.headers);
    retryHeaders.set('Authorization', `Bearer ${refreshedToken}`);
    retryHeaders.set('X-Requested-With', 'Soilwise');
    return fetch(input, {
      ...init,
      headers: retryHeaders,
      credentials: 'same-origin',
    });
  }

  return firstResp;
}
