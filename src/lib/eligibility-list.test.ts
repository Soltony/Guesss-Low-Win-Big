import { describe, expect, it } from 'vitest';
import {
  isValidParticipantPhone,
  listTurnsAway,
  parseDelimitedText,
  parseParticipantText,
  withoutExisting,
  wouldMixLists,
} from './eligibility-list';

describe('isValidParticipantPhone', () => {
  it('accepts a normalised Ethiopian number', () => {
    expect(isValidParticipantPhone('251912345678')).toBe(true);
  });

  it('rejects a number that is too short or too long', () => {
    expect(isValidParticipantPhone('25191234')).toBe(false);
    expect(isValidParticipantPhone('2519123456789')).toBe(false);
  });
});

describe('parseDelimitedText', () => {
  it('keeps a quoted comma inside one cell', () => {
    expect(parseDelimitedText('"Doe, John",0912345678')).toEqual([
      ['Doe, John', '0912345678'],
    ]);
  });

  it('unescapes doubled quotes', () => {
    expect(parseDelimitedText('"say ""hi""",0912345678')).toEqual([
      ['say "hi"', '0912345678'],
    ]);
  });

  it('treats CRLF as a single row break', () => {
    expect(parseDelimitedText('a,b\r\nc,d')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('detects tab-separated input', () => {
    expect(parseDelimitedText('0912345678\tAbebe')).toEqual([['0912345678', 'Abebe']]);
  });
});

describe('parseParticipantText', () => {
  it('reads a bare column of numbers', () => {
    const result = parseParticipantText('0912345678\n0911223344\n');

    expect(result.headerDetected).toBe(false);
    expect(result.entries.map((entry) => entry.phoneNumber)).toEqual([
      '251912345678',
      '251911223344',
    ]);
  });

  it('normalises the three ways the same number gets written', () => {
    const result = parseParticipantText('0912345678\n+251912345678\n251912345678');

    // All three are one person, so two of them are duplicates.
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].phoneNumber).toBe('251912345678');
    expect(result.duplicates).toBe(2);
  });

  it('reads named columns from a header row in any order', () => {
    const result = parseParticipantText(
      ['Note,Full Name,Mobile', 'Gold tier,Abebe Bekele,0912345678'].join('\n')
    );

    expect(result.headerDetected).toBe(true);
    expect(result.entries).toEqual([
      { phoneNumber: '251912345678', fullName: 'Abebe Bekele', note: 'Gold tier' },
    ]);
  });

  it('assumes phone,name,note when there is no header', () => {
    const result = parseParticipantText('0912345678,Abebe Bekele,Gold tier');

    expect(result.entries[0]).toEqual({
      phoneNumber: '251912345678',
      fullName: 'Abebe Bekele',
      note: 'Gold tier',
    });
  });

  it('reports unusable rows with their line number instead of dropping them silently', () => {
    const result = parseParticipantText(
      ['phone,name', '0912345678,Abebe', 'N/A,Broken row', '0912,Truncated'].join('\n')
    );

    expect(result.entries).toHaveLength(1);
    expect(result.rejected.map((row) => row.line)).toEqual([3, 4]);
  });

  it('skips blank lines without counting them as errors', () => {
    const result = parseParticipantText('0912345678\n\n\n0911223344\n');

    expect(result.entries).toHaveLength(2);
    expect(result.rejected).toHaveLength(0);
  });

  it('ignores a leading byte-order mark on the header', () => {
    const result = parseParticipantText('﻿phone,name\n0912345678,Abebe');

    expect(result.headerDetected).toBe(true);
    expect(result.entries).toHaveLength(1);
  });

  it('leaves a name with a comma in it intact', () => {
    const result = parseParticipantText('phone,name\n0912345678,"Bekele, Abebe"');

    expect(result.entries[0].fullName).toBe('Bekele, Abebe');
  });
});

describe('withoutExisting', () => {
  it('separates numbers already on the list from new ones', () => {
    const entries = [
      { phoneNumber: '251912345678', fullName: null, note: null },
      { phoneNumber: '251911223344', fullName: null, note: null },
    ];

    const { fresh, skipped } = withoutExisting(entries, new Set(['251912345678']));

    expect(skipped).toBe(1);
    expect(fresh.map((entry) => entry.phoneNumber)).toEqual(['251911223344']);
  });
});

describe('listTurnsAway', () => {
  it('turns nobody away from an open auction, listed or not', () => {
    expect(listTurnsAway('OPEN', true)).toBe(false);
    expect(listTurnsAway('OPEN', false)).toBe(false);
  });

  it('turns away whoever is missing from an invited list', () => {
    expect(listTurnsAway('RESTRICTED', true)).toBe(false);
    expect(listTurnsAway('RESTRICTED', false)).toBe(true);
  });

  it('turns away whoever is on a blocked list, and nobody else', () => {
    expect(listTurnsAway('EXCLUDED', true)).toBe(true);
    expect(listTurnsAway('EXCLUDED', false)).toBe(false);
  });
});

describe('wouldMixLists', () => {
  const append = { existing: 5, importMode: 'append' as const };

  it('allows adding to a list of the same kind', () => {
    expect(wouldMixLists({ ...append, current: 'RESTRICTED', target: 'RESTRICTED' })).toBe(false);
    expect(wouldMixLists({ ...append, current: 'EXCLUDED', target: 'EXCLUDED' })).toBe(false);
  });

  it('refuses to add blocked numbers to invited ones, and the reverse', () => {
    expect(wouldMixLists({ ...append, current: 'RESTRICTED', target: 'EXCLUDED' })).toBe(true);
    expect(wouldMixLists({ ...append, current: 'EXCLUDED', target: 'RESTRICTED' })).toBe(true);
  });

  it('refuses to add to numbers an open auction still holds from an earlier list', () => {
    expect(wouldMixLists({ ...append, current: 'OPEN', target: 'RESTRICTED' })).toBe(true);
    expect(wouldMixLists({ ...append, current: 'OPEN', target: 'EXCLUDED' })).toBe(true);
  });

  it('allows anything onto an empty list, or as a replacement', () => {
    expect(
      wouldMixLists({ existing: 0, importMode: 'append', current: 'RESTRICTED', target: 'EXCLUDED' })
    ).toBe(false);
    expect(
      wouldMixLists({ existing: 5, importMode: 'replace', current: 'RESTRICTED', target: 'EXCLUDED' })
    ).toBe(false);
  });
});

describe('markup in an imported row', () => {
  it('rejects the row and reports the line back to the operator', () => {
    const result = parseParticipantText(
      ['phone,name', '0912345678,<script>alert(1)</script>', '0911223344,Abebe'].join('\n')
    );

    expect(result.entries.map((entry) => entry.phoneNumber)).toEqual(['251911223344']);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toContain('HTML or script tags');
  });

  it('does not let a rejected row claim the number for a later good one', () => {
    const result = parseParticipantText(
      ['phone,name', '0912345678,<b>Abebe</b>', '0912345678,Abebe'].join('\n')
    );

    expect(result.entries).toEqual([
      { phoneNumber: '251912345678', fullName: 'Abebe', note: null },
    ]);
    expect(result.duplicates).toBe(0);
  });
});
