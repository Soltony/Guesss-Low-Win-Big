import prisma from './prisma';
import { getSettings } from './settings';
import { touchAuctionLifecycle } from './maintenance';
import { carriedBidsRemaining, reauctionEligibility } from './reauction';
import { participantEligibility } from './eligibility';
import { firstImage, toNum } from './format';
import { applyTax, taxConfigFrom } from './tax';
import { tryDecryptBidAmount } from './bid-crypto';
import type { AuctionStatus } from './types';

/**
 * Read models for the customer mini-app.
 *
 * Everything here is scrubbed of information that could leak the bid
 * distribution: no amounts, no per-amount counts, no other bidders' data.
 */

export interface PublicAuction {
  id: string;
  code: string;
  title: string;
  subtitle: string | null;
  status: AuctionStatus;
  imageUrl: string | null;
  images: string[];
  description: string;
  categoryId: string;
  categoryName: string;
  retailPrice: number;
  /**
   * PAID charges `bidFee` per bid; EARNED charges nothing and spends one of the
   * bidder's earned free bids per bid instead (its `bidFee` is always 0).
   */
  auctionType: 'PAID' | 'EARNED';
  /**
   * Gross service fee per bid — the whole of what leaves the wallet. When tax
   * is on, `tax` below says how much of this figure is tax; it is never added
   * to it, so a bidder quoted 30.00 pays 30.00 either way.
   */
  bidFee: number;
  /**
   * The inclusive tax carved out of `bidFee`, or null when tax is switched off.
   * Present on the public auction so the confirmation dialog can show a bidder
   * what they are paying without a second round trip.
   */
  tax: {
    /** What it is called — "VAT", "Sales Tax", … */
    label: string;
    /** Percentage points, e.g. 15. */
    rate: number;
    /** The tax share of `bidFee`. */
    amount: number;
    /** The platform's share of `bidFee`. `amount + net === bidFee`. */
    net: number;
    /** The platform's TIN/VAT registration, or empty if not configured. */
    registrationNumber: string;
  } | null;
  minBidAmount: number;
  maxBidAmount: number;
  bidStep: number;
  maxBidsPerUser: number;
  /** 0 = unlimited. Bidding closes once this many bids are in. */
  maxTotalBids: number;
  currency: string;
  startAt: string;
  endAt: string;
  bidCount: number | null;
  viewCount: number | null;
  featured: boolean;
  /** 0 for an original auction, 1+ for each re-run of it. */
  reauctionRound: number;
  reauctionAllowNewBidders: boolean;
  reauctionAllowPreviousBidders: boolean;
  /** Code of the round this one re-runs, so the app can explain where it came from. */
  parentCode: string | null;
  /**
   * Open only to an invited list of phone numbers. An auction that blocks a list
   * is not flagged at all: it is open to everyone else, and only the bidders it
   * turns away are told, through `blockedReason`.
   */
  restricted: boolean;
  /**
   * Who took it and for how much. Present only once the auction has SETTLED,
   * so every list that renders a card can show the result without a second
   * query — and a card for a running auction cannot leak one by construction.
   */
  result: { winnerName: string | null; amount: number } | null;
  /**
   * The bid ledger is worth offering on this card. Derived rather than counted:
   * a settled auction that took bids has one, and the sheet reports honestly if
   * publication failed, so this stays free of a per-card query.
   */
  ledgerPublished: boolean;
}

const PUBLIC_STATUSES: AuctionStatus[] = ['SCHEDULED', 'LIVE', 'ENDED', 'SETTLED'];

/**
 * The tax line for one auction's fee, or null when there is nothing to show.
 *
 * A rate configured as 0, or a fee of 0, both come back null rather than as a
 * "0.00 VAT" row: a line that always reads zero teaches bidders to skip the
 * breakdown, which is the opposite of why it is there.
 */
function publicTax(bidFee: number, settings: Record<string, string | number | boolean>) {
  const config = taxConfigFrom(settings);
  if (!config.enabled) return null;
  const split = applyTax(bidFee, config);
  if (split.tax <= 0) return null;
  return {
    label: config.label,
    rate: split.rate,
    amount: split.tax,
    net: split.net,
    registrationNumber: config.registrationNumber,
  };
}

function mapAuction(
  auction: any,
  settings: Record<string, string | number | boolean>
): PublicAuction {
  const images = (() => {
    try {
      const parsed = JSON.parse(auction.item?.images || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  })();

  return {
    id: auction.id,
    code: auction.code,
    title: auction.title,
    subtitle: auction.subtitle,
    status: auction.status,
    imageUrl: images[0] ?? firstImage(auction.item?.images),
    images,
    description: auction.item?.description ?? '',
    categoryId: auction.categoryId,
    categoryName: auction.category?.name ?? '',
    retailPrice: toNum(auction.item?.retailPrice),
    auctionType: auction.auctionType === 'EARNED' ? 'EARNED' : 'PAID',
    bidFee: auction.auctionType === 'EARNED' ? 0 : toNum(auction.bidFee),
    tax: auction.auctionType === 'EARNED' ? null : publicTax(toNum(auction.bidFee), settings),
    minBidAmount: toNum(auction.minBidAmount),
    maxBidAmount: toNum(auction.maxBidAmount),
    bidStep: toNum(auction.bidStep),
    maxBidsPerUser: auction.maxBidsPerUser,
    maxTotalBids: auction.maxTotalBids,
    currency: auction.currency,
    startAt: auction.startAt.toISOString(),
    endAt: auction.endAt.toISOString(),
    bidCount: settings['reveal.showBidCount'] ? auction.bidCount : null,
    viewCount: settings['reveal.showViewCount'] ? auction.viewCount : null,
    featured: auction.featured,
    reauctionRound: auction.reauctionRound,
    reauctionAllowNewBidders: auction.reauctionAllowNewBidders,
    reauctionAllowPreviousBidders: auction.reauctionAllowPreviousBidders,
    parentCode: auction.parentAuction?.code ?? null,
    restricted: auction.eligibilityMode === 'RESTRICTED',
    result:
      auction.status === 'SETTLED' && auction.winner
        ? {
            winnerName:
              auction.winner.bidder?.fullName ??
              (settings['winners.publishWinnerPhone']
                ? maskPhoneLocal(auction.winner.bidder?.phoneNumber ?? '')
                : null),
            amount: toNum(auction.winner.amount),
          }
        : null,
    ledgerPublished:
      auction.status === 'SETTLED' &&
      auction.bidCount > 0 &&
      Boolean(settings['reveal.publishLedger']),
  };
}

const auctionInclude = {
  item: { select: { images: true, description: true, retailPrice: true } },
  category: { select: { name: true } },
  parentAuction: { select: { code: true } },
  // A one-to-one join on a unique key, so every list can show its results
  // without a second pass. `mapAuction` reads it only for SETTLED auctions.
  winner: {
    select: { amount: true, bidder: { select: { fullName: true, phoneNumber: true } } },
  },
} as const;

export interface BrowseOptions {
  categoryId?: string;
  search?: string;
  /**
   * WINNERS is narrower than ENDED on purpose: ENDED is "auctions that are
   * over", which includes rounds still awaiting settlement and rounds that
   * closed with every amount matched. WINNERS is only the ones that actually
   * awarded something, which is what a reader asking to see the winners means.
   */
  status?: 'LIVE' | 'ENDING_SOON' | 'ENDED' | 'WINNERS' | 'ALL';
  /** Only paid auctions, or only the earned ones played with free bids. */
  auctionType?: 'PAID' | 'EARNED';
  take?: number;
  skip?: number;
}

export async function browseAuctions(options: BrowseOptions = {}) {
  await touchAuctionLifecycle();
  const settings = await getSettings();
  const take = Math.min(60, options.take ?? 24);

  const endingSoonHours = Number(settings['bidding.endingSoonHours']) || 24;
  const statusFilter = options.status ?? 'ALL';

  const where: any = {
    status: { in: PUBLIC_STATUSES },
    ...(options.categoryId ? { categoryId: options.categoryId } : {}),
    ...(options.auctionType ? { auctionType: options.auctionType } : {}),
    ...(options.search
      ? {
          OR: [
            { title: { contains: options.search } },
            { code: { contains: options.search } },
          ],
        }
      : {}),
  };

  if (statusFilter === 'LIVE') where.status = 'LIVE';
  if (statusFilter === 'ENDED') where.status = { in: ['ENDED', 'SETTLED'] };
  if (statusFilter === 'ENDING_SOON') {
    where.status = 'LIVE';
    where.endAt = { lte: new Date(Date.now() + endingSoonHours * 60 * 60 * 1000) };
  }
  if (statusFilter === 'WINNERS') {
    where.status = 'SETTLED';
    where.winner = { isNot: null };
  }

  // A winners list is a history, so it reads newest-first and ignores the
  // merchandising order the live grid is arranged by.
  const orderBy =
    statusFilter === 'WINNERS'
      ? [{ settledAt: 'desc' as const }]
      : [{ featured: 'desc' as const }, { displayOrder: 'asc' as const }, { endAt: 'asc' as const }];

  const [rows, total] = await Promise.all([
    prisma.auction.findMany({
      where,
      include: auctionInclude,
      orderBy,
      take,
      skip: options.skip ?? 0,
    }),
    prisma.auction.count({ where }),
  ]);

  return { auctions: rows.map((a) => mapAuction(a, settings)), total };
}

/** Earned auctions open to bid on right now — whether the free-bid filter is worth offering. */
export async function countLiveEarnedAuctions(): Promise<number> {
  return prisma.auction.count({ where: { status: 'LIVE', auctionType: 'EARNED' } });
}

export async function getHomeData() {
  await touchAuctionLifecycle();
  const settings = await getSettings();
  const endingSoonHours = Number(settings['bidding.endingSoonHours']) || 24;

  const [banners, categories, featured, endingSoon, recentWinners, stats] = await Promise.all([
    prisma.banner.findMany({
      where: {
        status: 'ACTIVE',
        OR: [{ startAt: null }, { startAt: { lte: new Date() } }],
        AND: [{ OR: [{ endAt: null }, { endAt: { gte: new Date() } }] }],
      },
      orderBy: { displayOrder: 'asc' },
      take: 5,
    }),
    prisma.category.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { displayOrder: 'asc' },
      select: { id: true, name: true, nameAm: true, slug: true, imageUrl: true, icon: true },
    }),
    prisma.auction.findMany({
      where: { status: 'LIVE', featured: true },
      include: auctionInclude,
      orderBy: [{ displayOrder: 'asc' }, { endAt: 'asc' }],
      take: 8,
    }),
    prisma.auction.findMany({
      where: {
        status: 'LIVE',
        endAt: { lte: new Date(Date.now() + endingSoonHours * 60 * 60 * 1000) },
      },
      include: auctionInclude,
      orderBy: { endAt: 'asc' },
      take: 8,
    }),
    prisma.winner.findMany({
      orderBy: { createdAt: 'desc' },
      take: 6,
      include: {
        bidder: { select: { phoneNumber: true, fullName: true } },
        auction: {
          select: { code: true, title: true, currency: true, item: { select: { images: true } } },
        },
      },
    }),
    getPlatformStats(),
  ]);

  return {
    settings,
    banners: banners.map((b) => ({
      id: b.id,
      title: b.title,
      titleAm: b.titleAm,
      subtitle: b.subtitle,
      imageUrl: b.imageUrl,
      imageAlt: b.imageAlt,
      linkUrl: b.linkUrl,
    })),
    categories,
    featured: featured.map((a) => mapAuction(a, settings)),
    endingSoon: endingSoon.map((a) => mapAuction(a, settings)),
    recentWinners: recentWinners.map((w) => ({
      id: w.id,
      title: w.auction.title,
      code: w.auction.code,
      amount: toNum(w.amount),
      currency: w.auction.currency,
      imageUrl: firstImage(w.auction.item.images),
      winner: w.bidder.fullName || w.bidder.phoneNumber,
      settledAt: w.createdAt.toISOString(),
    })),
    stats,
  };
}

export async function getPlatformStats() {
  const [liveAuctions, totalBids, totalWinners] = await Promise.all([
    prisma.auction.count({ where: { status: 'LIVE' } }),
    prisma.bid.count({ where: { status: 'ACTIVE' } }),
    prisma.winner.count(),
  ]);
  return { liveAuctions, totalBids, totalWinners };
}

/** Auction detail by public code, with a best-effort view counter bump. */
export async function getAuctionByCode(code: string) {
  await touchAuctionLifecycle();
  const settings = await getSettings();

  const auction = await prisma.auction.findUnique({
    where: { code },
    include: {
      ...auctionInclude,
      terms: { select: { title: true, contentEn: true, contentAm: true } },
      winner: {
        include: { bidder: { select: { phoneNumber: true, fullName: true } } },
      },
    },
  });

  if (!auction || !PUBLIC_STATUSES.includes(auction.status as AuctionStatus)) return null;

  await prisma.auction
    .update({ where: { id: auction.id }, data: { viewCount: { increment: 1 } } })
    .catch(() => null);

  const showPhone = Boolean(settings['winners.publishWinnerPhone']);

  return {
    ...mapAuction(auction, settings),
    terms: auction.terms,
    winner: auction.winner
      ? {
          amount: toNum(auction.winner.amount),
          status: auction.winner.status,
          displayName:
            auction.winner.bidder.fullName ||
            (showPhone ? maskPhoneLocal(auction.winner.bidder.phoneNumber) : 'A GuessLow bidder'),
        }
      : null,
    settled: auction.status === 'SETTLED',
  };
}

export interface PublicTerms {
  title: string;
  contentEn: string;
  contentAm: string | null;
}

/**
 * The terms a bid on this auction is placed under: the version attached to the
 * auction when there is one, otherwise the platform's active version.
 *
 * The bid form has to show these before it will take a bid, and it is rendered
 * from list cards too, where the auction was loaded without its terms.
 */
export async function getTermsForAuction(auctionId?: string): Promise<PublicTerms | null> {
  const select = { title: true, contentEn: true, contentAm: true } as const;

  if (auctionId) {
    const auction = await prisma.auction.findUnique({
      where: { id: auctionId },
      select: { terms: { select } },
    });
    if (auction?.terms) return auction.terms;
  }

  return prisma.termsAndConditions.findFirst({
    where: { active: true },
    orderBy: { createdAt: 'desc' },
    select,
  });
}

function maskPhoneLocal(phone: string) {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 6) return '***';
  return `${digits.slice(0, 4)}${'*'.repeat(Math.max(0, digits.length - 6))}${digits.slice(-2)}`;
}

export interface BidderAuctionContext {
  /** Bids already paid for in an earlier round that this bidder can still spend here. */
  carriedBids: number;
  /** The bidder is allowed to bid in this round at all. */
  eligible: boolean;
  eligibilityReason: string | null;
  /** They bid in an earlier round of this chain. */
  returning: boolean;
}

/**
 * What this auction means for one bidder: whether they may take part at all,
 * and how many of their paid bids came with them from an earlier round. Only
 * the mini-app calls this, and only for the bidder it belongs to.
 *
 * Both gates the bid endpoint applies are evaluated here, so a bidder who
 * cannot bid is told on the page rather than after filling the form in.
 */
export async function getBidderAuctionContext(
  bidderId: string,
  auctionId: string
): Promise<BidderAuctionContext> {
  const [auction, bidder] = await Promise.all([
    prisma.auction.findUnique({
      where: { id: auctionId },
      select: {
        id: true,
        eligibilityMode: true,
        originalAuctionId: true,
        reauctionRound: true,
        reauctionAllowNewBidders: true,
        reauctionAllowPreviousBidders: true,
      },
    }),
    prisma.bidder.findUnique({ where: { id: bidderId }, select: { phoneNumber: true } }),
  ]);

  const open = { carriedBids: 0, eligible: true, eligibilityReason: null, returning: false };
  if (!auction) return open;

  // The auction's list is the harder gate and is checked first: someone it turns
  // away needs to hear that, not a re-auction rule they could never satisfy.
  if (bidder) {
    const invited = await participantEligibility(auction, bidder.phoneNumber);
    if (!invited.eligible) {
      return {
        carriedBids: 0,
        eligible: false,
        eligibilityReason: invited.reason ?? null,
        returning: false,
      };
    }
  }

  if (auction.reauctionRound === 0) return open;

  const [carriedBids, participation] = await Promise.all([
    carriedBidsRemaining(bidderId, auctionId),
    reauctionEligibility(auction, bidderId),
  ]);

  return {
    carriedBids,
    eligible: participation.eligible,
    eligibilityReason: participation.reason ?? null,
    returning: participation.returning,
  };
}

/**
 * The signed-in bidder's own bids on one auction.
 *
 * Scoped to `bidderId` in the query itself, which is also what makes the
 * amounts disclosable: a bidder may always read the amounts they placed. Every
 * row here belongs to the caller, so nothing else needs masking.
 */
export async function getMyBidsForAuction(bidderId: string, auctionId: string) {
  const bids = await prisma.bid.findMany({
    where: { bidderId, auctionId, status: { in: ['ACTIVE', 'PENDING_PAYMENT'] } },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      amountCipher: true,
      feeAmount: true,
      carriedOver: true,
      earnedGrantId: true,
      status: true,
      sequence: true,
      createdAt: true,
      isUnique: true,
      rankAtSettlement: true,
    },
  });

  return bids.map((b) => ({
    id: b.id,
    amount: tryDecryptBidAmount(b.amountCipher, { auctionId, bidderId }),
    feeAmount: toNum(b.feeAmount),
    carriedOver: b.carriedOver,
    earned: Boolean(b.earnedGrantId),
    status: b.status,
    sequence: b.sequence,
    createdAt: b.createdAt.toISOString(),
    isUnique: b.isUnique,
    rank: b.rankAtSettlement,
  }));
}
