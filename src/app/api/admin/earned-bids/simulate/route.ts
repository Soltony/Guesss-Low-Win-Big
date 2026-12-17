import { NextRequest, NextResponse } from 'next/server';
import { isGuardFailure, jsonError, readJsonBody, requirePermission } from '@/lib/api';
import { previewEarning } from '@/lib/earned-bids';
import { parseEthiopianMobile } from '@/lib/format';

export const dynamic = 'force-dynamic';

/**
 * "What would this earn?" — runs a deposit or referral through the live rules
 * and caps without recording anything. A POST only because it takes a body;
 * it changes nothing, so reading the rules is all it asks for.
 */
export async function POST(req: NextRequest) {
  const guard = await requirePermission('earned-bids.rules', 'read');
  if (isGuardFailure(guard)) return guard.response;

  const body = await readJsonBody(req);
  if (body instanceof NextResponse) return body;

  const source = body.source === 'REFERRAL' ? 'REFERRAL' : body.source === 'DEPOSIT' ? 'DEPOSIT' : null;
  if (!source) return jsonError('Choose a deposit or a referral to simulate.', 400);

  const phoneRaw = String(body.phoneNumber ?? '').trim();
  const phoneNumber = phoneRaw ? parseEthiopianMobile(phoneRaw) : null;
  if (phoneRaw && !phoneNumber) return jsonError('That is not an Ethiopian mobile number.', 400);

  let amount: number | undefined;
  if (source === 'DEPOSIT') {
    amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) return jsonError('Enter a deposit amount.', 400);
  }

  const preview = await previewEarning({
    source,
    amount,
    currency: body.currency ? String(body.currency).trim().toUpperCase().slice(0, 8) : null,
    sourceBank: body.sourceBank ? String(body.sourceBank).trim().slice(0, 64) : null,
    phoneNumber,
  });
  return NextResponse.json(preview);
}
