/**
 * Authentication for the partner endpoints under /api/integrations.
 *
 * Core banking and the referral app call us server to server, so the browser
 * protections the rest of the app leans on — a session cookie, a same-origin
 * check — mean nothing here. Each partner gets its own credentials instead,
 * from the environment, so one partner's key can be rotated or revoked without
 * touching the other:
 *
 *   1. An API key, always required, sent as `X-Api-Key` (or `Authorization:
 *      Bearer …`). Without one configured the endpoint refuses everything.
 *   2. A request signature, required as soon as a signing secret is configured:
 *      `X-Signature` = hex HMAC-SHA256 of `<X-Timestamp>.<raw body>`. It proves
 *      the body was not altered in transit, and the timestamp — rejected when
 *      more than five minutes off — means a captured request cannot be replayed
 *      later. Recommended for production; optional so a partner can integrate
 *      with the key alone first.
 *   3. An IP allowlist, enforced when configured. It needs `TRUST_PROXY=true`
 *      behind a proxy that sets `X-Forwarded-For`, because that is the only
 *      address the app can see; with the allowlist set and no trustworthy
 *      address, the request is refused rather than waved through.
 *
 * Replays inside the five-minute window are harmless on top of all that: every
 * event is idempotent on the partner's own reference.
 */

import { createHmac } from 'node:crypto';
import { SecretConfigurationError, optionalSecret, secretsMatch } from './secrets';
import type { EarningPartner } from './earned-rules';

interface PartnerEnv {
  label: string;
  apiKey: string;
  signingSecret: string;
  allowedIps: string;
}

export const PARTNER_ENV: Record<EarningPartner, PartnerEnv> = {
  CORE_BANKING: {
    label: 'Core banking',
    apiKey: 'CORE_BANKING_API_KEY',
    signingSecret: 'CORE_BANKING_SIGNING_SECRET',
    allowedIps: 'CORE_BANKING_ALLOWED_IPS',
  },
  REFERRAL_APP: {
    label: 'Referral app',
    apiKey: 'REFERRAL_APP_API_KEY',
    signingSecret: 'REFERRAL_APP_SIGNING_SECRET',
    allowedIps: 'REFERRAL_APP_ALLOWED_IPS',
  },
};

/** How far a request's timestamp may drift from our clock, either way. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

/** Shortest key or secret accepted — long enough that guessing is not a strategy. */
const MIN_CREDENTIAL_LENGTH = 24;

/** `sha256=…` or the bare hex, as partners variously send it. */
function bareSignature(value: string): string {
  return value.trim().replace(/^sha256=/i, '').toLowerCase();
}

/** The signature a partner must send for this body at this timestamp. */
export function computeSignature(secret: string, timestamp: string, rawBody: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex');
}

export type SignatureVerdict =
  | { ok: true }
  | { ok: false; reason: 'MISSING' | 'BAD_TIMESTAMP' | 'STALE' | 'MISMATCH' };

export function verifySignature(input: {
  secret: string;
  timestamp: string | null;
  signature: string | null;
  rawBody: string;
  nowMs?: number;
}): SignatureVerdict {
  if (!input.signature || !input.timestamp) return { ok: false, reason: 'MISSING' };

  const timestamp = input.timestamp.trim();
  if (!/^\d{9,11}$/.test(timestamp)) return { ok: false, reason: 'BAD_TIMESTAMP' };

  const skew = Math.abs((input.nowMs ?? Date.now()) / 1000 - Number(timestamp));
  if (skew > SIGNATURE_TOLERANCE_SECONDS) return { ok: false, reason: 'STALE' };

  const expected = computeSignature(input.secret, timestamp, input.rawBody);
  return secretsMatch(expected, bareSignature(input.signature))
    ? { ok: true }
    : { ok: false, reason: 'MISMATCH' };
}

// --------------------------------------
// IP ALLOWLIST
// --------------------------------------

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

/** `::ffff:10.0.0.7` is how an IPv4 caller often arrives; compare it as `10.0.0.7`. */
function normalizeIp(ip: string): string {
  const trimmed = ip.trim().toLowerCase();
  return trimmed.startsWith('::ffff:') && trimmed.includes('.') ? trimmed.slice(7) : trimmed;
}

/**
 * Whether `ip` is on the list. Entries are exact addresses or IPv4 CIDR ranges
 * (`196.188.0.0/16`), comma-separated.
 */
export function ipAllowed(ip: string, allowlist: string[]): boolean {
  const address = normalizeIp(ip);
  const asInt = ipv4ToInt(address);

  return allowlist.some((rawEntry) => {
    const entry = normalizeIp(rawEntry);
    if (!entry) return false;
    if (!entry.includes('/')) return entry === address;

    const [base, bitsText] = entry.split('/');
    const bits = Number(bitsText);
    const baseInt = ipv4ToInt(base);
    if (asInt === null || baseInt === null || !Number.isInteger(bits) || bits < 0 || bits > 32) {
      return false;
    }
    if (bits === 0) return true;
    const size = 2 ** (32 - bits);
    return Math.floor(asInt / size) === Math.floor(baseInt / size);
  });
}

function readAllowlist(name: string): string[] {
  return (process.env[name] || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

// --------------------------------------
// THE CHECK
// --------------------------------------

export type PartnerAuthResult =
  | { ok: true; signed: boolean }
  | { ok: false; status: number; error: string; reason: string };

function readCredential(name: string): string | null {
  try {
    return optionalSecret(name, { minLength: MIN_CREDENTIAL_LENGTH });
  } catch (error) {
    if (error instanceof SecretConfigurationError) {
      console.error(`[integrations] ${name} is misconfigured: ${error.message}`);
      return null;
    }
    throw error;
  }
}

function presentedKey(headers: Headers): string | null {
  const direct = headers.get('x-api-key');
  if (direct) return direct.trim();
  const auth = headers.get('authorization');
  if (auth && /^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, '').trim();
  return null;
}

/**
 * Decides whether a request really comes from `partner`. Fails closed at every
 * step: an unconfigured key, an allowlist with no trustworthy address to check
 * and a configured secret with no signature all refuse the request.
 */
export function authenticatePartner(
  partner: EarningPartner,
  headers: Headers,
  rawBody: string,
  ipAddress: string | null,
  nowMs: number = Date.now()
): PartnerAuthResult {
  const env = PARTNER_ENV[partner];

  const apiKey = readCredential(env.apiKey);
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      error: 'This integration is not enabled.',
      reason: `${env.apiKey} is not configured`,
    };
  }

  if (!secretsMatch(apiKey, presentedKey(headers))) {
    return { ok: false, status: 401, error: 'Invalid API key.', reason: 'API key missing or wrong' };
  }

  const allowlist = readAllowlist(env.allowedIps);
  if (allowlist.length > 0 && (!ipAddress || !ipAllowed(ipAddress, allowlist))) {
    return {
      ok: false,
      status: 403,
      error: 'Caller address is not allowed.',
      reason: ipAddress
        ? `Address ${ipAddress} is not on ${env.allowedIps}`
        : `${env.allowedIps} is set but the caller address is unknown (is TRUST_PROXY=true behind the proxy?)`,
    };
  }

  const signingSecret = readCredential(env.signingSecret);
  if (signingSecret) {
    const verdict = verifySignature({
      secret: signingSecret,
      timestamp: headers.get('x-timestamp'),
      signature: headers.get('x-signature'),
      rawBody,
      nowMs,
    });
    if (!verdict.ok) {
      const messages: Record<typeof verdict.reason, string> = {
        MISSING: 'X-Signature and X-Timestamp are required.',
        BAD_TIMESTAMP: 'X-Timestamp must be Unix time in seconds.',
        STALE: `X-Timestamp is more than ${SIGNATURE_TOLERANCE_SECONDS} seconds from server time.`,
        MISMATCH: 'Signature does not match the request.',
      };
      return { ok: false, status: 401, error: messages[verdict.reason], reason: `Signature ${verdict.reason}` };
    }
    return { ok: true, signed: true };
  }

  return { ok: true, signed: false };
}

/** What the admin may know about a partner's setup — never the credentials themselves. */
export interface PartnerStatus {
  partner: EarningPartner;
  label: string;
  /** The API key is set and usable, so the endpoint accepts calls. */
  enabled: boolean;
  /** Requests must be signed. */
  signingRequired: boolean;
  /** Entries on the IP allowlist; 0 means any address. */
  allowlistEntries: number;
  /** Variable names, so an operator knows what to set. */
  env: PartnerEnv;
}

export function partnerStatuses(): PartnerStatus[] {
  return (Object.keys(PARTNER_ENV) as EarningPartner[]).map((partner) => {
    const env = PARTNER_ENV[partner];
    return {
      partner,
      label: env.label,
      enabled: Boolean(readCredential(env.apiKey)),
      signingRequired: Boolean(readCredential(env.signingSecret)),
      allowlistEntries: readAllowlist(env.allowedIps).length,
      env,
    };
  });
}
