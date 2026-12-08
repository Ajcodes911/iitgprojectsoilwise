import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedGoogleMapsUrl } from '../geoAnalysis';
import { maskEmail, toSafeHttpUrl } from '../validation';
import {
  extractBearerToken,
  isPrivateOrReservedIp,
  isSameOriginHeaders,
  signSessionToken,
  verifySessionToken,
} from '../serverSecurity';

test('isPrivateOrReservedIp blocks loopback, cloud metadata, and private IPv4/IPv6 ranges', () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.12'), true);
  assert.equal(isPrivateOrReservedIp('172.16.5.4'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.1'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('100.64.0.1'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('fe80::1'), true);
  assert.equal(isPrivateOrReservedIp('fc00::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:169.254.169.254'), true);

  // Public Google / DNS IPs remain allowed
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);
  assert.equal(isPrivateOrReservedIp('142.250.190.78'), false);
  assert.equal(isPrivateOrReservedIp('2606:4700:4700::1111'), false);
});

test('isAllowedGoogleMapsUrl rejects embedded credentials, custom ports, and unapproved domains', () => {
  assert.ok(isAllowedGoogleMapsUrl('https://maps.app.goo.gl/abc123'));
  assert.ok(isAllowedGoogleMapsUrl('https://www.google.com/maps/place/Pune'));
  assert.equal(isAllowedGoogleMapsUrl('https://user:pass@maps.app.goo.gl/abc123'), null);
  assert.equal(isAllowedGoogleMapsUrl('https://maps.app.goo.gl:8443/abc123'), null);
  assert.equal(isAllowedGoogleMapsUrl('http://maps.app.goo.gl/abc123'), null);
  assert.equal(isAllowedGoogleMapsUrl('https://169.254.169.254/latest/meta-data/'), null);
});

test('toSafeHttpUrl blocks javascript:, data:, vbscript:, and credentialed URLs', () => {
  assert.equal(toSafeHttpUrl('https://icar.org.in/crop-guide'), 'https://icar.org.in/crop-guide');
  assert.equal(toSafeHttpUrl('http://fao.org/soil'), 'http://fao.org/soil');
  assert.equal(toSafeHttpUrl('javascript:alert(1)'), undefined);
  assert.equal(toSafeHttpUrl('data:text/html,<script>alert(1)</script>'), undefined);
  assert.equal(toSafeHttpUrl('vbscript:msgbox(1)'), undefined);
  assert.equal(toSafeHttpUrl('https://user:secret@example.com/path'), undefined);
});

test('maskEmail redacts personal email prefixes while keeping minimal hint', () => {
  assert.equal(maskEmail('farmer.john@gmail.com'), 'fa***@gmail.com');
  assert.equal(maskEmail('a@b.com'), 'a***@b.com');
  assert.equal(maskEmail(''), '');
  assert.equal(maskEmail('invalid'), '');
});

test('HMAC session tokens verify cleanly and reject tampered or expired tokens', () => {
  const secret = 'test-secret-0123456789abcdef0123456789abcdef';
  const token = signSessionToken(secret, 300);
  assert.equal(verifySessionToken(token, secret), true);
  assert.equal(verifySessionToken(token, 'wrong-secret-0123456789abcdef'), false);

  const [payload, sig] = token.split('.');
  const tampered = `${payload}a.${sig}`;
  assert.equal(verifySessionToken(tampered, secret), false);

  const expired = signSessionToken(secret, -10);
  assert.equal(verifySessionToken(expired, secret), false);

  assert.equal(extractBearerToken(`Bearer ${token}`), token);
  assert.equal(extractBearerToken('Basic abc123'), null);
});

test('isSameOriginHeaders allows same-origin requests and blocks cross-origin requests', () => {
  assert.equal(
    isSameOriginHeaders({
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
    }),
    true,
  );
  assert.equal(
    isSameOriginHeaders({
      host: 'localhost:3000',
      origin: 'https://attacker.example',
    }),
    false,
  );
  assert.equal(
    isSameOriginHeaders({
      host: 'app.soilwise.example',
      'x-forwarded-host': 'app.soilwise.example',
      referer: 'https://app.soilwise.example/dashboard',
    }),
    true,
  );
  assert.equal(
    isSameOriginHeaders({
      host: 'app.soilwise.example',
    }),
    false,
  );

  assert.equal(
    isSameOriginHeaders({
      host: 'app.soilwise.example',
      'x-requested-with': 'Soilwise',
    }),
    true,
  );
  assert.equal(
    isSameOriginHeaders({
      host: 'app.soilwise.example',
      'sec-fetch-site': 'cross-site',
      'x-requested-with': 'Soilwise',
    }),
    false,
  );

  const prevAppUrl = process.env.APP_URL;
  process.env.APP_URL = 'https://soilwise.example.com';
  try {
    assert.equal(
      isSameOriginHeaders({
        host: '127.0.0.1:3000',
        origin: 'https://soilwise.example.com',
      }),
      true,
    );
  } finally {
    if (prevAppUrl === undefined) {
      delete process.env.APP_URL;
    } else {
      process.env.APP_URL = prevAppUrl;
    }
  }
});
