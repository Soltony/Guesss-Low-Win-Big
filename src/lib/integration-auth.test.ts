import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SIGNATURE_TOLERANCE_SECONDS,
  authenticatePartner,
  computeSignature,
  ipAllowed,
  partnerStatuses,
  verifySignature,
} from './integration-auth';
import { resetSecretCache } from './secrets';

const KEY = 'core-banking-test-key-0123456789abcdef';
const SECRET = 'core-banking-signing-secret-0123456789abcdef';
const NOW_MS = Date.UTC(2026, 11, 17, 10, 0, 0);
const NOW_S = String(Math.floor(NOW_MS / 1000));
const BODY = '{"transactionRef":"TX-1","phoneNumber":"251911000000","amount":6000}';

const VARS = [
  'CORE_BANKING_API_KEY',
  'CORE_BANKING_SIGNING_SECRET',
  'CORE_BANKING_ALLOWED_IPS',
  'REFERRAL_APP_API_KEY',
  'REFERRAL_APP_SIGNING_SECRET',
  'REFERRAL_APP_ALLOWED_IPS',
];
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(VARS.map((name) => [name, process.env[name]]));
  for (const name of VARS) delete process.env[name];
  resetSecretCache();
});

afterEach(() => {
  for (const name of VARS) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  resetSecretCache();
});

const headers = (values: Record<string, string>) => new Headers(values);

describe('verifySignature', () => {
  const signature = computeSignature(SECRET, NOW_S, BODY);

  it('accepts the HMAC of "<timestamp>.<body>", bare or sha256= prefixed', () => {
    expect(verifySignature({ secret: SECRET, timestamp: NOW_S, signature, rawBody: BODY, nowMs: NOW_MS })).toEqual({ ok: true });
    expect(
      verifySignature({ secret: SECRET, timestamp: NOW_S, signature: `sha256=${signature.toUpperCase()}`, rawBody: BODY, nowMs: NOW_MS })
    ).toEqual({ ok: true });
  });

  it('rejects a body altered after signing', () => {
    expect(
      verifySignature({ secret: SECRET, timestamp: NOW_S, signature, rawBody: BODY.replace('6000', '60000'), nowMs: NOW_MS })
    ).toEqual({ ok: false, reason: 'MISMATCH' });
  });

  it('rejects a missing, malformed or stale timestamp', () => {
    expect(verifySignature({ secret: SECRET, timestamp: null, signature, rawBody: BODY, nowMs: NOW_MS })).toEqual({ ok: false, reason: 'MISSING' });
    expect(
      verifySignature({ secret: SECRET, timestamp: '2026-12-17T10:00:00Z', signature, rawBody: BODY, nowMs: NOW_MS })
    ).toEqual({ ok: false, reason: 'BAD_TIMESTAMP' });

    const old = String(Number(NOW_S) - SIGNATURE_TOLERANCE_SECONDS - 1);
    expect(
      verifySignature({ secret: SECRET, timestamp: old, signature: computeSignature(SECRET, old, BODY), rawBody: BODY, nowMs: NOW_MS })
    ).toEqual({ ok: false, reason: 'STALE' });
  });

  it('accepts a timestamp just inside the tolerance', () => {
    const edge = String(Number(NOW_S) - SIGNATURE_TOLERANCE_SECONDS);
    expect(
      verifySignature({ secret: SECRET, timestamp: edge, signature: computeSignature(SECRET, edge, BODY), rawBody: BODY, nowMs: NOW_MS })
    ).toEqual({ ok: true });
  });
});

describe('ipAllowed', () => {
  it('matches exact addresses and IPv4 ranges', () => {
    expect(ipAllowed('10.0.0.7', ['10.0.0.7'])).toBe(true);
    expect(ipAllowed('10.0.0.8', ['10.0.0.7'])).toBe(false);
    expect(ipAllowed('196.188.4.20', ['196.188.0.0/16'])).toBe(true);
    expect(ipAllowed('196.189.4.20', ['196.188.0.0/16'])).toBe(false);
    expect(ipAllowed('192.168.1.130', ['192.168.1.128/25'])).toBe(true);
    expect(ipAllowed('192.168.1.127', ['192.168.1.128/25'])).toBe(false);
  });

  it('compares an IPv4-mapped IPv6 caller as IPv4', () => {
    expect(ipAllowed('::ffff:10.0.0.7', ['10.0.0.7'])).toBe(true);
  });

  it('never matches on a malformed entry', () => {
    expect(ipAllowed('10.0.0.7', ['10.0.0.0/33'])).toBe(false);
    expect(ipAllowed('10.0.0.7', ['not-an-ip/8'])).toBe(false);
    expect(ipAllowed('10.0.0.7', [''])).toBe(false);
  });
});

describe('authenticatePartner', () => {
  it('refuses everything while the partner has no API key configured', () => {
    const result = authenticatePartner('CORE_BANKING', headers({ 'x-api-key': KEY }), BODY, '10.0.0.7', NOW_MS);
    expect(result).toMatchObject({ ok: false, status: 503 });
  });

  it('treats a key shorter than the minimum as not configured', () => {
    process.env.CORE_BANKING_API_KEY = 'too-short';
    const result = authenticatePartner('CORE_BANKING', headers({ 'x-api-key': 'too-short' }), BODY, null, NOW_MS);
    expect(result).toMatchObject({ ok: false, status: 503 });
  });

  it('accepts the right key, as X-Api-Key or a bearer token', () => {
    process.env.CORE_BANKING_API_KEY = KEY;
    expect(authenticatePartner('CORE_BANKING', headers({ 'x-api-key': KEY }), BODY, null, NOW_MS)).toEqual({ ok: true, signed: false });
    expect(
      authenticatePartner('CORE_BANKING', headers({ authorization: `Bearer ${KEY}` }), BODY, null, NOW_MS)
    ).toEqual({ ok: true, signed: false });
  });

  it('rejects a wrong or missing key with 401', () => {
    process.env.CORE_BANKING_API_KEY = KEY;
    expect(authenticatePartner('CORE_BANKING', headers({ 'x-api-key': `${KEY}x` }), BODY, null, NOW_MS)).toMatchObject({ ok: false, status: 401 });
    expect(authenticatePartner('CORE_BANKING', headers({}), BODY, null, NOW_MS)).toMatchObject({ ok: false, status: 401 });
  });

  it("does not accept one partner's key for the other", () => {
    process.env.CORE_BANKING_API_KEY = KEY;
    process.env.REFERRAL_APP_API_KEY = 'referral-app-test-key-0123456789abcdef';
    expect(authenticatePartner('REFERRAL_APP', headers({ 'x-api-key': KEY }), BODY, null, NOW_MS)).toMatchObject({ ok: false, status: 401 });
  });

  it('requires a valid signature once a signing secret is configured', () => {
    process.env.CORE_BANKING_API_KEY = KEY;
    process.env.CORE_BANKING_SIGNING_SECRET = SECRET;

    expect(authenticatePartner('CORE_BANKING', headers({ 'x-api-key': KEY }), BODY, null, NOW_MS)).toMatchObject({
      ok: false,
      status: 401,
      reason: 'Signature MISSING',
    });

    const signed = headers({
      'x-api-key': KEY,
      'x-timestamp': NOW_S,
      'x-signature': computeSignature(SECRET, NOW_S, BODY),
    });
    expect(authenticatePartner('CORE_BANKING', signed, BODY, null, NOW_MS)).toEqual({ ok: true, signed: true });
    expect(authenticatePartner('CORE_BANKING', signed, `${BODY} `, null, NOW_MS)).toMatchObject({ ok: false, status: 401 });
  });

  it('enforces the allowlist, and fails closed when the caller address is unknown', () => {
    process.env.CORE_BANKING_API_KEY = KEY;
    process.env.CORE_BANKING_ALLOWED_IPS = '10.0.0.0/24, 172.16.5.9';
    const key = headers({ 'x-api-key': KEY });

    expect(authenticatePartner('CORE_BANKING', key, BODY, '10.0.0.42', NOW_MS)).toEqual({ ok: true, signed: false });
    expect(authenticatePartner('CORE_BANKING', key, BODY, '172.16.5.9', NOW_MS)).toEqual({ ok: true, signed: false });
    expect(authenticatePartner('CORE_BANKING', key, BODY, '10.0.1.42', NOW_MS)).toMatchObject({ ok: false, status: 403 });
    expect(authenticatePartner('CORE_BANKING', key, BODY, null, NOW_MS)).toMatchObject({ ok: false, status: 403 });
  });
});

describe('partnerStatuses', () => {
  it('reports what is configured without revealing it', () => {
    process.env.CORE_BANKING_API_KEY = KEY;
    process.env.CORE_BANKING_SIGNING_SECRET = SECRET;
    process.env.CORE_BANKING_ALLOWED_IPS = '10.0.0.0/24,10.0.1.0/24';

    const [core, referral] = partnerStatuses();
    expect(core).toMatchObject({ partner: 'CORE_BANKING', enabled: true, signingRequired: true, allowlistEntries: 2 });
    expect(referral).toMatchObject({ partner: 'REFERRAL_APP', enabled: false, signingRequired: false, allowlistEntries: 0 });
    expect(JSON.stringify(core)).not.toContain(KEY);
    expect(JSON.stringify(core)).not.toContain(SECRET);
  });
});
