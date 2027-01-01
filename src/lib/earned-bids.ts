import { createHmac, hkdfSync } from 'node:crypto';
import { Prisma } from '@prisma/client';
import prisma from './prisma';
import { requireSecret } from './secrets';
import { getSettings, type SettingsMap } from './settings';
import { createAuditLog, sanitizeDetails } from './audit-log';
import { notify } from './notifications';
import { acquireAppLock, type TxClient } from './db-lock';
import { parseEthiopianMobile, toNum } from './format';
import {
  CAP_WINDOW_DAYS,
  DAY_MS,
  applyCaps,
  describeRule,
  grantExpiry,
  maskAccount,
  pickDepositRule,
  pickReferralRule,
  ruleIsLive,
  spendOrder,
  type EarningCaps,
  type EarningEventStatus,
  type EarningPartner,
  type EarningReasonCode,
  type EarningRuleInput,
  type EarningRuleLike,
  type EarningSource,
  type RuleCopyContext,
} from './earned-rules';
import type { Language } from './types';

/**
 * Earned bids: free bids customers earn outside GuessLow and spend on EARNED
 * auctions.
 *
 * Two partners tell us when something worth rewarding happened — core banking
 * when money arrives in a customer's account from another bank, the referral
 * app when someone a customer referred opens or activates an account. Each notification is
 * recorded once as an `EarningEvent`, judged against the configured rules and
 * caps, and — if it earned anything — becomes an `EarnedBidGrant`: a batch of
 * free bids in the customer's wallet, keyed by phone number.
 *
 * Bidding on an EARNED auction spends one free bid instead of charging a fee.
 * The spend happens inside the transaction that records the bid, exactly as a
 * carried-over re-auction credit does, so a bid that fails to record hands its
 * free bid back by rolling back with it.
 */

// --------------------------------------
// CONFIGURATION
// --------------------------------------

export interface EarnedConfig {
  enabled: boolean;
  depositsEnabled: boolean;
  referralsEnabled: boolean;
  /** 0 = free bids never expire. */
  validityDays: number;
  caps: EarningCaps;
  /** Bank codes whose deposits do not count — normally the bank's own. */
  excludedSourceBanks: string[];
  returnBidsOnCancel: boolean;
  notifyOnGrant: boolean;
  copy: RuleCopyContext;
}

const nonNegativeInt = (value: unknown) => Math.max(0, Math.trunc(Number(value) || 0));

export function earnedConfigFrom(settings: SettingsMap): EarnedConfig {
  return {
    enabled: Boolean(settings['earned.enabled']),
    depositsEnabled: Boolean(settings['earned.depositsEnabled']),
    referralsEnabled: Boolean(settings['earned.referralsEnabled']),
    validityDays: nonNegativeInt(settings['earned.validityDays']),
    caps: {
      maxDepositRewardsPerDay: nonNegativeInt(settings['earned.maxDepositRewardsPerDay']),
      maxBidsPerMonth: nonNegativeInt(settings['earned.maxBidsPerMonth']),
      maxReferralRewardsPerMonth: nonNegativeInt(settings['earned.maxReferralRewardsPerMonth']),
    },
    excludedSourceBanks: String(settings['earned.excludedSourceBanks'] || '')
      .split(',')
      .map((code) => code.trim().toUpperCase())
      .filter(Boolean),
    returnBidsOnCancel: Boolean(settings['earned.returnBidsOnCancel']),
    notifyOnGrant: Boolean(settings['notifications.onEarnedBids']),
    copy: {
      currency: String(settings['platform.currency'] || 'ETB'),
      bankName: String(settings['earned.bankName'] || 'NIB'),
      referralAppName: String(settings['earned.referralAppName'] || 'NIBtera Super App'),
    },
  };
}

// --------------------------------------
// RULES
// --------------------------------------

export interface EarningRuleRow extends EarningRuleLike {
  createdAt: Date;
  updatedAt: Date;
}

function mapRule(row: {
  id: string;
  source: string;
  name: string;
  minAmount: Prisma.Decimal | null;
  maxAmount: Prisma.Decimal | null;
  bidsAwarded: number;
  active: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): EarningRuleRow {
  return {
    id: row.id,
    source: row.source,
    name: row.name,
    minAmount: row.minAmount === null ? null : toNum(row.minAmount),
    maxAmount: row.maxAmount === null ? null : toNum(row.maxAmount),
    bidsAwarded: row.bidsAwarded,
    active: row.active,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// Read on every partner call and on every mini-app page that shows "how to
// earn", but changed rarely — the same trade the settings cache makes.
let rulesCache: { value: EarningRuleRow[]; expiresAt: number } | null = null;
const RULES_CACHE_MS = 15_000;

export function invalidateEarningRulesCache() {
  rulesCache = null;
}

/** Every rule, active or not, newest first. */
export async function loadEarningRules(force = false): Promise<EarningRuleRow[]> {
  if (!force && rulesCache && rulesCache.expiresAt > Date.now()) return rulesCache.value;
  const rows = await prisma.earningRule.findMany({ orderBy: { createdAt: 'desc' } });
  const value = rows.map(mapRule);
  rulesCache = { value, expiresAt: Date.now() + RULES_CACHE_MS };
  return value;
}

export class EarningRuleError extends Error {}

type Actor = { id: string; name?: string | null };
type ChangeRef = { changeId?: string; requestedById?: string };

function ruleData(rule: EarningRuleInput) {
  return {
    source: rule.source,
    name: rule.name,
    minAmount: rule.minAmount,
    maxAmount: rule.maxAmount,
    bidsAwarded: rule.bidsAwarded,
    active: rule.active,
    startsAt: rule.startsAt,
    endsAt: rule.endsAt,
  };
}

/** A rule as a plain object — what an approval request carries and the audit log records. */
export function serializeRuleInput(rule: EarningRuleInput) {
  return {
    ...ruleData(rule),
    startsAt: rule.startsAt?.toISOString() ?? null,
    endsAt: rule.endsAt?.toISOString() ?? null,
  };
}

export function ruleInputFromRow(row: EarningRuleLike): EarningRuleInput {
  return {
    source: row.source as EarningSource,
    name: row.name,
    minAmount: row.minAmount,
    maxAmount: row.maxAmount,
    bidsAwarded: row.bidsAwarded,
    active: row.active,
    startsAt: row.startsAt ? new Date(row.startsAt) : null,
    endsAt: row.endsAt ? new Date(row.endsAt) : null,
  };
}

export async function createEarningRule(rule: EarningRuleInput, actor: Actor, ref: ChangeRef = {}) {
  const created = await prisma.earningRule.create({
    data: { ...ruleData(rule), createdById: ref.requestedById ?? actor.id },
    select: { id: true },
  });
  invalidateEarningRulesCache();
  await createAuditLog({
    actorId: actor.id,
    actorName: actor.name,
    action: 'EARNING_RULE_CREATED',
    entity: 'EarningRule',
    entityId: created.id,
    details: { ...serializeRuleInput(rule), ...ref },
  });
  return created;
}

export async function updateEarningRule(
  id: string,
  rule: EarningRuleInput,
  actor: Actor,
  ref: ChangeRef = {}
) {
  const existing = await prisma.earningRule.findUnique({ where: { id } });
  if (!existing) throw new EarningRuleError('That earning rule no longer exists.');
  if (existing.source !== rule.source) {
    throw new EarningRuleError('A rule cannot switch between deposits and referrals — create a new rule instead.');
  }
  await prisma.earningRule.update({ where: { id }, data: ruleData(rule) });
  invalidateEarningRulesCache();
  await createAuditLog({
    actorId: actor.id,
    actorName: actor.name,
    action: 'EARNING_RULE_UPDATED',
    entity: 'EarningRule',
    entityId: id,
    details: {
      previous: serializeRuleInput(ruleInputFromRow(mapRule(existing))),
      next: serializeRuleInput(rule),
      ...ref,
    },
  });
}

/**
 * Removes a rule nobody has earned under yet. One that has granted free bids
 * stays on record — every event and batch points at it — and is switched off
 * instead.
 */
export async function deleteEarningRule(id: string, actor: Actor, ref: ChangeRef = {}) {
  const existing = await prisma.earningRule.findUnique({
    where: { id },
    include: { _count: { select: { events: true, grants: true } } },
  });
  if (!existing) throw new EarningRuleError('That earning rule no longer exists.');
  if (existing._count.events > 0 || existing._count.grants > 0) {
    throw new EarningRuleError(
      'Customers have already earned free bids under this rule, so it stays on record. Switch it off instead.'
    );
  }
  await prisma.earningRule.delete({ where: { id } });
  invalidateEarningRulesCache();
  await createAuditLog({
    actorId: actor.id,
    actorName: actor.name,
    action: 'EARNING_RULE_DELETED',
    entity: 'EarningRule',
    entityId: id,
    details: { ...serializeRuleInput(ruleInputFromRow(mapRule(existing))), ...ref },
  });
}

/** Whether a rule may be deleted outright, for the admin to offer the right button. */
export async function ruleUsage(ids: string[]): Promise<Record<string, number>> {
  if (ids.length === 0) return {};
  const rows = await prisma.earningEvent.groupBy({
    by: ['ruleId'],
    where: { ruleId: { in: ids } },
    _count: { _all: true },
  });
  return Object.fromEntries(rows.map((row) => [row.ruleId as string, row._count._all]));
}

function ruleSnapshot(rule: EarningRuleLike) {
  return JSON.stringify({
    id: rule.id,
    name: rule.name,
    source: rule.source,
    minAmount: rule.minAmount,
    maxAmount: rule.maxAmount,
    bidsAwarded: rule.bidsAwarded,
    startsAt: rule.startsAt ? new Date(rule.startsAt).toISOString() : null,
    endsAt: rule.endsAt ? new Date(rule.endsAt).toISOString() : null,
  });
}

/** "How to earn" lines for the mini-app, one per live rule, most generous first. */
export async function howToEarn(lang: Language = 'en'): Promise<string[]> {
  const settings = await getSettings();
  const config = earnedConfigFrom(settings);
  if (!config.enabled) return [];

  const now = new Date();
  const rules = (await loadEarningRules()).filter((rule) => {
    if (!ruleIsLive(rule, now)) return false;
    if (rule.source === 'DEPOSIT') return config.depositsEnabled;
    if (rule.source === 'REFERRAL') return config.referralsEnabled;
    return false;
  });

  return rules
    .sort((a, b) =>
      a.source !== b.source
        ? a.source === 'DEPOSIT'
          ? -1
          : 1
        : (a.minAmount ?? 0) - (b.minAmount ?? 0)
    )
    .map((rule) => describeRule(rule, config.copy, lang));
}

// --------------------------------------
// THE WALLET
// --------------------------------------

/**
 * Serialises everything that reads a customer's earning history and then
 * writes to it — an event judged against the caps, a reversal, an operator's
 * adjustment. Bidding does not take it: spending is one conditional UPDATE and
 * needs no lock, and keeping bidding on its single (auction, bidder) lock is
 * what keeps `db-lock.ts`'s one-lock-per-transaction rule true.
 */
export function walletLock(phoneNumber: string): string {
  return `guesslow:earn:${phoneNumber}`;
}

export interface EarnedBalance {
  /** Free bids that can be spent right now. */
  available: number;
  /** When the soonest-expiring of them lapses, or null if none of them ever do. */
  nextExpiry: string | null;
  /** How many lapse at `nextExpiry`. */
  expiringCount: number;
}

const EMPTY_BALANCE: EarnedBalance = { available: 0, nextExpiry: null, expiringCount: 0 };

function liveGrantWhere(phoneNumber: string, now: Date): Prisma.EarnedBidGrantWhereInput {
  return {
    phoneNumber,
    status: 'ACTIVE',
    remaining: { gt: 0 },
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
  };
}

export async function earnedBalance(
  phoneNumber: string | null | undefined,
  client: TxClient = prisma
): Promise<EarnedBalance> {
  if (!phoneNumber) return EMPTY_BALANCE;
  const now = new Date();
  const grants = await client.earnedBidGrant.findMany({
    where: liveGrantWhere(phoneNumber, now),
    select: { remaining: true, expiresAt: true },
  });
  if (grants.length === 0) return EMPTY_BALANCE;

  const available = grants.reduce((sum, grant) => sum + grant.remaining, 0);
  const expiring = grants.filter((grant) => grant.expiresAt);
  if (expiring.length === 0) return { available, nextExpiry: null, expiringCount: 0 };

  const soonest = Math.min(...expiring.map((grant) => grant.expiresAt!.getTime()));
  const expiringCount = expiring
    .filter((grant) => grant.expiresAt!.getTime() === soonest)
    .reduce((sum, grant) => sum + grant.remaining, 0);
  return { available, nextExpiry: new Date(soonest).toISOString(), expiringCount };
}

/**
 * Spends one free bid from the customer's wallet, soonest-expiring batch first,
 * and returns the batch it came from — or null when there is nothing to spend.
 *
 * Each attempt is a conditional `remaining > 0` decrement, so two bids racing
 * for the last free bid cannot both have it; the loser simply moves on to the
 * next batch, or comes back empty. Pass the bid's transaction as `client` so a
 * bid that never records gives its free bid back on rollback.
 */
export async function claimEarnedBid(
  phoneNumber: string,
  client: TxClient = prisma
): Promise<string | null> {
  const now = new Date();
  const candidates = await client.earnedBidGrant.findMany({
    where: liveGrantWhere(phoneNumber, now),
    select: { id: true, remaining: true, status: true, expiresAt: true, createdAt: true },
  });

  for (const grant of spendOrder(candidates, now)) {
    const claimed = await client.earnedBidGrant.updateMany({
      where: {
        id: grant.id,
        status: 'ACTIVE',
        remaining: { gt: 0 },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      data: { remaining: { decrement: 1 }, consumed: { increment: 1 } },
    });
    if (claimed.count > 0) return grant.id;
  }
  return null;
}

/**
 * Hands a spent free bid back when the bid it paid for never counted. If the
 * batch was revoked in the meantime — its deposit was reversed — the bid goes
 * to the revoked count instead, so a reversal cannot be undone by a failed bid.
 */
export async function releaseEarnedBid(grantId: string, client: TxClient = prisma): Promise<void> {
  const returned = await client.earnedBidGrant.updateMany({
    where: { id: grantId, status: 'ACTIVE', consumed: { gt: 0 } },
    data: { remaining: { increment: 1 }, consumed: { decrement: 1 } },
  });
  if (returned.count > 0) return;
  await client.earnedBidGrant.updateMany({
    where: { id: grantId, status: 'REVOKED', consumed: { gt: 0 } },
    data: { revoked: { increment: 1 }, consumed: { decrement: 1 } },
  });
}

/**
 * Takes a free bid from one specific batch again — for an operator reviving a
 * bid that was voided and released. False if that batch has nothing left.
 */
export async function reclaimEarnedBid(grantId: string, client: TxClient = prisma): Promise<boolean> {
  const now = new Date();
  const claimed = await client.earnedBidGrant.updateMany({
    where: {
      id: grantId,
      status: 'ACTIVE',
      remaining: { gt: 0 },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    data: { remaining: { decrement: 1 }, consumed: { increment: 1 } },
  });
  return claimed.count > 0;
}

// --------------------------------------
// PARTNER PAYLOADS
// --------------------------------------

export class EarningInputError extends Error {
  field: string;
  constructor(field: string, message: string) {
    super(message);
    this.field = field;
  }
}

/** A partner's own reference: what idempotency hangs on, so it is held to a strict shape. */
function readRef(body: Record<string, unknown>, field: string, required = true): string | null {
  const raw = body[field];
  if (raw === undefined || raw === null || raw === '') {
    if (required) throw new EarningInputError(field, `${field} is required.`);
    return null;
  }
  const value = String(raw).trim();
  if (!/^[A-Za-z0-9._:/-]{1,128}$/.test(value)) {
    throw new EarningInputError(
      field,
      `${field} must be 1–128 characters of letters, digits and . _ : / -`
    );
  }
  return value;
}

function readPhone(body: Record<string, unknown>, field: string): string {
  const raw = body[field];
  if (raw === undefined || raw === null || raw === '') {
    throw new EarningInputError(field, `${field} is required.`);
  }
  const phone = parseEthiopianMobile(String(raw));
  if (!phone) {
    throw new EarningInputError(
      field,
      `${field} must be the customer's Ethiopian mobile number, e.g. 0911234567 or 251911234567.`
    );
  }
  return phone;
}

/** Like `readPhone`, for a number the partner may leave out. */
function readOptionalPhone(body: Record<string, unknown>, field: string): string | null {
  const raw = body[field];
  if (raw === undefined || raw === null || raw === '') return null;
  return readPhone(body, field);
}

/**
 * A full account number, with any spaces, dashes or dots taken out. Digits
 * only, so a number masked before it was sent ("••••4321", "XXXX4321") is
 * refused instead of being taken for an identity many people share.
 */
function readAccountNumber(body: Record<string, unknown>, field: string): string | null {
  const raw = readShortText(body, field, 64);
  if (raw === null) return null;
  const digits = raw.replace(/[\s.-]/g, '');
  if (!/^\d{6,34}$/.test(digits)) {
    throw new EarningInputError(field, `${field} must be the full account number: 6–34 digits.`);
  }
  return digits;
}

function readDate(body: Record<string, unknown>, field: string): Date | null {
  const raw = body[field];
  if (raw === undefined || raw === null || raw === '') return null;
  const date = new Date(String(raw));
  if (Number.isNaN(date.getTime())) {
    throw new EarningInputError(field, `${field} must be an ISO-8601 date-time.`);
  }
  return date;
}

function readShortText(body: Record<string, unknown>, field: string, max = 64): string | null {
  const raw = body[field];
  if (raw === undefined || raw === null || raw === '') return null;
  const value = String(raw).trim();
  if (value.length > max) throw new EarningInputError(field, `${field} is too long (max ${max}).`);
  return value;
}

export interface DepositInput {
  transactionRef: string;
  phoneNumber: string;
  accountMasked: string | null;
  amount: number;
  currency: string | null;
  sourceBank: string | null;
  occurredAt: Date | null;
}

export function parseDepositPayload(body: Record<string, unknown>): DepositInput {
  const transactionRef = readRef(body, 'transactionRef')!;
  const phoneNumber = readPhone(body, 'phoneNumber');

  const amount = Number(body.amount);
  if (body.amount === undefined || body.amount === null || body.amount === '') {
    throw new EarningInputError('amount', 'amount is required.');
  }
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e12) {
    throw new EarningInputError('amount', 'amount must be a positive number.');
  }

  const currency = readShortText(body, 'currency', 8)?.toUpperCase() ?? null;
  return {
    transactionRef,
    phoneNumber,
    accountMasked: maskAccount(readShortText(body, 'accountNumber', 34)),
    amount: Math.round((amount + Number.EPSILON) * 100) / 100,
    currency,
    sourceBank: readShortText(body, 'sourceBank', 64),
    occurredAt: readDate(body, 'transactionTime'),
  };
}

/**
 * What happened to the referred customer's account. The referral app reports
 * the opening and, later, the activation of the same referral under the same
 * referralId; whichever arrives first earns, and the other is answered as a
 * retry of it. Anything else (a closure, say) is refused, never rewarded.
 */
export const REFERRAL_EVENT_TYPES = ['ACCOUNT_OPENED', 'ACCOUNT_ACTIVATED'] as const;
export type ReferralEventType = (typeof REFERRAL_EVENT_TYPES)[number];

function readReferralEventType(body: Record<string, unknown>): ReferralEventType {
  const raw = readShortText(body, 'eventType', 32);
  if (raw === null) return 'ACCOUNT_OPENED';
  const value = raw.toUpperCase();
  if (!(REFERRAL_EVENT_TYPES as readonly string[]).includes(value)) {
    throw new EarningInputError('eventType', `eventType must be one of ${REFERRAL_EVENT_TYPES.join(', ')}.`);
  }
  return value as ReferralEventType;
}

export interface ReferralInput {
  eventType: ReferralEventType;
  referralId: string;
  referrerPhone: string;
  /** Optional: the referral app may know the new customer only by their account. */
  refereePhone: string | null;
  /**
   * The new account's number in full. Held only while the request runs, to
   * key the referral on (`referralDedupeKey`); only the masked form is stored.
   */
  refereeAccountNumber: string | null;
  refereeAccountMasked: string | null;
  /** When the account was opened, else when it was activated; either may be unknown. */
  occurredAt: Date | null;
}

export function parseReferralPayload(body: Record<string, unknown>): ReferralInput {
  const eventType = readReferralEventType(body);
  const referralId = readRef(body, 'referralId')!;
  const referrerPhone = readPhone(body, 'referrerPhone');
  const refereePhone = readOptionalPhone(body, 'refereePhone');
  const refereeAccountNumber = readAccountNumber(body, 'refereeAccountNumber');
  // One of the two is what lets each referred person be rewarded only once.
  if (!refereePhone && !refereeAccountNumber) {
    throw new EarningInputError(
      'refereeAccountNumber',
      'refereeAccountNumber is required when refereePhone is not sent: one of them identifies the referred customer.'
    );
  }
  // Some accounts reach the referral app with no opening date; the activation
  // date stands in for it then.
  const openedAt = readDate(body, 'accountOpenedAt');
  const activatedAt = readDate(body, 'accountActivatedAt');
  return {
    eventType,
    referralId,
    referrerPhone,
    refereePhone,
    refereeAccountNumber,
    refereeAccountMasked: maskAccount(refereeAccountNumber),
    occurredAt: openedAt ?? activatedAt,
  };
}

/**
 * The referred person's account number as something to match on without
 * keeping it: an HMAC under a key derived from SESSION_SECRET, as the SMTP
 * password's key is. A plain hash would not do: account numbers are short and
 * patterned enough to recover from one by trying them all. The catch is the
 * password's too: rotating SESSION_SECRET changes every key, so a person
 * referred before a rotation is no longer recognised by account number after
 * it (by phone they still are).
 */
function refereeAccountKey(accountNumber: string): string {
  const key = Buffer.from(
    hkdfSync('sha256', requireSecret('SESSION_SECRET'), Buffer.alloc(0), 'guesslow/earned/referee-account/v1', 32)
  );
  return createHmac('sha256', key).update(accountNumber, 'utf8').digest('hex');
}

/**
 * What a referral is recorded on: the person referred, not the referral, so
 * whoever claims them first is the only one rewarded. The new account's
 * number identifies them when the referral app sends it, their phone when it
 * does not.
 */
export function referralDedupeKey(
  input: Pick<ReferralInput, 'refereePhone' | 'refereeAccountNumber'>
): string {
  if (input.refereeAccountNumber) return `REFERRAL:ACCT:${refereeAccountKey(input.refereeAccountNumber)}`;
  if (input.refereePhone) return `REFERRAL:${input.refereePhone}`;
  throw new EarningInputError('refereeAccountNumber', 'A referral needs refereeAccountNumber or refereePhone.');
}

export interface ReversalInput {
  transactionRef: string;
  reversalRef: string | null;
  reason: string | null;
}

export function parseReversalPayload(body: Record<string, unknown>): ReversalInput {
  return {
    transactionRef: readRef(body, 'transactionRef')!,
    reversalRef: readRef(body, 'reversalRef', false),
    reason: readShortText(body, 'reason', 300),
  };
}

// --------------------------------------
// RECORDING AN EVENT
// --------------------------------------

export interface EventOutcome {
  eventId: string;
  status: EarningEventStatus;
  reasonCode: EarningReasonCode | 'DUPLICATE_REFEREE' | null;
  message: string;
  bidsGranted: number;
  /** Bids from the batch expire at this time; null when they never do. */
  expiresAt: string | null;
  /** This exact event had already been recorded; nothing new happened. */
  replayed: boolean;
  /** A referral for a person someone else already referred: the event that got there first. */
  duplicateOf?: string;
}

interface Verdict {
  status: EarningEventStatus;
  reasonCode: EarningReasonCode | null;
  reason: string;
  bids: number;
  rule: EarningRuleRow | null;
}

function outcomeFromRow(
  row: {
    id: string;
    status: string;
    reasonCode: string | null;
    reason: string | null;
    bidsGranted: number;
    grants?: { expiresAt: Date | null }[];
  },
  replayed: boolean
): EventOutcome {
  return {
    eventId: row.id,
    status: row.status as EarningEventStatus,
    reasonCode: (row.reasonCode as EarningReasonCode | null) ?? null,
    message: row.reason ?? '',
    bidsGranted: row.bidsGranted,
    expiresAt: row.grants?.[0]?.expiresAt?.toISOString() ?? null,
    replayed,
  };
}

/**
 * The partner's payload as we keep it, for support to read back: account
 * numbers masked like the column they also land in, credentials stripped the
 * way the audit log strips them, and capped in size.
 */
function storablePayload(payload: Record<string, unknown>): string {
  const masked = Object.fromEntries(
    Object.entries(payload).map(([key, value]) => [
      key,
      /account/i.test(key) && (typeof value === 'string' || typeof value === 'number')
        ? maskAccount(value)
        : value,
    ])
  );
  return JSON.stringify(sanitizeDetails(masked)).slice(0, 8000);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

/** What a customer has earned inside each cap window, counted from our own records. */
async function usageFor(tx: TxClient, phoneNumber: string, now: Date) {
  const day = new Date(now.getTime() - DAY_MS);
  const month = new Date(now.getTime() - CAP_WINDOW_DAYS * DAY_MS);
  const rewarded = { phoneNumber, bidsGranted: { gt: 0 } };

  const depositRewardsToday = await tx.earningEvent.count({
    where: { ...rewarded, source: 'DEPOSIT', createdAt: { gte: day } },
  });
  const referralRewardsThisMonth = await tx.earningEvent.count({
    where: { ...rewarded, source: 'REFERRAL', createdAt: { gte: month } },
  });
  const monthTotal = await tx.earningEvent.aggregate({
    where: { ...rewarded, createdAt: { gte: month } },
    _sum: { bidsGranted: true },
  });

  return {
    depositRewardsToday,
    referralRewardsThisMonth,
    bidsThisMonth: monthTotal._sum.bidsGranted ?? 0,
  };
}

interface EventDraft {
  source: EarningSource;
  partner: EarningPartner;
  externalRef: string;
  dedupeKey: string;
  phoneNumber: string;
  refereePhone?: string | null;
  accountMasked: string | null;
  amount?: number | null;
  currency?: string | null;
  sourceBank?: string | null;
  occurredAt: Date | null;
  payload: Record<string, unknown>;
  ipAddress?: string | null;
  /**
   * Other rows that mean this event is already here. A referral can arrive
   * again under another identity: the same referralId with a different body,
   * or the same person by phone where this delivery is keyed on the account
   * number. Both must still be recognised.
   */
  alsoMatches?: Prisma.EarningEventWhereInput[];
}

const RECORDED_EVENT_INCLUDE = {
  grants: { select: { expiresAt: true }, take: 1 },
} satisfies Prisma.EarningEventInclude;

/**
 * The event as already recorded, if it is: the row with the same dedupe key,
 * or one matching `alsoMatches`. A row with the same partner reference wins,
 * so a retry is answered as a retry, not as somebody else's duplicate.
 */
async function findRecorded(draft: EventDraft) {
  if (!draft.alsoMatches?.length) {
    return prisma.earningEvent.findUnique({
      where: { dedupeKey: draft.dedupeKey },
      include: RECORDED_EVENT_INCLUDE,
    });
  }
  const rows = await prisma.earningEvent.findMany({
    where: { source: draft.source, OR: [{ dedupeKey: draft.dedupeKey }, ...draft.alsoMatches] },
    orderBy: { createdAt: 'asc' },
    take: 10,
    include: RECORDED_EVENT_INCLUDE,
  });
  return rows.find((row) => row.externalRef === draft.externalRef) ?? rows[0] ?? null;
}

/**
 * The shared spine of both event kinds: record once, judge under the wallet
 * lock, grant, then tell the customer. `judge` decides what the event is
 * worth before any cap; the caps are applied here so both kinds are held to
 * them the same way.
 */
async function recordEvent(
  draft: EventDraft,
  judge: (config: EarnedConfig, rules: EarningRuleRow[], now: Date) => Verdict
): Promise<EventOutcome> {
  const existing = await findRecorded(draft);
  if (existing) return replayOrDuplicate(existing, draft);

  const settings = await getSettings();
  const config = earnedConfigFrom(settings);
  const rules = await loadEarningRules();

  let created: { event: { id: string }; verdict: Verdict; expiresAt: Date | null };
  try {
    created = await prisma.$transaction(async (tx) => {
      await acquireAppLock(tx, walletLock(draft.phoneNumber));
      const now = new Date();

      let verdict = judge(config, rules, now);
      if (verdict.bids > 0) {
        const capped = applyCaps(
          draft.source,
          verdict.bids,
          config.caps,
          await usageFor(tx, draft.phoneNumber, now)
        );
        if (capped.reasonCode) {
          verdict = {
            ...verdict,
            bids: capped.bids,
            status: capped.bids > 0 ? 'GRANTED' : 'CAPPED',
            reasonCode: capped.reasonCode,
            reason: capped.reason ?? verdict.reason,
          };
        }
      }

      const expiresAt = verdict.bids > 0 ? grantExpiry(now, config.validityDays) : null;

      const event = await tx.earningEvent.create({
        data: {
          source: draft.source,
          partner: draft.partner,
          externalRef: draft.externalRef,
          dedupeKey: draft.dedupeKey,
          phoneNumber: draft.phoneNumber,
          refereePhone: draft.refereePhone ?? null,
          accountMasked: draft.accountMasked,
          amount: draft.amount ?? null,
          currency: draft.currency ?? null,
          sourceBank: draft.sourceBank ?? null,
          occurredAt: draft.occurredAt,
          status: verdict.status,
          reasonCode: verdict.reasonCode,
          reason: verdict.reason.slice(0, 500),
          bidsGranted: verdict.bids,
          ruleId: verdict.rule?.id ?? null,
          ruleSnapshot: verdict.rule ? ruleSnapshot(verdict.rule) : null,
          payload: storablePayload(draft.payload),
          ipAddress: draft.ipAddress ?? null,
        },
        select: { id: true },
      });

      if (verdict.bids > 0) {
        await tx.earnedBidGrant.create({
          data: {
            phoneNumber: draft.phoneNumber,
            source: draft.source,
            granted: verdict.bids,
            remaining: verdict.bids,
            expiresAt,
            eventId: event.id,
            ruleId: verdict.rule?.id ?? null,
          },
        });
      }

      return { event, verdict, expiresAt };
    });
  } catch (error) {
    // Two deliveries of the same event racing each other: the database let one
    // in, and this one is the retry. Answer with what the first one recorded.
    if (isUniqueViolation(error)) {
      const winner = await findRecorded(draft);
      if (winner) return replayOrDuplicate(winner, draft);
    }
    throw error;
  }

  const { event, verdict, expiresAt } = created;

  await createAuditLog({
    actorId: draft.partner,
    actorType: 'EXTERNAL',
    action: verdict.bids > 0 ? 'EARNED_BIDS_GRANTED' : 'EARNING_EVENT_RECORDED',
    entity: 'EarningEvent',
    entityId: event.id,
    details: {
      source: draft.source,
      externalRef: draft.externalRef,
      phone: draft.phoneNumber,
      status: verdict.status,
      reasonCode: verdict.reasonCode,
      bidsGranted: verdict.bids,
      ruleId: verdict.rule?.id,
      amount: draft.amount,
    },
    ipAddress: draft.ipAddress,
  });

  if (verdict.bids > 0 && config.notifyOnGrant) {
    await notifyGrant({
      source: draft.source,
      phoneNumber: draft.phoneNumber,
      bids: verdict.bids,
      amount: draft.amount ?? null,
      expiresAt,
      config,
    });
  }

  return {
    eventId: event.id,
    status: verdict.status,
    reasonCode: verdict.reasonCode,
    message: verdict.reason,
    bidsGranted: verdict.bids,
    expiresAt: expiresAt?.toISOString() ?? null,
    replayed: false,
  };
}

async function replayOrDuplicate(
  existing: {
    id: string;
    externalRef: string;
    status: string;
    reasonCode: string | null;
    reason: string | null;
    bidsGranted: number;
    grants?: { expiresAt: Date | null }[];
  },
  draft: EventDraft
): Promise<EventOutcome> {
  // Same reference: the partner retrying an event we already have.
  if (existing.externalRef === draft.externalRef) return outcomeFromRow(existing, true);

  // Same referee, different referral: somebody else referred this person first.
  await createAuditLog({
    actorId: draft.partner,
    actorType: 'EXTERNAL',
    action: 'EARNING_EVENT_DUPLICATE',
    entity: 'EarningEvent',
    entityId: existing.id,
    details: {
      source: draft.source,
      externalRef: draft.externalRef,
      phone: draft.phoneNumber,
      refereePhone: draft.refereePhone,
      refereeAccount: draft.accountMasked,
    },
    ipAddress: draft.ipAddress,
  });
  return {
    eventId: existing.id,
    status: 'NOT_ELIGIBLE',
    reasonCode: 'DUPLICATE_REFEREE',
    message: 'This customer was already referred; only the first referral earns free bids.',
    bidsGranted: 0,
    expiresAt: null,
    replayed: false,
    duplicateOf: existing.id,
  };
}

function notEligible(reasonCode: EarningReasonCode, reason: string): Verdict {
  return { status: 'NOT_ELIGIBLE', reasonCode, reason, bids: 0, rule: null };
}

/** Records a deposit from core banking and grants whatever it earns. */
export async function recordDeposit(
  input: DepositInput,
  meta: { payload: Record<string, unknown>; ipAddress?: string | null; partner?: EarningPartner }
): Promise<EventOutcome> {
  return recordEvent(
    {
      source: 'DEPOSIT',
      partner: meta.partner ?? 'CORE_BANKING',
      externalRef: input.transactionRef,
      dedupeKey: `DEPOSIT:${input.transactionRef}`,
      phoneNumber: input.phoneNumber,
      accountMasked: input.accountMasked,
      amount: input.amount,
      currency: input.currency,
      sourceBank: input.sourceBank,
      occurredAt: input.occurredAt,
      payload: meta.payload,
      ipAddress: meta.ipAddress,
    },
    (config, rules, now) => judgeDeposit(input, config, rules, now)
  );
}

/** What a deposit is worth before caps. Exported for the admin's rule simulator. */
export function judgeDeposit(
  input: Pick<DepositInput, 'amount' | 'currency' | 'sourceBank'>,
  config: EarnedConfig,
  rules: EarningRuleRow[],
  now: Date
): Verdict {
  if (!config.enabled) return notEligible('PROGRAM_OFF', 'Earned bids are switched off.');
  if (!config.depositsEnabled) {
    return notEligible('SOURCE_OFF', 'Deposits are not earning free bids at the moment.');
  }
  if (input.currency && input.currency !== config.copy.currency.toUpperCase()) {
    return notEligible(
      'CURRENCY_MISMATCH',
      `Only deposits in ${config.copy.currency} earn free bids; this one was in ${input.currency}.`
    );
  }
  if (input.sourceBank && config.excludedSourceBanks.includes(input.sourceBank.toUpperCase())) {
    return notEligible(
      'SOURCE_OFF',
      `Deposits from ${input.sourceBank} do not earn free bids — only transfers from other banks do.`
    );
  }

  const rule = pickDepositRule(rules, input.amount, now);
  if (!rule) {
    return notEligible(
      'BELOW_THRESHOLD',
      `A deposit of ${input.amount.toFixed(2)} ${config.copy.currency} does not reach any earning tier.`
    );
  }
  return {
    status: 'GRANTED',
    reasonCode: null,
    reason: `Matched "${rule.name}".`,
    bids: rule.bidsAwarded,
    rule,
  };
}

/** Records a referral from the referral app and rewards the referrer. */
export async function recordReferral(
  input: ReferralInput,
  meta: { payload: Record<string, unknown>; ipAddress?: string | null }
): Promise<EventOutcome> {
  return recordEvent(
    {
      source: 'REFERRAL',
      partner: 'REFERRAL_APP',
      externalRef: input.referralId,
      dedupeKey: referralDedupeKey(input),
      // The same referral, or the same person, may already be here under the
      // other key: a retry sent with a different body, or a referral recorded
      // by phone before the account number was sent with it.
      alsoMatches: [
        { externalRef: input.referralId },
        ...(input.refereePhone ? [{ refereePhone: input.refereePhone }] : []),
      ],
      phoneNumber: input.referrerPhone,
      refereePhone: input.refereePhone,
      accountMasked: input.refereeAccountMasked,
      occurredAt: input.occurredAt,
      payload: meta.payload,
      ipAddress: meta.ipAddress,
    },
    (config, rules, now) => judgeReferral(input, config, rules, now)
  );
}

export function judgeReferral(
  input: Pick<ReferralInput, 'referrerPhone' | 'refereePhone'>,
  config: EarnedConfig,
  rules: EarningRuleRow[],
  now: Date
): Verdict {
  if (!config.enabled) return notEligible('PROGRAM_OFF', 'Earned bids are switched off.');
  if (!config.referralsEnabled) {
    return notEligible('SOURCE_OFF', 'Referrals are not earning free bids at the moment.');
  }
  // Only checkable when the referee's phone is sent. Without it, keeping
  // customers from referring themselves is the referral app's job.
  if (input.refereePhone && input.referrerPhone === input.refereePhone) {
    return notEligible('SELF_REFERRAL', 'A customer cannot refer themselves.');
  }
  const rule = pickReferralRule(rules, now);
  if (!rule) return notEligible('SOURCE_OFF', 'No referral reward is configured right now.');
  return {
    status: 'GRANTED',
    reasonCode: null,
    reason: `Matched "${rule.name}".`,
    bids: rule.bidsAwarded,
    rule,
  };
}

export interface EarningPreview {
  status: EarningEventStatus;
  reasonCode: EarningReasonCode | null;
  reason: string;
  /** What the rule offers before any cap. */
  bidsBeforeCaps: number;
  /** What the customer would actually receive; equals the above when no phone was given. */
  bids: number;
  rule: { id: string; name: string } | null;
  /** Usage the caps were judged against, when a phone number was given. */
  usage?: { depositRewardsToday: number; referralRewardsThisMonth: number; bidsThisMonth: number };
  expiresAt: string | null;
}

/**
 * What an event would earn right now, without recording anything — the admin's
 * rule simulator. Runs the same judge the partner endpoints run, and the same
 * caps against the customer's real history when a phone number is given, so
 * what it shows is what a live event would do.
 */
export async function previewEarning(input: {
  source: EarningSource;
  amount?: number;
  currency?: string | null;
  sourceBank?: string | null;
  phoneNumber?: string | null;
  refereePhone?: string | null;
}): Promise<EarningPreview> {
  const config = earnedConfigFrom(await getSettings());
  const rules = await loadEarningRules(true);
  const now = new Date();

  const verdict =
    input.source === 'DEPOSIT'
      ? judgeDeposit(
          { amount: input.amount ?? 0, currency: input.currency ?? null, sourceBank: input.sourceBank ?? null },
          config,
          rules,
          now
        )
      : judgeReferral(
          { referrerPhone: input.phoneNumber ?? '', refereePhone: input.refereePhone ?? null },
          config,
          rules,
          now
        );

  let { status, reasonCode, reason } = verdict;
  let bids = verdict.bids;
  let usage: EarningPreview['usage'];
  if (verdict.bids > 0 && input.phoneNumber) {
    usage = await usageFor(prisma, input.phoneNumber, now);
    const capped = applyCaps(input.source, verdict.bids, config.caps, usage);
    if (capped.reasonCode) {
      bids = capped.bids;
      status = capped.bids > 0 ? 'GRANTED' : 'CAPPED';
      reasonCode = capped.reasonCode;
      reason = capped.reason ?? reason;
    }
  }

  return {
    status,
    reasonCode,
    reason,
    bidsBeforeCaps: verdict.bids,
    bids,
    rule: verdict.rule ? { id: verdict.rule.id, name: verdict.rule.name } : null,
    usage,
    expiresAt: bids > 0 ? (grantExpiry(now, config.validityDays)?.toISOString() ?? null) : null,
  };
}

async function notifyGrant(input: {
  source: EarningSource;
  phoneNumber: string;
  bids: number;
  amount: number | null;
  expiresAt: Date | null;
  config: EarnedConfig;
}) {
  try {
    const bidder = await prisma.bidder.findUnique({
      where: { phoneNumber: input.phoneNumber },
      select: { id: true, language: true },
    });
    const balance = await earnedBalance(input.phoneNumber);
    await notify({
      code: input.source === 'DEPOSIT' ? 'EARNED_BIDS_DEPOSIT' : 'EARNED_BIDS_REFERRAL',
      recipient: input.phoneNumber,
      language: bidder?.language === 'am' ? 'am' : 'en',
      bidderId: bidder?.id,
      vars: {
        bids: input.bids,
        amount: input.amount !== null ? input.amount.toFixed(2) : '',
        currency: input.config.copy.currency,
        balance: balance.available,
        expiry: input.expiresAt ? input.expiresAt.toLocaleDateString('en-GB') : '—',
        bank: input.config.copy.bankName,
      },
    });
  } catch (error) {
    // A messaging failure must never undo a grant that is already committed.
    console.error('[earned-bids] grant notification failed', error);
  }
}

// --------------------------------------
// REVERSALS
// --------------------------------------

export class EarningNotFoundError extends Error {}

export interface ReversalOutcome {
  eventId: string;
  bidsGranted: number;
  /** Free bids taken back out of the wallet by this reversal. */
  bidsRevoked: number;
  /** Free bids from the deposit already played before it was reversed; those stand. */
  bidsAlreadyUsed: number;
  reversedAt: string;
  replayed: boolean;
}

/**
 * Takes back the unspent free bids a deposit earned, once the bank reverses
 * it. Bids already played stand — a bid cannot be un-placed — and the outcome
 * says how many that was, so finance can see the exposure.
 *
 * Idempotent: reversing a reversed deposit returns the first reversal.
 */
export async function reverseDeposit(
  input: ReversalInput,
  actor: { id: string; name?: string | null; type: 'EXTERNAL' | 'ADMIN' },
  meta: { ipAddress?: string | null } = {}
): Promise<ReversalOutcome> {
  const event = await prisma.earningEvent.findUnique({
    where: { dedupeKey: `DEPOSIT:${input.transactionRef}` },
    select: { id: true, phoneNumber: true },
  });
  if (!event) {
    throw new EarningNotFoundError(`No deposit with transactionRef ${input.transactionRef} was recorded.`);
  }

  const result = await prisma.$transaction(async (tx) => {
    await acquireAppLock(tx, walletLock(event.phoneNumber));

    const fresh = await tx.earningEvent.findUniqueOrThrow({
      where: { id: event.id },
      select: { id: true, bidsGranted: true, bidsRevoked: true, reversedAt: true },
    });
    if (fresh.reversedAt) {
      return {
        eventId: fresh.id,
        bidsGranted: fresh.bidsGranted,
        bidsRevoked: fresh.bidsRevoked,
        reversedAt: fresh.reversedAt,
        replayed: true,
      };
    }

    const grants = await tx.earnedBidGrant.findMany({
      where: { eventId: fresh.id, status: 'ACTIVE' },
      select: { id: true },
    });

    // One statement per batch, so the count taken back is whatever was left at
    // that instant: SET evaluates every column against the row as it was, and
    // a bid spending from the batch at the same moment is either before this or
    // after it, never half of each.
    let taken = 0;
    for (const grant of grants) {
      const rows = await tx.$queryRaw<{ taken: number }[]>`
        UPDATE [EarnedBidGrant]
        SET [revoked] = [revoked] + [remaining],
            [remaining] = 0,
            [status] = 'REVOKED',
            [updatedAt] = SYSUTCDATETIME()
        OUTPUT deleted.[remaining] AS taken
        WHERE [id] = ${grant.id} AND [status] = 'ACTIVE'`;
      taken += Number(rows[0]?.taken ?? 0);
    }

    const reversedAt = new Date();
    await tx.earningEvent.update({
      where: { id: fresh.id },
      data: { reversedAt, reversalRef: input.reversalRef, bidsRevoked: taken },
    });

    return {
      eventId: fresh.id,
      bidsGranted: fresh.bidsGranted,
      bidsRevoked: taken,
      reversedAt,
      replayed: false,
    };
  });

  if (!result.replayed) {
    await createAuditLog({
      actorId: actor.id,
      actorName: actor.name,
      actorType: actor.type,
      action: 'EARNED_DEPOSIT_REVERSED',
      entity: 'EarningEvent',
      entityId: result.eventId,
      details: {
        transactionRef: input.transactionRef,
        reversalRef: input.reversalRef,
        reason: input.reason,
        phone: event.phoneNumber,
        bidsGranted: result.bidsGranted,
        bidsRevoked: result.bidsRevoked,
      },
      ipAddress: meta.ipAddress,
    });
  }

  return {
    eventId: result.eventId,
    bidsGranted: result.bidsGranted,
    bidsRevoked: result.bidsRevoked,
    bidsAlreadyUsed: Math.max(0, result.bidsGranted - result.bidsRevoked),
    reversedAt: result.reversedAt.toISOString(),
    replayed: result.replayed,
  };
}

// --------------------------------------
// MANUAL ADJUSTMENTS
// --------------------------------------

export class EarningAdjustmentError extends Error {}

export const MAX_MANUAL_ADJUSTMENT = 1000;

export interface AdjustmentInput {
  phoneNumber: string;
  kind: 'GRANT' | 'REVOKE';
  bids: number;
  note: string;
}

/** Validates an operator's adjustment before it is applied or sent for approval. */
export function parseAdjustment(body: Record<string, unknown>): AdjustmentInput {
  const phoneNumber = parseEthiopianMobile(String(body.phoneNumber ?? ''));
  if (!phoneNumber) throw new EarningAdjustmentError('Enter the customer’s mobile number.');

  const kind = body.kind === 'REVOKE' ? 'REVOKE' : body.kind === 'GRANT' ? 'GRANT' : null;
  if (!kind) throw new EarningAdjustmentError('Choose whether to add or take back free bids.');

  const bids = Math.trunc(Number(body.bids));
  if (!Number.isFinite(bids) || bids < 1 || bids > MAX_MANUAL_ADJUSTMENT) {
    throw new EarningAdjustmentError(`Free bids must be a whole number from 1 to ${MAX_MANUAL_ADJUSTMENT}.`);
  }

  const note = String(body.note ?? '').trim();
  if (note.length < 5) throw new EarningAdjustmentError('Give a reason of at least a few words.');
  if (note.length > 300) throw new EarningAdjustmentError('Keep the reason under 300 characters.');

  return { phoneNumber, kind, bids, note };
}

/**
 * Applies an operator's adjustment. A grant is a new batch with the usual
 * expiry; a revocation takes free bids back soonest-expiring first and refuses
 * to take more than the customer holds. Both are written to the audit log
 * against the wallet, which is where the wallet's adjustment history is read.
 */
export async function applyAdjustment(
  input: AdjustmentInput,
  actor: { id: string; name?: string | null },
  extra: { requestedById?: string; changeId?: string } = {}
): Promise<{ bids: number; balance: number }> {
  const settings = await getSettings();
  const config = earnedConfigFrom(settings);

  const applied = await prisma.$transaction(async (tx) => {
    await acquireAppLock(tx, walletLock(input.phoneNumber));
    const now = new Date();

    if (input.kind === 'GRANT') {
      await tx.earnedBidGrant.create({
        data: {
          phoneNumber: input.phoneNumber,
          source: 'MANUAL',
          granted: input.bids,
          remaining: input.bids,
          expiresAt: grantExpiry(now, config.validityDays),
          note: input.note,
          createdById: actor.id,
        },
      });
      return input.bids;
    }

    const grants = await tx.earnedBidGrant.findMany({
      where: liveGrantWhere(input.phoneNumber, now),
      select: { id: true, remaining: true, status: true, expiresAt: true, createdAt: true },
    });
    const ordered = spendOrder(grants, now);
    const available = ordered.reduce((sum, grant) => sum + grant.remaining, 0);
    if (available < input.bids) {
      throw new EarningAdjustmentError(
        `The customer holds ${available} free bid(s); you cannot take back ${input.bids}.`
      );
    }

    let need = input.bids;
    for (const grant of ordered) {
      if (need <= 0) break;
      const take = Math.min(need, grant.remaining);
      const done = await tx.earnedBidGrant.updateMany({
        where: { id: grant.id, status: 'ACTIVE', remaining: { gte: take } },
        data: { remaining: { decrement: take }, revoked: { increment: take } },
      });
      if (done.count > 0) need -= take;
    }
    if (need > 0) {
      // A bid spent from the same batches while this ran. Rolling back leaves
      // the wallet exactly as it was rather than half-adjusted.
      throw new EarningAdjustmentError(
        'The customer’s balance changed while this was being applied. Check it and try again.'
      );
    }
    return input.bids;
  });

  await createAuditLog({
    actorId: actor.id,
    actorName: actor.name,
    action: input.kind === 'GRANT' ? 'EARNED_BIDS_MANUAL_GRANT' : 'EARNED_BIDS_MANUAL_REVOKE',
    entity: 'EarnedBidWallet',
    entityId: input.phoneNumber,
    details: {
      phone: input.phoneNumber,
      kind: input.kind,
      bids: applied,
      note: input.note,
      requestedById: extra.requestedById,
      changeId: extra.changeId,
    },
  });

  const balance = await earnedBalance(input.phoneNumber);
  return { bids: applied, balance: balance.available };
}

// --------------------------------------
// CANCELLED AUCTIONS
// --------------------------------------

/**
 * Gives the free bids played on a cancelled EARNED auction back to the people
 * who played them, as fresh batches with the usual expiry — handing them back
 * to their original batches would return them already expired whenever the
 * auction outlived them.
 *
 * Bids funded by credits carried in from an earlier round go back too: those
 * credits are earned bids played in that earlier round, and with this round
 * cancelled they would otherwise be lost for good. Each affected bid is marked
 * REFUNDED, the status that means "whatever paid for this was handed back".
 *
 * Runs once per auction: the marker written in the same transaction stops a
 * second call from returning the same bids twice.
 */
export async function returnEarnedBidsForAuction(
  auctionId: string,
  actor: { id: string; name?: string | null } = { id: 'SYSTEM' }
): Promise<{ bidders: number; bids: number; skipped?: string }> {
  const settings = await getSettings();
  const config = earnedConfigFrom(settings);

  const auction = await prisma.auction.findUnique({
    where: { id: auctionId },
    select: { id: true, code: true, status: true, auctionType: true },
  });
  if (!auction || auction.auctionType !== 'EARNED') return { bidders: 0, bids: 0, skipped: 'Not an earned auction.' };
  if (auction.status !== 'CANCELLED') return { bidders: 0, bids: 0, skipped: 'Auction is not cancelled.' };
  if (!config.returnBidsOnCancel) {
    return { bidders: 0, bids: 0, skipped: 'Returning free bids on cancellation is switched off.' };
  }

  const MARKER = 'EARNED_BIDS_RETURNED';

  const result = await prisma.$transaction(
    async (tx) => {
      await acquireAppLock(tx, `guesslow:earned-return:${auctionId}`);

      const done = await tx.auditLog.findFirst({
        where: { action: MARKER, entity: 'Auction', entityId: auctionId },
        select: { id: true },
      });
      if (done) return { bidders: 0, bids: 0, skipped: 'Already returned.' };

      const counted = { status: { in: ['ACTIVE', 'PENDING_PAYMENT'] } };
      const [direct, credits] = await Promise.all([
        tx.bid.groupBy({
          by: ['bidderId'],
          where: { auctionId, ...counted, earnedGrantId: { not: null } },
          _count: { _all: true },
        }),
        tx.bidCredit.findMany({
          where: { auctionId, granted: { gt: 0 } },
          select: { bidderId: true, granted: true },
        }),
      ]);

      const perBidder = new Map<string, number>();
      for (const row of direct) perBidder.set(row.bidderId, row._count._all);
      for (const credit of credits) {
        perBidder.set(credit.bidderId, (perBidder.get(credit.bidderId) ?? 0) + credit.granted);
      }

      const bidders = await tx.bidder.findMany({
        where: { id: { in: [...perBidder.keys()] } },
        select: { id: true, phoneNumber: true },
      });

      const now = new Date();
      const expiresAt = grantExpiry(now, config.validityDays);
      const note = `Returned from cancelled auction #${auction.code}`;
      let bids = 0;
      for (const bidder of bidders) {
        const count = perBidder.get(bidder.id) ?? 0;
        if (count <= 0) continue;
        await tx.earnedBidGrant.create({
          data: {
            phoneNumber: bidder.phoneNumber,
            source: 'RETURNED',
            granted: count,
            remaining: count,
            expiresAt,
            note,
          },
        });
        bids += count;
      }

      await tx.bid.updateMany({
        where: { auctionId, ...counted, OR: [{ earnedGrantId: { not: null } }, { carriedOver: true }] },
        data: {
          status: 'REFUNDED',
          voidedAt: now,
          voidReason: 'Auction cancelled — the free bid was returned to the bidder.',
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: actor.id,
          actorName: actor.name ?? null,
          actorType: actor.id === 'SYSTEM' ? 'SYSTEM' : 'ADMIN',
          action: MARKER,
          entity: 'Auction',
          entityId: auctionId,
          details: JSON.stringify({ code: auction.code, bidders: bidders.length, bids }),
        },
      });

      return { bidders: bidders.length, bids };
    },
    { timeout: 60_000 }
  );

  return result;
}

// --------------------------------------
// READ MODELS
// --------------------------------------

export interface WalletGrantView {
  id: string;
  source: string;
  status: string;
  granted: number;
  consumed: number;
  remaining: number;
  revoked: number;
  expiresAt: string | null;
  expired: boolean;
  createdAt: string;
  note: string | null;
  /** What earned it, in the customer's terms. */
  detail: string | null;
  /** The deposit behind it, for callers that word `detail` themselves. */
  depositAmount: number | null;
  depositCurrency: string | null;
  /** The deposit behind it was reversed after the bids were granted. */
  reversed: boolean;
}

export async function walletGrants(phoneNumber: string, take = 50): Promise<WalletGrantView[]> {
  const now = new Date();
  const grants = await prisma.earnedBidGrant.findMany({
    where: { phoneNumber },
    orderBy: { createdAt: 'desc' },
    take,
    include: {
      event: { select: { source: true, amount: true, currency: true, reversedAt: true } },
    },
  });

  return grants.map((grant) => {
    const event = grant.event;
    const detail = event
      ? event.source === 'DEPOSIT'
        ? `Deposit of ${toNum(event.amount).toFixed(2)} ${event.currency ?? ''}`.trim() +
          (event.reversedAt ? ' (reversed)' : '')
        : 'Referral — account opened'
      : grant.note;
    return {
      id: grant.id,
      source: grant.source,
      status: grant.status,
      granted: grant.granted,
      consumed: grant.consumed,
      remaining: grant.remaining,
      revoked: grant.revoked,
      expiresAt: grant.expiresAt?.toISOString() ?? null,
      expired: Boolean(grant.expiresAt && grant.expiresAt <= now),
      createdAt: grant.createdAt.toISOString(),
      note: grant.note,
      detail,
      depositAmount: event?.source === 'DEPOSIT' ? toNum(event.amount) : null,
      depositCurrency: event?.source === 'DEPOSIT' ? event.currency ?? null : null,
      reversed: Boolean(event?.reversedAt),
    };
  });
}

/** What the mini-app tells a signed-in customer about their free bids. */
export interface MiniAppWallet extends EarnedBalance {
  /**
   * Something can still earn free bids: the programme is on and at least one
   * rule is live for a source that is switched on. Spending never depends on
   * it — bids already held stay playable either way.
   */
  earning: boolean;
  /** "How to earn" lines in both languages, so the language toggle needs no round trip. */
  howTo: Record<Language, string[]>;
}

export async function miniAppWallet(phoneNumber: string | null | undefined): Promise<MiniAppWallet> {
  const [balance, en, am] = await Promise.all([
    earnedBalance(phoneNumber),
    howToEarn('en'),
    howToEarn('am'),
  ]);
  return { ...balance, earning: en.length > 0, howTo: { en, am } };
}

/** Programme-wide figures for the admin overview. */
export async function earnedOverview() {
  const now = new Date();
  const month = new Date(now.getTime() - CAP_WINDOW_DAYS * DAY_MS);

  const [outstanding, expired, grantedMonth, spentMonth, events, wallets] = await Promise.all([
    prisma.earnedBidGrant.aggregate({
      where: { status: 'ACTIVE', remaining: { gt: 0 }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      _sum: { remaining: true },
    }),
    prisma.earnedBidGrant.aggregate({
      where: { status: 'ACTIVE', remaining: { gt: 0 }, expiresAt: { lte: now } },
      _sum: { remaining: true },
    }),
    prisma.earnedBidGrant.groupBy({
      by: ['source'],
      where: { createdAt: { gte: month } },
      _sum: { granted: true },
    }),
    prisma.bid.count({
      where: { earnedGrantId: { not: null }, status: 'ACTIVE', createdAt: { gte: month } },
    }),
    prisma.earningEvent.groupBy({
      by: ['source', 'status'],
      where: { createdAt: { gte: month } },
      _count: { _all: true },
    }),
    prisma.earnedBidGrant.findMany({
      where: { status: 'ACTIVE', remaining: { gt: 0 }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      select: { phoneNumber: true },
      distinct: ['phoneNumber'],
    }),
  ]);

  // Rewards are counted apart. One can hand out more free bids in an afternoon
  // than customers earn in a month, and would bury what the rules are bringing in.
  const granted = { rewarded: 0, other: 0 };
  for (const row of grantedMonth) {
    granted[row.source === 'REWARD' ? 'rewarded' : 'other'] += row._sum.granted ?? 0;
  }

  return {
    outstanding: outstanding._sum.remaining ?? 0,
    expiredUnused: expired._sum.remaining ?? 0,
    grantedLast30Days: granted.other,
    rewardedLast30Days: granted.rewarded,
    spentLast30Days: spentMonth,
    walletsWithBalance: wallets.length,
    eventsLast30Days: events.map((row) => ({
      source: row.source,
      status: row.status,
      count: row._count._all,
    })),
  };
}
