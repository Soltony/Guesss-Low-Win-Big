/**
 * Earned-bid rules, free of any database import.
 *
 * Everything that decides what a deposit or a referral is worth — which rule
 * applies, how the caps cut it down, when a free bid expires, which free bid is
 * spent first — lives here as pure functions, so the integration endpoints, the
 * admin's rule simulator and the mini-app's "how to earn" copy all read the one
 * implementation, and the tests can pin it without a database.
 */

import type { Language } from './types';

export const EARNING_SOURCES = ['DEPOSIT', 'REFERRAL'] as const;
export type EarningSource = (typeof EARNING_SOURCES)[number];

/**
 * Where a batch of free bids came from. MANUAL is an operator's adjustment to
 * one wallet; REWARD is an approved reward to a list of customers; RETURNED
 * gives back free bids played on an auction that was then cancelled.
 */
export const GRANT_SOURCES = ['DEPOSIT', 'REFERRAL', 'MANUAL', 'RETURNED', 'REWARD'] as const;
export type GrantSource = (typeof GRANT_SOURCES)[number];

/** The partner systems allowed to notify us, one per source. */
export const EARNING_PARTNERS = ['CORE_BANKING', 'REFERRAL_APP'] as const;
export type EarningPartner = (typeof EARNING_PARTNERS)[number];

export const PARTNER_FOR_SOURCE: Record<EarningSource, EarningPartner> = {
  DEPOSIT: 'CORE_BANKING',
  REFERRAL: 'REFERRAL_APP',
};

/**
 * What became of an event. GRANTED earned at least one bid (possibly fewer than
 * the rule offered, if a cap cut it down); CAPPED qualified but a cap left
 * nothing to give; NOT_ELIGIBLE did not qualify at all.
 */
export const EARNING_EVENT_STATUSES = ['GRANTED', 'CAPPED', 'NOT_ELIGIBLE'] as const;
export type EarningEventStatus = (typeof EARNING_EVENT_STATUSES)[number];

export const EARNING_REASON_CODES = [
  'BELOW_THRESHOLD',
  'PROGRAM_OFF',
  'SOURCE_OFF',
  'SELF_REFERRAL',
  'CURRENCY_MISMATCH',
  'DAILY_CAP',
  'MONTHLY_CAP',
  'REFERRAL_CAP',
] as const;
export type EarningReasonCode = (typeof EARNING_REASON_CODES)[number];

/** The rolling windows the caps are counted over. Rolling, so there is no midnight to game. */
export const DAY_MS = 24 * 60 * 60 * 1000;
export const CAP_WINDOW_DAYS = 30;

// --------------------------------------
// RULES
// --------------------------------------

export interface EarningRuleLike {
  id: string;
  source: string;
  name: string;
  /** Deposit tiers only. Inclusive. */
  minAmount: number | null;
  /** Deposit tiers only. Inclusive; null is open-ended. */
  maxAmount: number | null;
  bidsAwarded: number;
  active: boolean;
  startsAt: Date | string | null;
  endsAt: Date | string | null;
}

function toTime(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

/** Switched on, and inside its campaign window if it has one. */
export function ruleIsLive(rule: EarningRuleLike, at: Date): boolean {
  if (!rule.active || rule.bidsAwarded <= 0) return false;
  const now = at.getTime();
  const starts = toTime(rule.startsAt);
  const ends = toTime(rule.endsAt);
  if (starts !== null && now < starts) return false;
  if (ends !== null && now >= ends) return false;
  return true;
}

/** Whether one deposit falls inside a tier's band. */
export function depositInBand(rule: EarningRuleLike, amount: number): boolean {
  if (!Number.isFinite(amount) || amount <= 0) return false;
  const min = rule.minAmount ?? 0;
  if (amount + 1e-9 < min) return false;
  if (rule.maxAmount !== null && amount - 1e-9 > rule.maxAmount) return false;
  return true;
}

/**
 * The most generous of the candidates. Ties go to the higher threshold — the
 * more specific tier — and then to the id, so the choice never depends on the
 * order the rows came back in.
 */
function mostGenerous<T extends EarningRuleLike>(candidates: T[]): T | null {
  let best: T | null = null;
  for (const rule of candidates) {
    if (!best) {
      best = rule;
      continue;
    }
    if (rule.bidsAwarded !== best.bidsAwarded) {
      if (rule.bidsAwarded > best.bidsAwarded) best = rule;
      continue;
    }
    const ruleMin = rule.minAmount ?? 0;
    const bestMin = best.minAmount ?? 0;
    if (ruleMin !== bestMin) {
      if (ruleMin > bestMin) best = rule;
      continue;
    }
    if (rule.id < best.id) best = rule;
  }
  return best;
}

/**
 * The rule one deposit earns under: the most generous live DEPOSIT tier whose
 * band holds the amount, or null when the deposit is below every tier.
 */
export function pickDepositRule<T extends EarningRuleLike>(
  rules: T[],
  amount: number,
  at: Date
): T | null {
  return mostGenerous(
    rules.filter(
      (rule) => rule.source === 'DEPOSIT' && ruleIsLive(rule, at) && depositInBand(rule, amount)
    )
  );
}

/** The rule a referral earns under: the most generous live REFERRAL rule. */
export function pickReferralRule<T extends EarningRuleLike>(rules: T[], at: Date): T | null {
  return mostGenerous(rules.filter((rule) => rule.source === 'REFERRAL' && ruleIsLive(rule, at)));
}

/** The lowest deposit that earns anything right now, for "deposit at least …" copy. */
export function lowestQualifyingDeposit(rules: EarningRuleLike[], at: Date): number | null {
  const live = rules.filter((rule) => rule.source === 'DEPOSIT' && ruleIsLive(rule, at));
  if (live.length === 0) return null;
  return Math.min(...live.map((rule) => rule.minAmount ?? 0));
}

// --------------------------------------
// CAPS
// --------------------------------------

/** Per-customer limits. 0 means no limit. */
export interface EarningCaps {
  /** Deposits that may earn bids per customer in any 24 hours. */
  maxDepositRewardsPerDay: number;
  /** Bids a customer may earn from events in any 30 days, all sources together. */
  maxBidsPerMonth: number;
  /** Referrals that may earn bids per customer in any 30 days. */
  maxReferralRewardsPerMonth: number;
}

/** What the customer has already earned inside each window. */
export interface EarningUsage {
  depositRewardsToday: number;
  bidsThisMonth: number;
  referralRewardsThisMonth: number;
}

export interface CappedAward {
  bids: number;
  /** Set when a cap reduced the award, whether to zero or only partly. */
  reasonCode?: Extract<EarningReasonCode, 'DAILY_CAP' | 'MONTHLY_CAP' | 'REFERRAL_CAP'>;
  reason?: string;
}

/**
 * Cuts an award down to what the caps leave room for.
 *
 * The count caps are all-or-nothing — a deposit either is one of today's
 * rewarded deposits or it is not — while the bid cap can be met partway: a
 * customer one bid short of the limit gets that one bid rather than none.
 */
export function applyCaps(
  source: EarningSource,
  bids: number,
  caps: EarningCaps,
  usage: EarningUsage
): CappedAward {
  if (bids <= 0) return { bids: 0 };

  if (
    source === 'DEPOSIT' &&
    caps.maxDepositRewardsPerDay > 0 &&
    usage.depositRewardsToday >= caps.maxDepositRewardsPerDay
  ) {
    return {
      bids: 0,
      reasonCode: 'DAILY_CAP',
      reason: `Already rewarded ${usage.depositRewardsToday} deposit(s) in the last 24 hours (limit ${caps.maxDepositRewardsPerDay}).`,
    };
  }

  if (
    source === 'REFERRAL' &&
    caps.maxReferralRewardsPerMonth > 0 &&
    usage.referralRewardsThisMonth >= caps.maxReferralRewardsPerMonth
  ) {
    return {
      bids: 0,
      reasonCode: 'REFERRAL_CAP',
      reason: `Already rewarded ${usage.referralRewardsThisMonth} referral(s) in the last ${CAP_WINDOW_DAYS} days (limit ${caps.maxReferralRewardsPerMonth}).`,
    };
  }

  if (caps.maxBidsPerMonth > 0) {
    const room = Math.max(0, caps.maxBidsPerMonth - usage.bidsThisMonth);
    if (room < bids) {
      return {
        bids: room,
        reasonCode: 'MONTHLY_CAP',
        reason:
          room === 0
            ? `Already earned ${usage.bidsThisMonth} free bid(s) in the last ${CAP_WINDOW_DAYS} days (limit ${caps.maxBidsPerMonth}).`
            : `Reduced from ${bids} to ${room} by the limit of ${caps.maxBidsPerMonth} free bids per ${CAP_WINDOW_DAYS} days.`,
      };
    }
  }

  return { bids };
}

// --------------------------------------
// EXPIRY AND SPENDING ORDER
// --------------------------------------

/** When a batch granted at `from` expires, or null when free bids never do. */
export function grantExpiry(from: Date, validityDays: number): Date | null {
  const days = Math.trunc(Number(validityDays));
  if (!Number.isFinite(days) || days <= 0) return null;
  return new Date(from.getTime() + days * DAY_MS);
}

export interface SpendableGrant {
  id: string;
  remaining: number;
  status: string;
  expiresAt: Date | null;
  createdAt: Date;
}

/** Still has free bids in it that may be spent at `now`. */
export function grantIsSpendable(grant: SpendableGrant, now: Date): boolean {
  if (grant.status !== 'ACTIVE' || grant.remaining <= 0) return false;
  return grant.expiresAt === null || grant.expiresAt.getTime() > now.getTime();
}

/**
 * The order free bids are spent in: the batch closest to expiring first, so a
 * customer never loses a bid to expiry while holding one that would have kept;
 * batches that never expire go last; ties go to the oldest batch.
 *
 * Sorted here rather than in SQL because SQL Server sorts NULL first, which is
 * exactly backwards for "never expires" — and a customer only ever holds a
 * handful of batches.
 */
export function spendOrder<T extends SpendableGrant>(grants: T[], now: Date): T[] {
  return grants
    .filter((grant) => grantIsSpendable(grant, now))
    .sort((a, b) => {
      const aExp = a.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY;
      const bExp = b.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY;
      if (aExp !== bExp) return aExp - bExp;
      const byAge = a.createdAt.getTime() - b.createdAt.getTime();
      return byAge !== 0 ? byAge : a.id < b.id ? -1 : 1;
    });
}

// --------------------------------------
// CUSTOMER-FACING COPY
// --------------------------------------

function amountText(value: number): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

export interface RuleCopyContext {
  currency: string;
  /** Whose account the deposit lands in, e.g. "NIB". */
  bankName: string;
  /** The app a referral is for, e.g. "NIBtera Super App". */
  referralAppName: string;
}

/**
 * One line telling a customer how to earn under a rule. Rendered in the
 * mini-app, so it states the deal and nothing about how it is enforced.
 */
export function describeRule(
  rule: Pick<EarningRuleLike, 'source' | 'minAmount' | 'maxAmount' | 'bidsAwarded'>,
  context: RuleCopyContext,
  lang: Language = 'en'
): string {
  const n = rule.bidsAwarded;
  const cur = context.currency;

  if (rule.source === 'REFERRAL') {
    return lang === 'am'
      ? `ጓደኛዎን ወደ ${context.referralAppName} ይጋብዙ — አካውንት ሲከፍቱ ${n} ነፃ ጨረታ ያገኛሉ`
      : `Refer a friend to ${context.referralAppName} — ${n} free bid${n === 1 ? '' : 's'} when they open an account`;
  }

  const min = amountText(rule.minAmount ?? 0);
  const band =
    rule.maxAmount !== null && rule.maxAmount !== undefined
      ? `${min}–${amountText(rule.maxAmount)} ${cur}`
      : lang === 'am'
        ? `${min} ${cur} እና ከዚያ በላይ`
        : `${min} ${cur} or more`;

  return lang === 'am'
    ? `ከሌላ ባንክ ወደ ${context.bankName} አካውንትዎ ${band} ገቢ ሲያደርጉ ${n} ነፃ ጨረታ ያገኛሉ`
    : `Deposit ${band} into your ${context.bankName} account from another bank — ${n} free bid${n === 1 ? '' : 's'}`;
}

// --------------------------------------
// MASKING
// --------------------------------------

/** `1000123456789` → `••••6789`. An account number is never stored in full. */
export function maskAccount(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/\s+/g, '');
  if (!digits) return null;
  const tail = digits.slice(-4);
  return `••••${tail}`;
}

// --------------------------------------
// ADMIN INPUT
// --------------------------------------

export interface EarningRuleInput {
  source: EarningSource;
  name: string;
  minAmount: number | null;
  maxAmount: number | null;
  bidsAwarded: number;
  active: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
}

export const MAX_BIDS_PER_RULE = 1000;

function optionalDate(value: unknown): Date | null | 'invalid' {
  if (value === undefined || value === null || value === '') return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? 'invalid' : date;
}

function optionalAmount(value: unknown): number | null | 'invalid' {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return 'invalid';
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Reads a rule from an admin request, falling back to `current` for anything
 * left out, so the same parser serves create and edit.
 */
export function parseRuleInput(
  body: Record<string, unknown>,
  current?: EarningRuleInput
): { rule: EarningRuleInput } | { error: string } {
  const pick = <K extends keyof EarningRuleInput>(key: K): unknown =>
    body[key] === undefined ? current?.[key] : body[key];

  const source = String(pick('source') ?? '');
  if (!EARNING_SOURCES.includes(source as EarningSource)) {
    return { error: 'Choose whether the rule rewards deposits or referrals.' };
  }

  const name = String(pick('name') ?? '').trim();
  if (!name) return { error: 'Give the rule a name.' };
  if (name.length > 100) return { error: 'Keep the rule name under 100 characters.' };

  const bidsAwarded = Math.trunc(Number(pick('bidsAwarded')));
  if (!Number.isFinite(bidsAwarded) || bidsAwarded < 1 || bidsAwarded > MAX_BIDS_PER_RULE) {
    return { error: `Free bids awarded must be a whole number from 1 to ${MAX_BIDS_PER_RULE}.` };
  }

  let minAmount: number | null = null;
  let maxAmount: number | null = null;
  if (source === 'DEPOSIT') {
    const min = optionalAmount(pick('minAmount'));
    const max = optionalAmount(pick('maxAmount'));
    if (min === 'invalid' || min === null || min <= 0) {
      return { error: 'Set the minimum deposit for this tier — an amount greater than zero.' };
    }
    if (max === 'invalid') return { error: 'The maximum deposit must be a number, or left empty.' };
    if (max !== null && max < min) {
      return { error: 'The maximum deposit cannot be lower than the minimum.' };
    }
    minAmount = min;
    maxAmount = max;
  }

  const startsAt = optionalDate(pick('startsAt'));
  const endsAt = optionalDate(pick('endsAt'));
  if (startsAt === 'invalid' || endsAt === 'invalid') {
    return { error: 'Campaign start and end must be valid dates.' };
  }
  if (startsAt && endsAt && endsAt <= startsAt) {
    return { error: 'The campaign must end after it starts.' };
  }

  // Read strictly: `Boolean("false")` is true, and a rule switched on by a
  // stringly-typed client would start granting bids nobody meant to grant.
  const activeRaw = pick('active');
  const active =
    activeRaw === undefined || activeRaw === null
      ? true
      : activeRaw === true || activeRaw === 'true' || activeRaw === 1 || activeRaw === '1';

  return {
    rule: {
      source: source as EarningSource,
      name,
      minAmount,
      maxAmount,
      bidsAwarded,
      active,
      startsAt,
      endsAt,
    },
  };
}
