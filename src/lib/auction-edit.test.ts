import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { sameEditableValue } from './auction-edit';

describe('sameEditableValue', () => {
  it('treats a resubmitted fee as unchanged, whatever its stored type', () => {
    expect(sameEditableValue(new Prisma.Decimal('10.00'), 10)).toBe(true);
    expect(sameEditableValue(10, 10.0)).toBe(true);
    expect(sameEditableValue('10.5', 10.5)).toBe(true);
  });

  it('sees a change of a cent', () => {
    expect(sameEditableValue(new Prisma.Decimal('10.00'), 10.01)).toBe(false);
  });

  it('never treats a number as matching a missing value', () => {
    expect(sameEditableValue(null, 0)).toBe(false);
    expect(sameEditableValue(undefined, 0)).toBe(false);
  });

  it('compares times to the minute the form edits them at', () => {
    const stored = new Date('2026-12-17T10:04:37Z');
    expect(sameEditableValue(stored, new Date('2026-12-17T10:04:00Z'))).toBe(true);
    expect(sameEditableValue(stored, new Date('2026-12-17T10:05:00Z'))).toBe(false);
    expect(sameEditableValue(null, new Date('2026-12-17T10:04:00Z'))).toBe(false);
  });

  it('compares everything else as text', () => {
    expect(sameEditableValue('PAID', 'PAID')).toBe(true);
    expect(sameEditableValue('PAID', 'EARNED')).toBe(false);
    expect(sameEditableValue(true, true)).toBe(true);
    expect(sameEditableValue(null, '')).toBe(true);
  });
});
