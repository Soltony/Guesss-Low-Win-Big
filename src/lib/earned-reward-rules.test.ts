import { describe, expect, it } from 'vitest';
import {
  MAX_REWARD_BIDS,
  counted,
  onePerLine,
  parseRewardTerms,
  rewardRecipients,
  rewardSummary,
} from './earned-reward-rules';
import { parseParticipantText } from './eligibility-list';

const read = (text: string) => rewardRecipients(parseParticipantText(text));
const phones = (text: string) => read(text).recipients.map((r) => r.phoneNumber);

describe('parseRewardTerms', () => {
  const reason = 'Customer appreciation week';

  it('accepts a whole number of bids and a reason, as the form sends them', () => {
    expect(parseRewardTerms({ bidsPerCustomer: '5', reason: `  ${reason} ` })).toEqual({
      terms: { bidsPerCustomer: 5, reason },
    });
    expect(parseRewardTerms({ bidsPerCustomer: String(MAX_REWARD_BIDS), reason })).toHaveProperty('terms');
  });

  it('refuses anything that is not a whole number in range, instead of rounding it', () => {
    for (const bidsPerCustomer of ['2.5', '0', '-3', String(MAX_REWARD_BIDS + 1), '', 'five', undefined, null]) {
      expect(parseRewardTerms({ bidsPerCustomer, reason })).toHaveProperty('error');
    }
  });

  it('asks for a reason, of a sensible length and in plain text', () => {
    expect(parseRewardTerms({ bidsPerCustomer: '5' })).toHaveProperty('error');
    expect(parseRewardTerms({ bidsPerCustomer: '5', reason: 'ok  ' })).toHaveProperty('error');
    expect(parseRewardTerms({ bidsPerCustomer: '5', reason: 'x'.repeat(301) })).toHaveProperty('error');
    expect(parseRewardTerms({ bidsPerCustomer: '5', reason: 'Bonus <img src=x>' })).toHaveProperty('error');
  });
});

describe('rewardRecipients', () => {
  it('keeps mobile numbers with their names, in the form wallets are keyed by', () => {
    expect(read('phone,name\n0911234567,Abebe Bekele\n+251 722 345 678,\n').recipients).toEqual([
      { phoneNumber: '251911234567', fullName: 'Abebe Bekele' },
      { phoneNumber: '251722345678', fullName: null },
    ]);
  });

  it('hands back landlines, which no wallet could be opened under', () => {
    const result = read('0911234567\n0115512345');
    expect(result.recipients).toHaveLength(1);
    expect(result.rejected).toEqual([
      { line: null, value: '251115512345', reason: 'Not a mobile number.' },
    ]);
  });

  it('keeps the parser’s own rejections, with their row numbers', () => {
    expect(read('0911234567\n12345\n').rejected).toMatchObject([{ line: 2, value: '12345' }]);
  });

  it('counts rows holding a second phone number, since only the first is rewarded', () => {
    const result = read('0911234567,0922345678\n0933456789,Sara,0944567890\n0955678901,Hana,Branch 12');
    expect(result.recipients).toHaveLength(3);
    expect(result.doubledUp).toBe(2);
  });
});

describe('onePerLine', () => {
  it('gives every number typed side by side its own line', () => {
    const three = ['251911234567', '251922345678', '251933456789'];
    expect(phones(onePerLine('0911234567, 0922345678, 0933456789'))).toEqual(three);
    expect(phones(onePerLine('0911234567 0922345678 0933456789'))).toEqual(three);
    expect(phones(onePerLine('0911234567;0922345678 0933456789'))).toEqual(three);
    expect(phones(onePerLine('0911234567\t+251922345678\r\n0933456789'))).toEqual(three);
  });

  it('leaves a number written with spaces, and a number with a name, alone', () => {
    expect(onePerLine('0911 23 45 67')).toBe('0911 23 45 67');
    expect(onePerLine('0911234567, Abebe Bekele')).toBe('0911234567, Abebe Bekele');
    expect(phones(onePerLine('0911 23 45 67, 0922 34 56 78'))).toEqual(['251911234567', '251922345678']);
  });

  it('brings a mistyped number in the row to light instead of losing it as a name', () => {
    const result = read(onePerLine('0911234567, 0922345678, 09334567'));
    expect(result.recipients).toHaveLength(2);
    expect(result.rejected).toMatchObject([{ line: 3, value: '09334567' }]);
  });
});

describe('rewardSummary', () => {
  const terms = { bidsPerCustomer: 5, reason: 'Loyalty week' };
  const people = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ phoneNumber: `25191100${1000 + i}`, fullName: null }));

  it('names a single customer, and totals up several', () => {
    expect(rewardSummary(terms, people(1))).toBe('Reward 251911001000 with 5 free bids — Loyalty week');
    expect(rewardSummary(terms, people(300))).toBe(
      'Reward 300 customers with 5 free bids each, 1,500 in total — Loyalty week'
    );
  });
});

describe('counted', () => {
  it('reads as English', () => {
    expect(counted(1, 'customer')).toBe('1 customer');
    expect(counted(1200, 'free bid')).toBe('1,200 free bids');
  });
});
