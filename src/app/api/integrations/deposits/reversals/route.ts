import { NextRequest } from 'next/server';
import { parseReversalPayload, reverseDeposit } from '@/lib/earned-bids';
import { handlePartnerRequest } from '@/lib/integration-route';

export const dynamic = 'force-dynamic';

/**
 * Core banking → GuessLow: a deposit we were told about was reversed. Takes
 * back whatever free bids it earned that have not been played yet; the reply
 * says how many were taken back and how many had already been used.
 *
 * Idempotent: reversing the same deposit again returns the first reversal.
 */
export async function POST(req: NextRequest) {
  return handlePartnerRequest(req, 'CORE_BANKING', 'deposit-reversal', async (body, meta) => {
    const input = parseReversalPayload(body);
    const outcome = await reverseDeposit(
      input,
      { id: 'CORE_BANKING', name: 'Core banking', type: 'EXTERNAL' },
      { ipAddress: meta.ipAddress }
    );
    return { ...outcome };
  });
}
