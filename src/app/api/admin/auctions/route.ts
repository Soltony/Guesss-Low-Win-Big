import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { isGuardFailure, jsonError, parsePaging, readJsonBody, requirePermission } from '@/lib/api';
import { createAuditLog } from '@/lib/audit-log';
import { getSettings } from '@/lib/settings';
import { parseReauctionConfig, reauctionDefaults } from '@/lib/reauction';
import { round2, toNum } from '@/lib/format';
import { applyListToAuction, ParticipantListError } from '@/lib/participant-lists';
import {
  AUCTION_TYPES,
  ELIGIBILITY_MODES,
  type AuctionType,
  type EligibilityMode,
  type ListMode,
} from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const guard = await requirePermission('auctions', 'read');
  if (isGuardFailure(guard)) return guard.response;

  const url = new URL(req.url);
  const status = url.searchParams.get('status') || undefined;
  const search = url.searchParams.get('q') || undefined;
  const { skip, take, page, pageSize } = parsePaging(req);

  const where: any = {
    ...(status ? { status } : {}),
    ...(search
      ? { OR: [{ title: { contains: search } }, { code: { contains: search } }] }
      : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.auction.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take,
      include: { category: { select: { name: true } }, item: { select: { name: true } } },
    }),
    prisma.auction.count({ where }),
  ]);

  return NextResponse.json({
    page,
    pageSize,
    total,
    auctions: rows.map((a) => ({
      id: a.id,
      code: a.code,
      title: a.title,
      status: a.status,
      auctionType: a.auctionType,
      category: a.category.name,
      item: a.item.name,
      bidFee: toNum(a.bidFee),
      bidCount: a.bidCount,
      bidderCount: a.bidderCount,
      maxTotalBids: a.maxTotalBids,
      reauctionRound: a.reauctionRound,
      reauctionState: a.reauctionState,
      parentAuctionId: a.parentAuctionId,
      startAt: a.startAt.toISOString(),
      endAt: a.endAt.toISOString(),
    })),
  });
}

/** Generates the next public auction code, e.g. 185 → 186. */
async function nextAuctionCode(): Promise<string> {
  // Re-auction rounds carry a derived code like `185-R2`, which is not a number
  // to count from; only original auctions drive the sequence.
  const latest = await prisma.auction.findFirst({
    where: { reauctionRound: 0 },
    orderBy: { createdAt: 'desc' },
    select: { code: true },
  });
  const parsed = Number(latest?.code);
  const next = Number.isFinite(parsed) && parsed > 0 ? parsed + 1 : 101;

  // Codes are unique; skip forward if an operator already claimed this one.
  let candidate = next;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const clash = await prisma.auction.findUnique({ where: { code: String(candidate) } });
    if (!clash) return String(candidate);
    candidate += 1;
  }
  return `A${Date.now().toString().slice(-8)}`;
}

export async function POST(req: NextRequest) {
  const guard = await requirePermission('auctions', 'create');
  if (isGuardFailure(guard)) return guard.response;
  const { user } = guard;

  const body = await readJsonBody(req);
  if (body instanceof NextResponse) return body;
  const settings = await getSettings();

  const itemId = String(body.itemId || '');
  const title = String(body.title || '').trim();
  if (!itemId) return jsonError('Select an item to auction.', 400);
  if (!title) return jsonError('Title is required.', 400);

  const item = await prisma.item.findUnique({ where: { id: itemId } });
  if (!item) return jsonError('The selected item does not exist.', 404);

  const startAt = body.startAt ? new Date(body.startAt) : new Date();
  const endAt = body.endAt
    ? new Date(body.endAt)
    : new Date(
        startAt.getTime() +
          (Number(settings['bidding.defaultDurationDays']) || 10) * 86_400_000
      );

  if (Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime())) {
    return jsonError('Start and end times must be valid dates.', 400);
  }
  if (endAt <= startAt) return jsonError('The end time must be after the start time.', 400);

  const auctionType = body.auctionType === undefined ? 'PAID' : String(body.auctionType);
  if (!AUCTION_TYPES.includes(auctionType as AuctionType)) {
    return jsonError(`Auction type must be one of: ${AUCTION_TYPES.join(', ')}.`, 400);
  }

  // Stored on the draft even before there is a list to go with it: publishing is
  // refused while that list is empty, so a draft meant to invite or block people
  // cannot go live open to everyone because the upload was forgotten.
  const eligibilityMode =
    body.eligibilityMode === undefined ? 'OPEN' : String(body.eligibilityMode);
  if (!ELIGIBILITY_MODES.includes(eligibilityMode as EligibilityMode)) {
    return jsonError(`Participation mode must be one of: ${ELIGIBILITY_MODES.join(', ')}.`, 400);
  }

  // An earned auction never charges a fee — each bid spends an earned free bid
  // instead — so whatever fee the form carried is not stored.
  const bidFee =
    auctionType === 'EARNED' ? 0 : round2(Number(body.bidFee ?? settings['bidding.defaultBidFee']));
  const minBidAmount = round2(Number(body.minBidAmount ?? settings['bidding.defaultMinBid']));
  const maxBidAmount = round2(Number(body.maxBidAmount ?? settings['bidding.defaultMaxBid']));
  const bidStep = round2(Number(body.bidStep ?? settings['bidding.defaultBidStep']));
  const maxBidsPerUser = Math.trunc(
    Number(body.maxBidsPerUser ?? settings['bidding.defaultMaxBidsPerUser'])
  );
  const maxTotalBids = Math.trunc(
    Number(body.maxTotalBids ?? settings['bidding.defaultMaxTotalBids'])
  );

  if (!(bidFee >= 0)) return jsonError('Bid fee must be zero or more.', 400);
  if (!(minBidAmount > 0)) return jsonError('Minimum bid must be greater than zero.', 400);
  if (!(maxBidAmount > minBidAmount)) {
    return jsonError('Maximum bid must be greater than the minimum bid.', 400);
  }
  if (!(bidStep > 0)) return jsonError('Bid increment must be greater than zero.', 400);
  if (!(maxBidsPerUser >= 1)) return jsonError('Max bids per bidder must be at least 1.', 400);
  if (!(maxTotalBids >= 0)) {
    return jsonError('Max bids per auction must be zero (unlimited) or more.', 400);
  }
  if (maxTotalBids > 0 && maxTotalBids < maxBidsPerUser) {
    return jsonError(
      'Max bids per auction cannot be lower than the per-bidder limit — one bidder would exhaust the auction.',
      400
    );
  }

  const reauction = parseReauctionConfig(body, reauctionDefaults(settings));
  if ('error' in reauction) return jsonError(reauction.error, 400);

  const code = body.code ? String(body.code).trim() : await nextAuctionCode();
  const existing = await prisma.auction.findUnique({ where: { code } });
  if (existing) return jsonError(`Auction code ${code} is already in use.`, 409);

  const auction = await prisma.auction.create({
    data: {
      code,
      title,
      titleAm: body.titleAm ? String(body.titleAm) : undefined,
      subtitle: body.subtitle ? String(body.subtitle) : undefined,
      itemId,
      categoryId: item.categoryId,
      auctionType,
      bidFee,
      minBidAmount,
      maxBidAmount,
      bidStep,
      maxBidsPerUser,
      maxTotalBids,
      ...reauction.config,
      currency: String(settings['platform.currency'] || 'ETB'),
      startAt,
      endAt,
      autoExtendMinutes: Math.max(
        0,
        Math.trunc(
          Number(body.autoExtendMinutes ?? settings['bidding.defaultAutoExtendMinutes'])
        ) || 0
      ),
      featured: Boolean(body.featured),
      displayOrder: Math.trunc(Number(body.displayOrder) || 0),
      termsId: body.termsId ? String(body.termsId) : undefined,
      eligibilityMode,
      status: 'DRAFT',
      createdById: user.id,
    },
  });

  await createAuditLog({
    actorId: user.id,
    actorName: user.fullName,
    action: 'AUCTION_CREATED',
    entity: 'Auction',
    entityId: auction.id,
    details: {
      code,
      title,
      auctionType,
      bidFee,
      minBidAmount,
      maxBidAmount,
      maxBidsPerUser,
      maxTotalBids,
      eligibilityMode,
      ...reauction.config,
    },
  });

  // A saved participant list picked on the form is applied now, so an operator
  // who wanted some people invited or blocked gets that in a single save rather
  // than being sent off to a second page to upload the same numbers again. A failure
  // here is reported but does not undo the auction: the draft is real and its
  // list can still be attached by hand.
  let participants: { listName: string; total: number; eligibilityMode: ListMode } | undefined;
  let participantsError: string | undefined;

  if (body.participantListId) {
    try {
      const applied = await applyListToAuction({
        auctionId: auction.id,
        listId: String(body.participantListId),
        mode: 'replace',
        actor: { id: user.id, fullName: user.fullName },
      });
      participants = {
        listName: applied.listName,
        total: applied.total,
        eligibilityMode: applied.eligibilityMode,
      };
    } catch (error) {
      if (error instanceof ParticipantListError) participantsError = error.message;
      else throw error;
    }
  }

  return NextResponse.json(
    { id: auction.id, code: auction.code, participants, participantsError },
    { status: 201 }
  );
}
