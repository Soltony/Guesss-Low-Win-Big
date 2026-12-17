import { NextRequest, NextResponse } from 'next/server';
import { createAuditLog } from './audit-log';
import { AppLockError } from './db-lock';
import { EarningInputError, EarningNotFoundError } from './earned-bids';
import { PARTNER_ENV, authenticatePartner } from './integration-auth';
import { findMarkupField } from './plain-text';
import { secureHex } from './random';
import { consumeRateLimit } from './rate-limit';
import { addressKey, clientAddress } from './request-context';
import { NO_STORE } from './security-headers';
import type { EarningPartner } from './earned-rules';

/**
 * The one door every partner notification comes through.
 *
 * Order matters: the rate limit runs before anything costs a database round
 * trip; the body is read as raw text because the signature covers the exact
 * bytes sent; authentication comes before the body is parsed, so an
 * unauthenticated caller learns nothing about what a valid payload looks like.
 *
 * Every outcome is a JSON object a partner can act on without reading prose:
 *
 *   200  recorded (or recorded before — `replayed: true`). Do not retry.
 *   400  the payload is wrong; `field` names what to fix. Do not retry as-is.
 *   401  / 403  credentials or caller address refused.
 *   404  (reversals) no such deposit was ever recorded.
 *   413  body too large.
 *   429  slow down; honour `Retry-After`.
 *   503  integration switched off, or the platform is busy — retry later with
 *        the same reference.
 *   500  unexpected; retry with the same reference. Every event is idempotent
 *        on the partner's reference, so a retry can never grant twice.
 */

/** Partner events are a handful of fields; anything near this is not one. */
export const MAX_PARTNER_BODY_BYTES = 16 * 1024;

function reply(body: Record<string, unknown>, status = 200, retryAfterSeconds?: number) {
  const res = NextResponse.json(body, { status });
  res.headers.set('Cache-Control', NO_STORE);
  if (retryAfterSeconds) res.headers.set('Retry-After', String(retryAfterSeconds));
  return res;
}

function isBusy(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return error instanceof AppLockError || code === 'P2028';
}

export async function handlePartnerRequest(
  req: NextRequest,
  partner: EarningPartner,
  operation: string,
  run: (
    body: Record<string, unknown>,
    meta: { ipAddress: string | null; signed: boolean }
  ) => Promise<Record<string, unknown>>
): Promise<NextResponse> {
  const limit = consumeRateLimit('partnerWebhook', `${partner}:${addressKey(req.headers)}`);
  if (!limit.ok) return reply({ error: 'Too many requests.' }, 429, limit.retryAfterSeconds);

  const ipAddress = clientAddress(req.headers);
  const userAgent = req.headers.get('user-agent');

  const declared = Number(req.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_PARTNER_BODY_BYTES) {
    return reply({ error: 'Request body is too large.' }, 413);
  }
  const rawBody = await req.text().catch(() => '');
  if (rawBody.length > MAX_PARTNER_BODY_BYTES) {
    return reply({ error: 'Request body is too large.' }, 413);
  }

  const auth = authenticatePartner(partner, req.headers, rawBody, ipAddress);
  if (!auth.ok) {
    // An unconfigured integration is an operator matter, already logged by
    // the credential reader; everything else is a caller being refused, and
    // that belongs in the audit trail.
    if (auth.status !== 503) {
      await createAuditLog({
        actorId: partner,
        actorName: PARTNER_ENV[partner].label,
        actorType: 'EXTERNAL',
        action: 'INTEGRATION_REQUEST_REJECTED',
        details: { operation, status: auth.status, reason: auth.reason },
        ipAddress,
        userAgent,
      });
    }
    return reply({ error: auth.error }, auth.status);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return reply({ error: 'The body must be a JSON object.' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return reply({ error: 'The body must be a JSON object.' }, 400);
  }

  // The same plain-text rule every other write path is held to: these values
  // are shown back in the admin console.
  const markupField = findMarkupField(body);
  if (markupField) {
    return reply({ error: 'HTML and script tags are not allowed.', field: markupField }, 400);
  }

  try {
    const result = await run(body as Record<string, unknown>, { ipAddress, signed: auth.signed });
    return reply(result, 200);
  } catch (error) {
    if (error instanceof EarningInputError) {
      return reply({ error: error.message, field: error.field }, 400);
    }
    if (error instanceof EarningNotFoundError) {
      return reply({ error: error.message }, 404);
    }
    const reference = secureHex(8);
    if (isBusy(error)) {
      console.error(`[integrations] ${partner} ${operation} busy ref=${reference}`, error);
      return reply(
        { error: 'The platform is busy. Retry with the same reference.', reference },
        503,
        5
      );
    }
    console.error(`[integrations] ${partner} ${operation} failed ref=${reference}`, error);
    return reply(
      { error: 'The event could not be recorded. Retry with the same reference.', reference },
      500
    );
  }
}
