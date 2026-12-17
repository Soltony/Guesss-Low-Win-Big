import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EarningInputError,
  judgeReferral,
  parseReferralPayload,
  referralDedupeKey,
  type EarnedConfig,
  type EarningRuleRow,
} from './earned-bids';
import { resetSecretCache } from './secrets';

const NOW = new Date('2026-12-17T10:00:00Z');

function inputError(fn: () => unknown): EarningInputError {
  try {
    fn();
  } catch (error) {
    if (error instanceof EarningInputError) return error;
    throw error;
  }
  throw new Error('expected an EarningInputError');
}

describe('parseReferralPayload', () => {
  const base = { referralId: 'REF-000123', referrerPhone: '0911234567' };

  it('accepts a referral that names the referee by account number alone', () => {
    const input = parseReferralPayload({ ...base, refereeAccountNumber: '1000 9876-54321' });
    expect(input.referrerPhone).toBe('251911234567');
    expect(input.refereePhone).toBeNull();
    expect(input.refereeAccountNumber).toBe('1000987654321');
    expect(input.refereeAccountMasked).toBe('••••4321');
  });

  it('still accepts a referral that names the referee by phone alone', () => {
    const input = parseReferralPayload({ ...base, refereePhone: '0922334455' });
    expect(input.refereePhone).toBe('251922334455');
    expect(input.refereeAccountNumber).toBeNull();
    expect(input.refereeAccountMasked).toBeNull();
  });

  it('needs one of the two to know who was referred', () => {
    expect(inputError(() => parseReferralPayload(base)).field).toBe('refereeAccountNumber');
    expect(
      inputError(() => parseReferralPayload({ ...base, refereePhone: '', refereeAccountNumber: null })).field
    ).toBe('refereeAccountNumber');
  });

  it('refuses a masked or partial account number instead of keying on it', () => {
    for (const refereeAccountNumber of ['••••4321', 'XXXX4321', '4321', '1000-98765A']) {
      expect(
        inputError(() => parseReferralPayload({ ...base, refereeAccountNumber })).field,
        refereeAccountNumber
      ).toBe('refereeAccountNumber');
    }
  });

  it('takes the referral app payload as sent, opening or activation', () => {
    const opened = parseReferralPayload({
      eventType: 'ACCOUNT_OPENED',
      referralId: 'cmf3k2x9a0001',
      referrerPhone: '+251911234567',
      refereeAccountNumber: '1000987654321',
      accountOpenedAt: '2026-12-17T11:20:00+03:00',
      accountActivatedAt: null,
    });
    expect(opened.eventType).toBe('ACCOUNT_OPENED');
    expect(opened.referrerPhone).toBe('251911234567');
    expect(opened.occurredAt?.toISOString()).toBe('2026-12-17T08:20:00.000Z');

    const activated = parseReferralPayload({
      eventType: 'account_activated',
      referralId: 'cmf3k2x9a0001',
      referrerPhone: '+251911234567',
      refereeAccountNumber: '1000987654321',
      accountOpenedAt: null,
      accountActivatedAt: '2026-12-18T09:00:00+03:00',
    });
    expect(activated.eventType).toBe('ACCOUNT_ACTIVATED');
    // No opening date: the activation date stands in for it.
    expect(activated.occurredAt?.toISOString()).toBe('2026-12-18T06:00:00.000Z');
  });

  it('defaults to an opening, accepts no dates at all, and refuses other event types', () => {
    const input = parseReferralPayload({ ...base, refereeAccountNumber: '1000987654321' });
    expect(input.eventType).toBe('ACCOUNT_OPENED');
    expect(input.occurredAt).toBeNull();
    expect(
      inputError(() =>
        parseReferralPayload({ ...base, eventType: 'ACCOUNT_CLOSED', refereeAccountNumber: '1000987654321' })
      ).field
    ).toBe('eventType');
  });

  it('still validates a referee phone that is sent', () => {
    expect(
      inputError(() =>
        parseReferralPayload({ ...base, refereePhone: '12345', refereeAccountNumber: '1000987654321' })
      ).field
    ).toBe('refereePhone');
  });
});

describe('referralDedupeKey', () => {
  const original = process.env.SESSION_SECRET;

  beforeEach(() => {
    process.env.SESSION_SECRET = 'test-session-secret-0123456789-abcdefghij';
    resetSecretCache();
  });

  afterEach(() => {
    if (original === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = original;
    resetSecretCache();
  });

  const byAccount = (refereeAccountNumber: string) =>
    referralDedupeKey({ refereePhone: null, refereeAccountNumber });

  it('keys on the account number when it is sent, without containing it', () => {
    const key = byAccount('1000987654321');
    expect(key).toMatch(/^REFERRAL:ACCT:[0-9a-f]{64}$/);
    expect(key).not.toContain('1000987654321');
    expect(key.length).toBeLessThanOrEqual(160); // EarningEvent.dedupeKey is NVarChar(160)
  });

  it('gives a person the same key whoever refers them and however the number is spaced', () => {
    const first = parseReferralPayload({
      referralId: 'REF-1',
      referrerPhone: '0911234567',
      refereeAccountNumber: '1000987654321',
    });
    const second = parseReferralPayload({
      referralId: 'REF-2',
      referrerPhone: '0933445566',
      refereeAccountNumber: '1000 9876 54321',
      refereePhone: '0922334455',
    });
    expect(referralDedupeKey(second)).toBe(referralDedupeKey(first));
  });

  it('tells different accounts apart', () => {
    expect(byAccount('1000987654321')).not.toBe(byAccount('1000987654322'));
  });

  it('falls back to the phone, in the form referrals were keyed on before', () => {
    expect(referralDedupeKey({ refereePhone: '251922334455', refereeAccountNumber: null })).toBe(
      'REFERRAL:251922334455'
    );
  });

  it('depends on SESSION_SECRET, so the stored key alone cannot be searched for account numbers', () => {
    const before = byAccount('1000987654321');
    process.env.SESSION_SECRET = 'a-completely-different-session-secret-value';
    resetSecretCache();
    expect(byAccount('1000987654321')).not.toBe(before);
  });
});

describe('judgeReferral', () => {
  const config: EarnedConfig = {
    enabled: true,
    depositsEnabled: true,
    referralsEnabled: true,
    validityDays: 0,
    caps: { maxDepositRewardsPerDay: 0, maxBidsPerMonth: 0, maxReferralRewardsPerMonth: 0 },
    excludedSourceBanks: [],
    returnBidsOnCancel: true,
    notifyOnGrant: false,
    copy: { currency: 'ETB', bankName: 'NIB', referralAppName: 'NIBtera Super App' },
  };
  const rules: EarningRuleRow[] = [
    {
      id: 'referral',
      source: 'REFERRAL',
      name: 'Referral reward',
      minAmount: null,
      maxAmount: null,
      bidsAwarded: 3,
      active: true,
      startsAt: null,
      endsAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ];

  it('refuses a self-referral when the referee phone shows one', () => {
    const verdict = judgeReferral(
      { referrerPhone: '251911234567', refereePhone: '251911234567' },
      config,
      rules,
      NOW
    );
    expect(verdict.reasonCode).toBe('SELF_REFERRAL');
    expect(verdict.bids).toBe(0);
  });

  it('rewards a referral sent without the referee phone', () => {
    const verdict = judgeReferral({ referrerPhone: '251911234567', refereePhone: null }, config, rules, NOW);
    expect(verdict.status).toBe('GRANTED');
    expect(verdict.bids).toBe(3);
  });
});
