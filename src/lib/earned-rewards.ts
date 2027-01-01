import { Prisma } from '@prisma/client';
import prisma from './prisma';
import type { TxClient } from './db-lock';
import { earnedBalance, earnedConfigFrom } from './earned-bids';
import { grantExpiry } from './earned-rules';
import type {
  RewardEffects,
  RewardPreview,
  RewardRecipient,
  RewardRecipients,
  RewardTerms,
} from './earned-reward-rules';
import { notify } from './notifications';
import { getSettings } from './settings';
import type { Language } from './types';

/**
 * Rewards: free bids an operator gives customers directly, outside the earning
 * rules — the same number to everyone on a list.
 *
 * A reward is always one person's request and another person's decision. No
 * setting switches that off, unlike the maker-checker on a single wallet's
 * adjustment, because one file here credits thousands of customers at once.
 * `recordReward` stores it alongside the request, `grantReward` credits it in
 * the transaction that approves the request (both called from `approvals.ts`
 * and the rewards route), and the customers are told afterwards.
 *
 * Like an operator's adjustment, a reward does not count towards the earning
 * caps and works while earning is switched off: those govern what partners'
 * events are worth, not what the business decides to give away.
 */

// SQL Server refuses a statement carrying more than 2100 parameters, so long
// lists are stored and looked up a piece at a time. A recipient is four columns.
const INSERT_CHUNK = 200;
const LOOKUP_CHUNK = 1_000;

/**
 * Customers credited by one statement. At about five thousand rows SQL Server
 * trades a statement's row locks for a lock on the whole table, which would
 * hold up everyone else's free bids until the approval commits.
 */
const GRANT_CHUNK = 2_000;

function* inChunks<T>(rows: T[], size: number): Generator<T[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

// --------------------------------------
// REQUESTING
// --------------------------------------

/** How many of the listed recipients come back in a preview. */
const SAMPLE_SIZE = 5;
const REJECTED_SHOWN = 20;

/**
 * What approving a reward brings with it, told to its maker and its checker
 * alike: ten thousand text messages are part of the decision too.
 */
export async function rewardEffects(): Promise<RewardEffects> {
  const [settings, template] = await Promise.all([
    getSettings(),
    prisma.notificationTemplate.findUnique({
      where: { code: 'EARNED_BIDS_REWARD' },
      select: { active: true },
    }),
  ]);
  const config = earnedConfigFrom(settings);
  return {
    validityDays: config.validityDays,
    notifies:
      config.notifyOnGrant && Boolean(settings['notifications.enabled']) && Boolean(template?.active),
  };
}

/** What a reward would do, for its maker to check before sending it. Stores nothing. */
export async function previewReward(
  terms: RewardTerms,
  list: RewardRecipients,
  duplicates: number
): Promise<RewardPreview> {
  const effects = await rewardEffects();

  let opened = 0;
  let barred = 0;
  for (const chunk of inChunks(list.recipients, LOOKUP_CHUNK)) {
    const bidders = await prisma.bidder.findMany({
      where: { phoneNumber: { in: chunk.map((recipient) => recipient.phoneNumber) } },
      select: { status: true },
    });
    opened += bidders.length;
    barred += bidders.filter((bidder) => bidder.status !== 'ACTIVE').length;
  }

  const customers = list.recipients.length;
  return {
    ...effects,
    customers,
    bidsPerCustomer: terms.bidsPerCustomer,
    totalBids: customers * terms.bidsPerCustomer,
    reason: terms.reason,
    sample: list.recipients.slice(0, SAMPLE_SIZE),
    duplicates,
    rejected: list.rejected.slice(0, REJECTED_SHOWN),
    rejectedTotal: list.rejected.length,
    doubledUp: list.doubledUp,
    notOpened: customers - opened,
    barred,
  };
}

/**
 * Stores a reward and everyone it is for, in the transaction that raises its
 * request. The recipients are never edited afterwards: what the checker reads
 * is what gets credited.
 */
export async function recordReward(
  tx: TxClient,
  input: { id: string; changeId: string; terms: RewardTerms; recipients: RewardRecipient[] }
): Promise<void> {
  await tx.earnedBidReward.create({
    data: {
      id: input.id,
      changeId: input.changeId,
      reason: input.terms.reason,
      bidsPerCustomer: input.terms.bidsPerCustomer,
    },
  });
  for (const chunk of inChunks(input.recipients, INSERT_CHUNK)) {
    await tx.earnedBidRewardRecipient.createMany({
      data: chunk.map(({ phoneNumber, fullName }) => ({ rewardId: input.id, phoneNumber, fullName })),
    });
  }
}

// --------------------------------------
// GRANTING
// --------------------------------------

/**
 * Credits everyone a reward is for.
 *
 * Runs in the transaction that records the approval, so the free bids and the
 * decision commit together or not at all: a failure half way leaves the
 * request pending with nobody credited, and an approved one can never be
 * credited again. No wallet lock is taken, because a new batch does not depend
 * on what the wallet already holds.
 */
export async function grantReward(
  tx: TxClient,
  rewardId: string,
  approver: { id: string; name?: string | null }
): Promise<void> {
  const reward = await tx.earnedBidReward.findUnique({
    where: { id: rewardId },
    select: { reason: true, bidsPerCustomer: true, changeId: true },
  });
  if (!reward) throw new Error('This reward no longer exists.');
  const { reason, bidsPerCustomer, changeId } = reward;

  const config = earnedConfigFrom(await getSettings());
  const now = new Date();
  const expiresAt = grantExpiry(now, config.validityDays);

  // Copied inside the database instead of through createMany. The batches differ
  // only in whose they are, and SQL Server already holds that list: sending ten
  // thousand of them back to it as parameters took seventeen seconds, and this
  // takes about one.
  let customers = 0;
  for (;;) {
    const credited = await tx.$executeRaw`
      INSERT INTO [EarnedBidGrant]
        ([id], [phoneNumber], [source], [status], [granted], [consumed], [remaining], [revoked],
         [expiresAt], [rewardId], [note], [createdById], [createdAt], [updatedAt])
      SELECT
        LOWER(CONVERT(NVARCHAR(36), NEWID())), [phoneNumber], 'REWARD', 'ACTIVE',
        ${bidsPerCustomer}, 0, ${bidsPerCustomer}, 0,
        ${expiresAt ? Prisma.sql`CAST(${expiresAt} AS DATETIME2)` : Prisma.sql`NULL`},
        [rewardId], ${reason}, ${approver.id},
        CAST(${now} AS DATETIME2), CAST(${now} AS DATETIME2)
      FROM [EarnedBidRewardRecipient]
      WHERE [rewardId] = ${rewardId}
      ORDER BY [phoneNumber]
      OFFSET ${customers} ROWS FETCH NEXT ${GRANT_CHUNK} ROWS ONLY`;
    customers += credited;
    if (credited < GRANT_CHUNK) break;
  }

  if (config.notifyOnGrant) {
    await tx.earnedBidReward.update({ where: { id: rewardId }, data: { messagesDue: true } });
  }

  await tx.auditLog.create({
    data: {
      actorId: approver.id,
      actorName: approver.name ?? null,
      actorType: 'ADMIN',
      action: 'EARNED_BIDS_REWARD_GRANTED',
      entity: 'EarnedBidReward',
      entityId: rewardId,
      details: JSON.stringify({
        customers,
        bidsPerCustomer,
        totalBids: customers * bidsPerCustomer,
        reason,
        changeId,
      }),
    },
  });
}

// --------------------------------------
// TELLING THE CUSTOMERS
// --------------------------------------

const MESSAGE_BATCH = 100;

const VALID_UNTIL: Record<Language, (date: string) => string> = {
  en: (date) => `Valid until ${date}.`,
  am: (date) => `የሚያገለግለው እስከ ${date} ድረስ ነው።`,
};

/**
 * Texts every rewarded customer who has not been told yet, and returns how
 * many messages went out.
 *
 * Each recipient is marked just before their message goes, so a second process
 * working through the same reward skips them, and a run cut short is picked up
 * where it stopped. The cost is that a crash between the two loses that one
 * message; the free bids are in the wallet either way.
 */
export async function sendRewardMessages(): Promise<number> {
  const config = earnedConfigFrom(await getSettings());
  let sent = 0;

  for (;;) {
    const reward = await prisma.earnedBidReward.findFirst({
      where: { messagesDue: true },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        bidsPerCustomer: true,
        // One approval grants every batch, so they all share this expiry.
        grants: { select: { expiresAt: true }, take: 1 },
      },
    });
    if (!reward) return sent;

    const waiting = await prisma.earnedBidRewardRecipient.findMany({
      where: { rewardId: reward.id, notifiedAt: null },
      orderBy: { phoneNumber: 'asc' },
      take: MESSAGE_BATCH,
      select: { id: true, phoneNumber: true },
    });
    if (waiting.length === 0) {
      await prisma.earnedBidReward.update({
        where: { id: reward.id },
        data: { messagesDue: false },
      });
      continue;
    }

    const bidders = await prisma.bidder.findMany({
      where: { phoneNumber: { in: waiting.map((recipient) => recipient.phoneNumber) } },
      select: { id: true, phoneNumber: true, language: true },
    });
    const byPhone = new Map(bidders.map((bidder) => [bidder.phoneNumber, bidder]));
    const expiresAt = reward.grants[0]?.expiresAt?.toLocaleDateString('en-GB');

    for (const { id, phoneNumber } of waiting) {
      const claimed = await prisma.earnedBidRewardRecipient.updateMany({
        where: { id, notifiedAt: null },
        data: { notifiedAt: new Date() },
      });
      if (claimed.count === 0) continue;

      const bidder = byPhone.get(phoneNumber);
      const language: Language = bidder?.language === 'am' ? 'am' : 'en';
      const balance = await earnedBalance(phoneNumber);
      const result = await notify({
        code: 'EARNED_BIDS_REWARD',
        recipient: phoneNumber,
        language,
        bidderId: bidder?.id,
        vars: {
          bank: config.copy.bankName,
          bids: reward.bidsPerCustomer,
          balance: balance.available,
          validity: expiresAt ? VALID_UNTIL[language](expiresAt) : '',
        },
      });
      if (result.sent) sent += 1;
    }
  }
}

let sending = false;

/**
 * Sends whatever messages are owed, in the background. Called when a reward is
 * approved and again by every maintenance pass, which is what finishes the job
 * if the server stops part way. Never throws and is never awaited, so an SMS
 * outage can neither hold up an approval nor stall the settlement of auctions.
 */
export function startRewardMessages(): void {
  if (sending) return;
  sending = true;
  void sendRewardMessages()
    .catch((error) => {
      console.error('[earned-rewards] sending messages failed', error);
    })
    .finally(() => {
      sending = false;
    });
}

// --------------------------------------
// READ MODELS
// --------------------------------------

const REWARD_SELECT = {
  id: true,
  reason: true,
  bidsPerCustomer: true,
  createdAt: true,
  change: {
    select: {
      status: true,
      comment: true,
      decidedAt: true,
      createdBy: { select: { fullName: true } },
      approvedBy: { select: { fullName: true } },
    },
  },
  _count: { select: { recipients: true } },
} satisfies Prisma.EarnedBidRewardSelect;

export interface RewardView {
  id: string;
  reason: string;
  bidsPerCustomer: number;
  customers: number;
  /** Free bids from this reward already used on auctions. */
  played: number;
  /** The request's own status: PENDING | APPROVED | REJECTED | CANCELLED. */
  status: string;
  requestedBy: string;
  requestedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  comment: string | null;
}

function viewOf(
  row: Prisma.EarnedBidRewardGetPayload<{ select: typeof REWARD_SELECT }>,
  played: number
): RewardView {
  return {
    id: row.id,
    reason: row.reason,
    bidsPerCustomer: row.bidsPerCustomer,
    customers: row._count.recipients,
    played,
    status: row.change.status,
    requestedBy: row.change.createdBy.fullName,
    requestedAt: row.createdAt,
    decidedBy: row.change.approvedBy?.fullName ?? null,
    decidedAt: row.change.decidedAt,
    comment: row.change.comment,
  };
}

/** Rewards requested, newest first, whatever became of them. */
export async function listRewards(
  page: number,
  pageSize: number
): Promise<{ rewards: RewardView[]; total: number }> {
  const [rows, total] = await Promise.all([
    prisma.earnedBidReward.findMany({
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: REWARD_SELECT,
    }),
    prisma.earnedBidReward.count(),
  ]);

  const usage = await prisma.earnedBidGrant.groupBy({
    by: ['rewardId'],
    where: { rewardId: { in: rows.map((row) => row.id) } },
    _sum: { consumed: true },
  });
  const played = new Map(usage.map((row) => [row.rewardId, row._sum.consumed ?? 0]));

  return { rewards: rows.map((row) => viewOf(row, played.get(row.id) ?? 0)), total };
}

export interface RewardRecipientView extends RewardRecipient {
  /** The bidder behind the number, once they have opened GuessLow. */
  bidder: { id: string; fullName: string | null; status: string } | null;
  /** Their batch from this reward, once it is approved. */
  grant: { consumed: number; remaining: number } | null;
}

/** One reward and a page of the customers it is for, or null if there is no such reward. */
export async function rewardDetail(
  id: string,
  page: number,
  pageSize: number
): Promise<{ reward: RewardView; recipients: RewardRecipientView[] } | null> {
  const [row, usage, rows] = await Promise.all([
    prisma.earnedBidReward.findUnique({ where: { id }, select: REWARD_SELECT }),
    prisma.earnedBidGrant.aggregate({ where: { rewardId: id }, _sum: { consumed: true } }),
    prisma.earnedBidRewardRecipient.findMany({
      where: { rewardId: id },
      orderBy: { phoneNumber: 'asc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { phoneNumber: true, fullName: true },
    }),
  ]);
  if (!row) return null;

  const phoneNumber = { in: rows.map((recipient) => recipient.phoneNumber) };
  const [bidders, grants] = await Promise.all([
    prisma.bidder.findMany({
      where: { phoneNumber },
      select: { id: true, phoneNumber: true, fullName: true, status: true },
    }),
    prisma.earnedBidGrant.findMany({
      where: { rewardId: id, phoneNumber },
      select: { phoneNumber: true, consumed: true, remaining: true },
    }),
  ]);
  const bidderOf = new Map(bidders.map((bidder) => [bidder.phoneNumber, bidder]));
  const grantOf = new Map(grants.map((grant) => [grant.phoneNumber, grant]));

  return {
    reward: viewOf(row, usage._sum.consumed ?? 0),
    recipients: rows.map((recipient) => ({
      ...recipient,
      bidder: bidderOf.get(recipient.phoneNumber) ?? null,
      grant: grantOf.get(recipient.phoneNumber) ?? null,
    })),
  };
}
