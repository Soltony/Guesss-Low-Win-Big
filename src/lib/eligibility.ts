import type { Prisma, PrismaClient } from '@prisma/client';
import prisma from './prisma';
import { createAuditLog } from './audit-log';
import {
  listTurnsAway,
  parseParticipantText,
  rowsToEntries,
  withoutExisting,
  wouldMixLists,
  type ParsedList,
  type ParticipantEntry,
} from './eligibility-list';
import { isListMode, LIST_MODES, type EligibilityMode, type ListMode } from './types';

/**
 * Auctions with a participant list.
 *
 * An auction is normally open to every bidder. An operator can instead upload a
 * list of phone numbers, which does one of two things: RESTRICTED admits nobody
 * else — a staff sale, a loyalty draw, a branch promotion — and EXCLUDED admits
 * everyone else, turning away only the people on it.
 *
 * The list is keyed by phone number, not by bidder, for one reason: the people
 * on it usually have no Bidder row yet. They get one the first time they open
 * the mini-app, and the number they arrive with is the number the list was
 * uploaded against, so the match works without anything having to be linked up
 * afterwards.
 *
 * Parsing lives in `eligibility-list.ts`, free of Prisma, so it can be tested
 * on its own.
 */

export {
  parseParticipantText,
  isValidParticipantPhone,
  PARTICIPANT_TEMPLATE_CSV,
  type ParsedList,
  type ParticipantEntry,
  type RejectedRow,
} from './eligibility-list';

/** What a bidder who is not on the list is told. */
export const NOT_ON_LIST_MESSAGE =
  'This auction is open to invited participants only, and your number is not on the list.';

/**
 * What a bidder on a blocked list is told. It says nothing about a list: the
 * auction looks open to everyone else, and why this number was left out is for
 * support to explain, not the bid form.
 */
export const BLOCKED_MESSAGE = 'Your number is not eligible to take part in this auction.';

/** What an operator is told when the auction relies on a list with nothing on it. */
export const EMPTY_LIST_MESSAGES: Record<ListMode, string> = {
  RESTRICTED:
    'This auction is restricted to an invited list, but no participants have been uploaded. Upload the list or set it back to open before publishing.',
  EXCLUDED:
    'This auction is set to block a list of participants, but nobody has been uploaded. Upload the blocked list or set it back to open before publishing.',
};

/** A failure with the status the route should return, so handlers stay thin. */
export class ParticipantListError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message);
    this.name = 'ParticipantListError';
  }
}

export interface EligibilityCheck {
  eligible: boolean;
  reason?: string;
}

/** The Prisma client, or the transaction client handed to `$transaction`. */
type PrismaClientLike = PrismaClient | Prisma.TransactionClient;

export type AuctionEligibility = { id: string; eligibilityMode: string };

/** The auction's mode, with anything unrecognised read as open. */
export function eligibilityModeOf(auction: { eligibilityMode: string }): EligibilityMode {
  return isListMode(auction.eligibilityMode) ? auction.eligibilityMode : 'OPEN';
}

const refusalMessage = (eligibilityMode: string) =>
  eligibilityMode === ('EXCLUDED' satisfies EligibilityMode) ? BLOCKED_MESSAGE : NOT_ON_LIST_MESSAGE;

/**
 * Whether one phone number may take part in this auction.
 *
 * An open auction admits everyone without a query. A restricted one with an
 * empty list admits nobody, and a blocking one with an empty list admits
 * everybody — the honest reading of each when the list is empty. Publishing
 * either is refused separately, so operators never hit it by accident.
 */
export async function participantEligibility(
  auction: AuctionEligibility,
  phoneNumber: string
): Promise<EligibilityCheck> {
  if (!isListMode(auction.eligibilityMode)) return { eligible: true };

  const listed = await prisma.auctionParticipant.findUnique({
    where: { auctionId_phoneNumber: { auctionId: auction.id, phoneNumber } },
    select: { id: true },
  });

  return listTurnsAway(auction.eligibilityMode, listed !== null)
    ? { eligible: false, reason: refusalMessage(auction.eligibilityMode) }
    : { eligible: true };
}

export async function participantCount(auctionId: string): Promise<number> {
  return prisma.auctionParticipant.count({ where: { auctionId } });
}

/**
 * Auctions this bidder is turned away from, keyed by auction id: ones they are
 * not invited to, and ones they are blocked from.
 *
 * The list views render a bid form behind every card, so they need the answer
 * for a whole page in one pass rather than a query per card. Only auctions that
 * actually have a list can appear here, and only ones a bidder could still bid
 * on — which is a handful at most.
 */
export async function blockedAuctionIds(
  bidderId: string | undefined
): Promise<Record<string, string>> {
  if (!bidderId) return {};

  const bidder = await prisma.bidder.findUnique({
    where: { id: bidderId },
    select: { phoneNumber: true },
  });
  if (!bidder) return {};

  const withList = await prisma.auction.findMany({
    where: {
      eligibilityMode: { in: [...LIST_MODES] },
      status: { in: ['SCHEDULED', 'LIVE'] },
    },
    select: { id: true, eligibilityMode: true },
  });
  if (withList.length === 0) return {};

  const rows = await prisma.auctionParticipant.findMany({
    where: {
      phoneNumber: bidder.phoneNumber,
      auctionId: { in: withList.map((auction) => auction.id) },
    },
    select: { auctionId: true },
  });
  const listedOn = new Set(rows.map((row) => row.auctionId));

  return Object.fromEntries(
    withList
      .filter((auction) => listTurnsAway(auction.eligibilityMode, listedOn.has(auction.id)))
      .map((auction) => [auction.id, refusalMessage(auction.eligibilityMode)])
  );
}

/** Phone numbers already on the list, for de-duplicating an append import. */
async function existingNumbers(auctionId: string): Promise<Set<string>> {
  const rows = await prisma.auctionParticipant.findMany({
    where: { auctionId },
    select: { phoneNumber: true },
  });
  return new Set(rows.map((row) => row.phoneNumber));
}

export interface ImportSummary {
  added: number;
  /** Already on the list, so nothing was changed for them. */
  skipped: number;
  /** Removed by a replace import. */
  removed: number;
  /** Rows in the file the same number appeared in more than once. */
  duplicatesInFile: number;
  rejected: ParsedList['rejected'];
  total: number;
}

export interface ImportInput {
  auctionId: string;
  entries: ParticipantEntry[];
  /** `replace` clears the list first; `append` adds to it. */
  mode: 'replace' | 'append';
  /** What being on this list means, and so the mode the auction ends up in. */
  eligibilityMode: ListMode;
  actor: { id: string; fullName: string };
  source?: string;
  /** Carried through from the parse so the caller sees one summary. */
  parsed?: Pick<ParsedList, 'rejected' | 'duplicates'>;
}

/**
 * Writes an uploaded list to an auction, and puts the auction in the mode that
 * list is for — supplying a list is how an operator asks for it to apply.
 *
 * Both happen in one transaction, so the auction is never briefly left with a
 * half-applied list, or with a blocked list read as an invited one: on a live
 * auction either window is one in which the wrong people can bid.
 */
export async function importParticipants(input: ImportInput): Promise<ImportSummary> {
  const { auctionId, entries, mode, eligibilityMode, actor } = input;

  const [auction, before] = await Promise.all([
    prisma.auction.findUnique({ where: { id: auctionId }, select: { eligibilityMode: true } }),
    existingNumbers(auctionId),
  ]);
  if (!auction) throw new ParticipantListError('Auction not found.', 404);

  if (
    wouldMixLists({
      current: auction.eligibilityMode,
      target: eligibilityMode,
      existing: before.size,
      importMode: mode,
    })
  ) {
    const held =
      auction.eligibilityMode === 'RESTRICTED'
        ? 'invited'
        : auction.eligibilityMode === 'EXCLUDED'
          ? 'blocked'
          : 'unused';
    throw new ParticipantListError(
      `This auction already holds ${before.size.toLocaleString()} ${held} number(s), and these would be ${
        eligibilityMode === 'EXCLUDED' ? 'blocked' : 'invited'
      } ones. Replace the current list, or clear it first — one auction cannot mix the two.`,
      409
    );
  }

  const { fresh, skipped } =
    mode === 'replace'
      ? { fresh: entries, skipped: 0 }
      : withoutExisting(entries, before);

  const removed = mode === 'replace' ? before.size : 0;

  await prisma.$transaction(async (tx) => {
    if (mode === 'replace') {
      await tx.auctionParticipant.deleteMany({ where: { auctionId } });
    }
    if (fresh.length > 0) {
      await tx.auctionParticipant.createMany({
        data: fresh.map((entry) => ({
          auctionId,
          phoneNumber: entry.phoneNumber,
          fullName: entry.fullName,
          note: entry.note,
          source: input.source ?? 'UPLOAD',
          addedById: actor.id,
        })),
      });
    }
    if (auction.eligibilityMode !== eligibilityMode) {
      await tx.auction.update({ where: { id: auctionId }, data: { eligibilityMode } });
    }
  });

  const total = await participantCount(auctionId);

  await createAuditLog({
    actorId: actor.id,
    actorName: actor.fullName,
    action: 'AUCTION_PARTICIPANTS_IMPORTED',
    entity: 'Auction',
    entityId: auctionId,
    details: {
      eligibilityMode,
      mode,
      added: fresh.length,
      skipped,
      removed,
      rejected: input.parsed?.rejected.length ?? 0,
      duplicatesInFile: input.parsed?.duplicates ?? 0,
      total,
    },
  });

  return {
    added: fresh.length,
    skipped,
    removed,
    duplicatesInFile: input.parsed?.duplicates ?? 0,
    rejected: input.parsed?.rejected ?? [],
    total,
  };
}

/** Removes every participant from an auction. */
export async function clearParticipants(
  auctionId: string,
  actor: { id: string; fullName: string }
): Promise<number> {
  const { count } = await prisma.auctionParticipant.deleteMany({ where: { auctionId } });

  await createAuditLog({
    actorId: actor.id,
    actorName: actor.fullName,
    action: 'AUCTION_PARTICIPANTS_CLEARED',
    entity: 'Auction',
    entityId: auctionId,
    details: { removed: count },
  });

  return count;
}

/**
 * Bidders who have already bid on this auction but whom its list now turns away.
 *
 * Restricting an auction that is already running, blocking somebody from one,
 * or editing the list under it can strand people who have paid for bids. The
 * number is surfaced in the admin so that is a decision rather than an accident.
 */
export async function turnedAwayBidderCount(auction: AuctionEligibility): Promise<number> {
  if (!isListMode(auction.eligibilityMode)) return 0;

  const bids = await prisma.bid.findMany({
    where: { auctionId: auction.id, status: { in: ['ACTIVE', 'PENDING_PAYMENT'] } },
    select: { bidder: { select: { phoneNumber: true } } },
    distinct: ['bidderId'],
  });

  return (await turnedAwayPhones(auction, bids.map((bid) => bid.bidder.phoneNumber))).size;
}

/** Which of these numbers the auction's list turns away. */
export async function turnedAwayPhones(
  auction: AuctionEligibility,
  phoneNumbers: string[]
): Promise<Set<string>> {
  if (!isListMode(auction.eligibilityMode) || phoneNumbers.length === 0) return new Set();

  const listed = await existingNumbers(auction.id);
  return new Set(
    phoneNumbers.filter((phone) => listTurnsAway(auction.eligibilityMode, listed.has(phone)))
  );
}

/**
 * Copies a list onto another auction — used when a re-auction round is opened,
 * so an auction keeps inviting, or blocking, the same people across the whole
 * chain instead of quietly reopening to everyone.
 *
 * Takes the client to run on, so the caller can do this inside the transaction
 * that creates the new round: a round that exists without its list would be
 * one that turns away its own invitees, or lets its blocked bidders in.
 */
export async function copyParticipants(
  client: PrismaClientLike,
  fromAuctionId: string,
  toAuctionId: string,
  actorId?: string | null
): Promise<number> {
  const source = await client.auctionParticipant.findMany({
    where: { auctionId: fromAuctionId },
    select: { phoneNumber: true, fullName: true, note: true },
  });
  if (source.length === 0) return 0;

  await client.auctionParticipant.createMany({
    data: source.map((entry) => ({
      auctionId: toAuctionId,
      phoneNumber: entry.phoneNumber,
      fullName: entry.fullName,
      note: entry.note,
      source: 'INHERITED',
      addedById: actorId ?? null,
    })),
  });

  return source.length;
}

/**
 * Reads an uploaded file into entries.
 *
 * CSV and plain text are parsed directly; `.xlsx` goes through the reader in
 * `xlsx-reader.ts`, loaded on demand so the mini-app bundle never pulls it in.
 * Only the first worksheet is read — a workbook with the list on a second tab
 * comes back empty, which the caller reports rather than importing nothing
 * silently.
 */
export async function readParticipantFile(file: File): Promise<ParsedList> {
  const name = 'name' in file ? String(file.name).toLowerCase() : '';

  if (name.endsWith('.xlsx') || name.endsWith('.xlsm')) {
    const { readXlsxRows } = await import('./xlsx-reader');
    return rowsToEntries(readXlsxRows(await file.arrayBuffer()));
  }

  return parseParticipantText(await file.text());
}
