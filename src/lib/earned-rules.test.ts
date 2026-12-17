import { describe, expect, it } from 'vitest';
import {
  DAY_MS,
  MAX_BIDS_PER_RULE,
  applyCaps,
  depositInBand,
  describeRule,
  grantExpiry,
  lowestQualifyingDeposit,
  maskAccount,
  parseRuleInput,
  pickDepositRule,
  pickReferralRule,
  ruleIsLive,
  spendOrder,
  type EarningCaps,
  type EarningRuleLike,
  type EarningUsage,
} from './earned-rules';

const NOW = new Date('2026-12-17T10:00:00Z');

const rule = (overrides: Partial<EarningRuleLike> = {}): EarningRuleLike => ({
  id: 'r1',
  source: 'DEPOSIT',
  name: 'Deposit tier',
  minAmount: 5000,
  maxAmount: null,
  bidsAwarded: 2,
  active: true,
  startsAt: null,
  endsAt: null,
  ...overrides,
});

const NO_CAPS: EarningCaps = { maxDepositRewardsPerDay: 0, maxBidsPerMonth: 0, maxReferralRewardsPerMonth: 0 };
const NO_USAGE: EarningUsage = { depositRewardsToday: 0, bidsThisMonth: 0, referralRewardsThisMonth: 0 };

describe('ruleIsLive', () => {
  it('is live when active with no campaign window', () => {
    expect(ruleIsLive(rule(), NOW)).toBe(true);
  });

  it('is not live when switched off or awarding nothing', () => {
    expect(ruleIsLive(rule({ active: false }), NOW)).toBe(false);
    expect(ruleIsLive(rule({ bidsAwarded: 0 }), NOW)).toBe(false);
  });

  it('honours the campaign window: start inclusive, end exclusive', () => {
    expect(ruleIsLive(rule({ startsAt: '2026-12-18T00:00:00Z' }), NOW)).toBe(false);
    expect(ruleIsLive(rule({ startsAt: NOW }), NOW)).toBe(true);
    expect(ruleIsLive(rule({ endsAt: NOW }), NOW)).toBe(false);
    expect(ruleIsLive(rule({ endsAt: '2026-12-31T00:00:00Z' }), NOW)).toBe(true);
  });
});

describe('depositInBand', () => {
  it('treats the minimum as inclusive — 5000 earns under a 5000 tier', () => {
    expect(depositInBand(rule(), 5000)).toBe(true);
    expect(depositInBand(rule(), 4999.99)).toBe(false);
  });

  it('treats the maximum as inclusive and an empty maximum as open', () => {
    const band = rule({ minAmount: 5000, maxAmount: 9999.99 });
    expect(depositInBand(band, 9999.99)).toBe(true);
    expect(depositInBand(band, 10000)).toBe(false);
    expect(depositInBand(rule(), 1_000_000)).toBe(true);
  });

  it('never matches a zero, negative or unparseable amount', () => {
    expect(depositInBand(rule({ minAmount: null }), 0)).toBe(false);
    expect(depositInBand(rule(), -6000)).toBe(false);
    expect(depositInBand(rule(), Number.NaN)).toBe(false);
  });

  it('can express "strictly greater than 5000" with a 5000.01 minimum', () => {
    const strict = rule({ minAmount: 5000.01 });
    expect(depositInBand(strict, 5000)).toBe(false);
    expect(depositInBand(strict, 5000.01)).toBe(true);
  });
});

describe('pickDepositRule', () => {
  const tiers = [
    rule({ id: 'a', minAmount: 5000, maxAmount: 9999.99, bidsAwarded: 2 }),
    rule({ id: 'b', minAmount: 10000, maxAmount: null, bidsAwarded: 5 }),
    rule({ id: 'c', source: 'REFERRAL', minAmount: null, bidsAwarded: 50 }),
  ];

  it('picks the tier whose band holds the amount', () => {
    expect(pickDepositRule(tiers, 7500, NOW)?.id).toBe('a');
    expect(pickDepositRule(tiers, 25000, NOW)?.id).toBe('b');
  });

  it('returns null below every tier, and never picks a referral rule', () => {
    expect(pickDepositRule(tiers, 4000, NOW)).toBeNull();
  });

  it('gives the most generous of overlapping tiers', () => {
    const overlapping = [
      rule({ id: 'x', minAmount: 1000, bidsAwarded: 1 }),
      rule({ id: 'y', minAmount: 5000, bidsAwarded: 3 }),
    ];
    expect(pickDepositRule(overlapping, 6000, NOW)?.id).toBe('y');
  });

  it('breaks ties on the higher threshold, then the id — never on row order', () => {
    const tied = [
      rule({ id: 'z', minAmount: 1000, bidsAwarded: 2 }),
      rule({ id: 'm', minAmount: 5000, bidsAwarded: 2 }),
    ];
    expect(pickDepositRule(tied, 6000, NOW)?.id).toBe('m');
    expect(pickDepositRule([...tied].reverse(), 6000, NOW)?.id).toBe('m');

    const identical = [rule({ id: 'q' }), rule({ id: 'p' })];
    expect(pickDepositRule(identical, 6000, NOW)?.id).toBe('p');
  });

  it('skips tiers that are off or outside their campaign', () => {
    const rules = [
      rule({ id: 'off', bidsAwarded: 9, active: false }),
      rule({ id: 'later', bidsAwarded: 8, startsAt: '2027-01-01T00:00:00Z' }),
      rule({ id: 'on', bidsAwarded: 2 }),
    ];
    expect(pickDepositRule(rules, 6000, NOW)?.id).toBe('on');
  });
});

describe('pickReferralRule and lowestQualifyingDeposit', () => {
  it('picks the most generous live referral rule', () => {
    const rules = [
      rule({ id: 'r-a', source: 'REFERRAL', minAmount: null, bidsAwarded: 3 }),
      rule({ id: 'r-b', source: 'REFERRAL', minAmount: null, bidsAwarded: 5, active: false }),
      rule({ id: 'dep', bidsAwarded: 10 }),
    ];
    expect(pickReferralRule(rules, NOW)?.id).toBe('r-a');
    expect(pickReferralRule([rule()], NOW)).toBeNull();
  });

  it('reports the lowest live deposit threshold', () => {
    const rules = [rule({ minAmount: 10000 }), rule({ minAmount: 5000 }), rule({ minAmount: 100, active: false })];
    expect(lowestQualifyingDeposit(rules, NOW)).toBe(5000);
    expect(lowestQualifyingDeposit([], NOW)).toBeNull();
  });
});

describe('applyCaps', () => {
  it('passes the award through when no cap is set (0 = no limit)', () => {
    expect(applyCaps('DEPOSIT', 2, NO_CAPS, { ...NO_USAGE, depositRewardsToday: 99, bidsThisMonth: 999 })).toEqual({ bids: 2 });
  });

  it('refuses a deposit past the daily count, but not a referral', () => {
    const caps = { ...NO_CAPS, maxDepositRewardsPerDay: 1 };
    const usage = { ...NO_USAGE, depositRewardsToday: 1 };
    expect(applyCaps('DEPOSIT', 2, caps, usage)).toMatchObject({ bids: 0, reasonCode: 'DAILY_CAP' });
    expect(applyCaps('REFERRAL', 3, caps, usage)).toEqual({ bids: 3 });
  });

  it('refuses a referral past the monthly referral count, but not a deposit', () => {
    const caps = { ...NO_CAPS, maxReferralRewardsPerMonth: 5 };
    const usage = { ...NO_USAGE, referralRewardsThisMonth: 5 };
    expect(applyCaps('REFERRAL', 3, caps, usage)).toMatchObject({ bids: 0, reasonCode: 'REFERRAL_CAP' });
    expect(applyCaps('DEPOSIT', 2, caps, usage)).toEqual({ bids: 2 });
  });

  it('meets the monthly bid cap partway rather than refusing outright', () => {
    const caps = { ...NO_CAPS, maxBidsPerMonth: 10 };
    expect(applyCaps('DEPOSIT', 5, caps, { ...NO_USAGE, bidsThisMonth: 8 })).toMatchObject({
      bids: 2,
      reasonCode: 'MONTHLY_CAP',
    });
    expect(applyCaps('REFERRAL', 3, caps, { ...NO_USAGE, bidsThisMonth: 10 })).toMatchObject({
      bids: 0,
      reasonCode: 'MONTHLY_CAP',
    });
    expect(applyCaps('DEPOSIT', 2, caps, { ...NO_USAGE, bidsThisMonth: 8 })).toEqual({ bids: 2 });
  });

  it('awards nothing for nothing', () => {
    expect(applyCaps('DEPOSIT', 0, NO_CAPS, NO_USAGE)).toEqual({ bids: 0 });
  });
});

describe('grantExpiry', () => {
  it('never expires when validity is 0, negative or unset', () => {
    expect(grantExpiry(NOW, 0)).toBeNull();
    expect(grantExpiry(NOW, -5)).toBeNull();
    expect(grantExpiry(NOW, Number.NaN)).toBeNull();
  });

  it('expires whole days after the grant', () => {
    expect(grantExpiry(NOW, 30)?.getTime()).toBe(NOW.getTime() + 30 * DAY_MS);
    expect(grantExpiry(NOW, 7.9)?.getTime()).toBe(NOW.getTime() + 7 * DAY_MS);
  });
});

describe('spendOrder', () => {
  const at = (iso: string) => new Date(iso);
  const grant = (id: string, overrides: Partial<{ remaining: number; status: string; expiresAt: Date | null; createdAt: Date }> = {}) => ({
    id,
    remaining: 1,
    status: 'ACTIVE',
    expiresAt: null,
    createdAt: at('2026-12-01T00:00:00Z'),
    ...overrides,
  });

  it('spends the batch closest to expiring first and never-expiring batches last', () => {
    const order = spendOrder(
      [
        grant('forever'),
        grant('late', { expiresAt: at('2027-03-01T00:00:00Z') }),
        grant('soon', { expiresAt: at('2026-12-20T00:00:00Z') }),
      ],
      NOW
    ).map((g) => g.id);
    expect(order).toEqual(['soon', 'late', 'forever']);
  });

  it('breaks ties on the oldest batch', () => {
    const order = spendOrder(
      [grant('newer', { createdAt: at('2026-12-10T00:00:00Z') }), grant('older', { createdAt: at('2026-11-01T00:00:00Z') })],
      NOW
    ).map((g) => g.id);
    expect(order).toEqual(['older', 'newer']);
  });

  it('leaves out batches that are empty, revoked or already expired', () => {
    const order = spendOrder(
      [
        grant('empty', { remaining: 0 }),
        grant('revoked', { status: 'REVOKED' }),
        grant('expired', { expiresAt: at('2026-12-17T09:59:59Z') }),
        grant('ok'),
      ],
      NOW
    ).map((g) => g.id);
    expect(order).toEqual(['ok']);
  });
});

describe('describeRule', () => {
  const copy = { currency: 'ETB', bankName: 'NIB', referralAppName: 'NIBtera Super App' };

  it('words an open-ended deposit tier', () => {
    expect(describeRule(rule(), copy)).toBe(
      'Deposit 5,000 ETB or more into your NIB account from another bank — 2 free bids'
    );
  });

  it('words a banded tier and a single bid', () => {
    expect(describeRule(rule({ minAmount: 1000, maxAmount: 4999.99, bidsAwarded: 1 }), copy)).toBe(
      'Deposit 1,000–4,999.99 ETB into your NIB account from another bank — 1 free bid'
    );
  });

  it('words a referral rule, in both languages', () => {
    const referral = rule({ source: 'REFERRAL', minAmount: null, bidsAwarded: 3 });
    expect(describeRule(referral, copy)).toBe(
      'Refer a friend to NIBtera Super App — 3 free bids when they open an account'
    );
    expect(describeRule(referral, copy, 'am')).toContain('NIBtera Super App');
    expect(describeRule(rule(), copy, 'am')).toContain('NIB');
  });
});

describe('maskAccount', () => {
  it('keeps only the last four digits', () => {
    expect(maskAccount('1000123456789')).toBe('••••6789');
    expect(maskAccount(' 1000 1234 5678 ')).toBe('••••5678');
  });

  it('returns null for nothing', () => {
    expect(maskAccount('')).toBeNull();
    expect(maskAccount(undefined)).toBeNull();
  });
});

describe('parseRuleInput', () => {
  const ok = (body: Record<string, unknown>, current?: Parameters<typeof parseRuleInput>[1]) => {
    const result = parseRuleInput(body, current);
    if ('error' in result) throw new Error(result.error);
    return result.rule;
  };
  const fails = (body: Record<string, unknown>) => {
    const result = parseRuleInput(body);
    return 'error' in result ? result.error : null;
  };

  it('reads a deposit tier, rounding money to the cent', () => {
    expect(ok({ source: 'DEPOSIT', name: ' Big deposit ', minAmount: '1234.567', bidsAwarded: '2' })).toMatchObject({
      source: 'DEPOSIT',
      name: 'Big deposit',
      minAmount: 1234.57,
      maxAmount: null,
      bidsAwarded: 2,
      active: true,
    });
  });

  it('ignores amounts on a referral rule', () => {
    expect(ok({ source: 'REFERRAL', name: 'Referral', minAmount: 100, maxAmount: 200, bidsAwarded: 3 })).toMatchObject({
      minAmount: null,
      maxAmount: null,
    });
  });

  it('refuses what would make a nonsense rule', () => {
    expect(fails({ source: 'SALARY', name: 'x', bidsAwarded: 1 })).toMatch(/deposits or referrals/);
    expect(fails({ source: 'DEPOSIT', name: '', minAmount: 1, bidsAwarded: 1 })).toMatch(/name/);
    expect(fails({ source: 'DEPOSIT', name: 'x'.repeat(101), minAmount: 1, bidsAwarded: 1 })).toMatch(/100/);
    expect(fails({ source: 'DEPOSIT', name: 'x', bidsAwarded: 1 })).toMatch(/minimum deposit/);
    expect(fails({ source: 'DEPOSIT', name: 'x', minAmount: 5000, maxAmount: 4000, bidsAwarded: 1 })).toMatch(/lower than the minimum/);
    expect(fails({ source: 'DEPOSIT', name: 'x', minAmount: 5000, bidsAwarded: 0 })).toMatch(/whole number/);
    expect(fails({ source: 'DEPOSIT', name: 'x', minAmount: 5000, bidsAwarded: MAX_BIDS_PER_RULE + 1 })).toMatch(/whole number/);
    expect(fails({ source: 'REFERRAL', name: 'x', bidsAwarded: 1, startsAt: 'not a date' })).toMatch(/valid dates/);
    expect(
      fails({ source: 'REFERRAL', name: 'x', bidsAwarded: 1, startsAt: '2027-01-02', endsAt: '2027-01-01' })
    ).toMatch(/end after it starts/);
  });

  it('reads the active flag strictly', () => {
    const base = { source: 'REFERRAL', name: 'Referral', bidsAwarded: 3 };
    expect(ok({ ...base, active: false }).active).toBe(false);
    expect(ok({ ...base, active: 'false' }).active).toBe(false);
    expect(ok({ ...base, active: 'true' }).active).toBe(true);
    expect(ok(base).active).toBe(true);
  });

  it('keeps unchanged fields from the current rule on an edit', () => {
    const current = ok({ source: 'DEPOSIT', name: 'Tier', minAmount: 5000, bidsAwarded: 2, active: false });
    expect(ok({ bidsAwarded: 4 }, current)).toMatchObject({
      source: 'DEPOSIT',
      name: 'Tier',
      minAmount: 5000,
      bidsAwarded: 4,
      active: false,
    });
  });
});
