import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { getBidderSession } from '@/lib/session';
import { jsonError } from '@/lib/api';
import { miniAppWallet, walletGrants } from '@/lib/earned-bids';
import { NO_STORE } from '@/lib/security-headers';

export const dynamic = 'force-dynamic';

/**
 * The signed-in bidder's free bids: what they can spend now, when the soonest
 * of them lapse, and how to earn more. `?history=1` adds the batches they were
 * granted, newest first.
 *
 * The wallet is keyed by the phone number on the session's bidder, never by
 * anything the caller sends, so one bidder cannot read another's balance.
 */
export async function GET(req: NextRequest) {
  const session = await getBidderSession();
  if (!session) return jsonError('Not authenticated', 401);

  const bidder = await prisma.bidder.findUnique({
    where: { id: session.bidderId },
    select: { phoneNumber: true },
  });
  if (!bidder) return jsonError('Not authenticated', 401);

  const withHistory = new URL(req.url).searchParams.get('history') === '1';
  const [wallet, history] = await Promise.all([
    miniAppWallet(bidder.phoneNumber),
    withHistory ? walletGrants(bidder.phoneNumber, 50) : Promise.resolve(undefined),
  ]);

  return NextResponse.json(
    {
      wallet,
      ...(history
        ? {
            // The operator's note on a manual grant is written for colleagues,
            // not customers, so it stays in the admin console.
            history: history.map(({ note: _note, detail: _detail, ...grant }) => grant),
          }
        : {}),
    },
    { headers: { 'Cache-Control': NO_STORE } }
  );
}
