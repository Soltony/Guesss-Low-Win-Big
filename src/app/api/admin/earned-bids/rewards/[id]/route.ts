import { NextRequest, NextResponse } from 'next/server';
import { isGuardFailure, jsonError, requirePermission } from '@/lib/api';
import { toParticipantCsv } from '@/lib/participant-upload';
import prisma from '@/lib/prisma';

export const dynamic = 'force-dynamic';

/**
 * Everyone a reward is for, as a CSV: what a checker compares with the list
 * the business asked for. It has the columns every upload here accepts.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requirePermission('earned-bids.rewards', 'read');
  if (isGuardFailure(guard)) return guard.response;

  const { id } = await params;
  const reward = await prisma.earnedBidReward.findUnique({
    where: { id },
    select: {
      reason: true,
      createdAt: true,
      recipients: { orderBy: { phoneNumber: 'asc' }, select: { phoneNumber: true, fullName: true } },
    },
  });
  if (!reward) return jsonError('That reward does not exist.', 404);

  const slug =
    reward.reason.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '') || 'customers';
  const filename = `reward-${reward.createdAt.toISOString().slice(0, 10)}-${slug}.csv`;

  return new NextResponse(toParticipantCsv(reward.recipients.map((row) => ({ ...row, note: null }))), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}
