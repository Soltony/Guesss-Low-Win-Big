import { NextRequest, NextResponse } from 'next/server';
import { isGuardFailure, jsonError, readJsonBody, requirePermission } from '@/lib/api';
import { requestChange, requiresApproval } from '@/lib/approvals';
import {
  EarningAdjustmentError,
  applyAdjustment,
  earnedBalance,
  parseAdjustment,
  walletGrants,
} from '@/lib/earned-bids';
import { parseEthiopianMobile } from '@/lib/format';

export const dynamic = 'force-dynamic';

const MODULE = 'earned-bids.wallets';

/** One customer's wallet: balance and the batches behind it. */
export async function GET(req: NextRequest) {
  const guard = await requirePermission(MODULE, 'read');
  if (isGuardFailure(guard)) return guard.response;

  const phone = parseEthiopianMobile(new URL(req.url).searchParams.get('phone') ?? '');
  if (!phone) return jsonError('Enter the customer’s mobile number.', 400);

  const [balance, grants] = await Promise.all([earnedBalance(phone), walletGrants(phone)]);
  return NextResponse.json({ phoneNumber: phone, balance, grants });
}

/**
 * Adds free bids to, or takes them from, one customer — or, under
 * maker-checker, asks a second admin to.
 */
export async function POST(req: NextRequest) {
  const guard = await requirePermission(MODULE, 'update');
  if (isGuardFailure(guard)) return guard.response;
  const { user } = guard;

  const body = await readJsonBody(req);
  if (body instanceof NextResponse) return body;

  let input;
  try {
    input = parseAdjustment(body);
  } catch (error) {
    if (error instanceof EarningAdjustmentError) return jsonError(error.message, 400);
    throw error;
  }

  const balance = await earnedBalance(input.phoneNumber);
  if (input.kind === 'REVOKE' && balance.available < input.bids) {
    return jsonError(
      `The customer holds ${balance.available} free bid(s); you cannot take back ${input.bids}.`,
      409
    );
  }

  if (await requiresApproval('earned')) {
    const change = await requestChange({
      entityType: 'EarnedBidWallet',
      entityId: input.phoneNumber,
      action: 'UPDATE',
      payload: { ...input, balanceWhenRequested: balance.available },
      summary: `${input.kind === 'GRANT' ? 'Add' : 'Take back'} ${input.bids} free bid(s) ${
        input.kind === 'GRANT' ? 'to' : 'from'
      } ${input.phoneNumber} — ${input.note}`,
      user,
    });
    return NextResponse.json({
      pending: true,
      changeId: change.id,
      message: 'The adjustment was sent for approval. The balance changes once a second admin approves it.',
    });
  }

  try {
    const result = await applyAdjustment(input, { id: user.id, name: user.fullName });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof EarningAdjustmentError) return jsonError(error.message, 409);
    throw error;
  }
}
