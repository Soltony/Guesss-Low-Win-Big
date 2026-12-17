import { NextRequest } from 'next/server';
import { parseDepositPayload, recordDeposit } from '@/lib/earned-bids';
import { handlePartnerRequest } from '@/lib/integration-route';

export const dynamic = 'force-dynamic';

/**
 * Core banking → GuessLow: money arrived in a customer's account from another
 * bank. Judged against the deposit tiers and caps; any free bids it earns land
 * in the wallet of the phone number given.
 *
 * Idempotent on `transactionRef`. The full contract is in
 * docs/EARNED-BIDS-INTEGRATION.md.
 */
export async function POST(req: NextRequest) {
  return handlePartnerRequest(req, 'CORE_BANKING', 'deposit', async (body, meta) => {
    const input = parseDepositPayload(body);
    const outcome = await recordDeposit(input, {
      payload: body,
      ipAddress: meta.ipAddress,
    });
    return { ...outcome };
  });
}
