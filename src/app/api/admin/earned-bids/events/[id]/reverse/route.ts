import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { isGuardFailure, jsonError, readJsonBody, requirePermission } from '@/lib/api';
import { requestChange, requiresApproval } from '@/lib/approvals';
import { EarningNotFoundError, reverseDeposit } from '@/lib/earned-bids';

export const dynamic = 'force-dynamic';

/**
 * Reverses a deposit from the console, for when the bank reverses a transfer
 * but core banking cannot send the reversal itself. Takes back whatever free
 * bids the deposit earned that are still unplayed — the same thing the
 * partner's reversal endpoint does.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requirePermission('earned-bids.events', 'update');
  if (isGuardFailure(guard)) return guard.response;
  const { user } = guard;

  const body = await readJsonBody(req);
  if (body instanceof NextResponse) return body;
  const reason = String(body.reason ?? '').trim();
  if (reason.length < 5) return jsonError('Give a reason of at least a few words.', 400);
  if (reason.length > 300) return jsonError('Keep the reason under 300 characters.', 400);

  const { id } = await params;
  const event = await prisma.earningEvent.findUnique({
    where: { id },
    select: { id: true, source: true, externalRef: true, phoneNumber: true, reversedAt: true, bidsGranted: true },
  });
  if (!event) return jsonError('Event not found.', 404);
  if (event.source !== 'DEPOSIT') return jsonError('Only a deposit can be reversed.', 409);
  if (event.reversedAt) return jsonError('This deposit was already reversed.', 409);

  if (await requiresApproval('earned')) {
    const change = await requestChange({
      entityType: 'EarningEvent',
      entityId: id,
      action: 'CANCEL',
      payload: { transactionRef: event.externalRef, reason },
      previousData: { reversed: false },
      summary: `Reverse deposit ${event.externalRef} (${event.phoneNumber}, ${event.bidsGranted} free bid(s)) — ${reason}`,
      user,
    });
    return NextResponse.json({
      pending: true,
      changeId: change.id,
      message: 'The reversal was sent for approval.',
    });
  }

  try {
    const result = await reverseDeposit(
      { transactionRef: event.externalRef, reversalRef: null, reason },
      { id: user.id, name: user.fullName, type: 'ADMIN' }
    );
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof EarningNotFoundError) return jsonError(error.message, 404);
    throw error;
  }
}
