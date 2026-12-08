import crypto from 'crypto';
import net from 'net';

/**
 * Checks whether an IP address belongs to loopback, private, link-local, CGNAT,
 * multicast, or unspecified address ranges (used to block SSRF / DNS rebinding).
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or ::ffff:169.254.169.254
  if (ip.startsWith('::ffff:')) {
    const mappedV4 = ip.slice('::ffff:'.length);
    if (net.isIPv4(mappedV4)) {
      return isPrivateOrReservedIp(mappedV4);
    }
    return true;
  }

  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8 private
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
    if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24 IETF protocol
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (net.isIPv6(ip)) {
    const clean = ip.split('%')[0]!;
    if (clean === '::' || clean === '::1') return true; // unspecified / loopback
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // fc00::/7 ULA private
    if (
      clean.startsWith('fe8') ||
      clean.startsWith('fe9') ||
      clean.startsWith('fea') ||
      clean.startsWith('feb')
    ) {
      return true; // fe80::/10 link-local
    }
    if (clean.startsWith('ff')) return true; // ff00::/8 multicast
    return false;
  }

  return true;
}

export function resolveSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }
  return crypto.randomBytes(32).toString('hex');
}

export function signSessionToken(secret: string, ttlSeconds = 900): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: 'soilwise-client',
    iat: now,
    exp: now + ttlSeconds,
    jti: crypto.randomBytes(8).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token: string, secret: string): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) return false;

  const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  const providedBuf = Buffer.from(providedSig);
  const expectedBuf = Buffer.from(expectedSig);
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return false;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      sub?: string;
      exp?: number;
    };
    const now = Math.floor(Date.now() / 1000);
    return decoded.sub === 'soilwise-client' && typeof decoded.exp === 'number' && decoded.exp > now;
  } catch {
    return false;
  }
}

export function extractBearerToken(authHeader?: string | string[]): string | null {
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!raw || typeof raw !== 'string') return null;
  const match = raw.match(/^Bearer\s+([^\s]+)$/i);
  return match ? match[1] : null;
}

function collectExpectedHosts(headers: {
  host?: string | string[];
  'x-forwarded-host'?: string | string[];
}): Set<string> {
  const hosts = new Set<string>();
  const rawForwardedHost = Array.isArray(headers['x-forwarded-host'])
    ? headers['x-forwarded-host'][0]
    : headers['x-forwarded-host'];
  const rawHost = Array.isArray(headers.host) ? headers.host[0] : headers.host;

  for (const candidate of [rawForwardedHost?.split(',')[0], rawHost]) {
    const clean = candidate?.trim().toLowerCase();
    if (clean) hosts.add(clean);
  }

  const appUrl = process.env.APP_URL?.trim();
  if (appUrl) {
    try {
      hosts.add(new URL(appUrl).host.toLowerCase());
    } catch {
      // Ignore malformed APP_URL
    }
  }

  return hosts;
}

export function isSameOriginHeaders(
  headers: {
    origin?: string | string[];
    referer?: string | string[];
    host?: string | string[];
    'x-forwarded-host'?: string | string[];
    'sec-fetch-site'?: string | string[];
    'x-requested-with'?: string | string[];
  },
): boolean {
  const expectedHosts = collectExpectedHosts(headers);
  if (expectedHosts.size === 0) {
    return false;
  }

  const rawOrigin = Array.isArray(headers.origin) ? headers.origin[0] : headers.origin;
  if (rawOrigin) {
    try {
      const originUrl = new URL(rawOrigin);
      return expectedHosts.has(originUrl.host.toLowerCase());
    } catch {
      return false;
    }
  }

  const rawReferer = Array.isArray(headers.referer) ? headers.referer[0] : headers.referer;
  if (rawReferer) {
    try {
      const refUrl = new URL(rawReferer);
      return expectedHosts.has(refUrl.host.toLowerCase());
    } catch {
      return false;
    }
  }

  const secFetchSite = Array.isArray(headers['sec-fetch-site'])
    ? headers['sec-fetch-site'][0]
    : headers['sec-fetch-site'];
  const xRequestedWith = Array.isArray(headers['x-requested-with'])
    ? headers['x-requested-with'][0]
    : headers['x-requested-with'];

  return (
    xRequestedWith === 'Soilwise' &&
    (!secFetchSite || secFetchSite === 'same-origin' || secFetchSite === 'none')
  );
}
