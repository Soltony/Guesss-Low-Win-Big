import { NextRequest } from 'next/server';
import { parseReferralPayload, recordReferral } from '@/lib/earned-bids';
import { handlePartnerRequest } from '@/lib/integration-route';

export const dynamic = 'force-dynamic';

/**
 * Referral app → GuessLow: someone a customer referred has opened or activated
 * an account. Both calls for one referral share its referralId; the first earns.
 * The referrer earns free bids under the referral rule and caps. Only the
 * first referral of any one person is rewarded: they are recognised by the new
 * account's number, or by their phone when only that is sent. A later claim on
 * the same person comes back NOT_ELIGIBLE / DUPLICATE_REFEREE.
 *
 * Idempotent on `referralId`. The full contract is in
 * docs/EARNED-BIDS-INTEGRATION.md.
 */
export async function POST(req: NextRequest) {
  return handlePartnerRequest(req, 'REFERRAL_APP', 'referral', async (body, meta) => {
    const input = parseReferralPayload(body);
    const outcome = await recordReferral(input, {
      payload: body,
      ipAddress: meta.ipAddress,
    });
    return { ...outcome };
  });
}
