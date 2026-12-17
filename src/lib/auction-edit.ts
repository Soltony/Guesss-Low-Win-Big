import { toNum } from './format';

/**
 * Whether a value submitted for an auction field is the one already stored.
 *
 * The edit form sends every field back whether or not it was touched, so
 * "present in the request" is not "changed". Treating it as changed meant an
 * auction with bids could not be edited at all — fixing a typo in its title
 * was refused for "changing" its fee to the fee it already had.
 *
 * Times compare to the minute, the precision the form edits them at, so an
 * auction created at 10:04:37 is not "rescheduled" by a form that shows and
 * returns 10:04. Money compares to the cent.
 *
 * Exported for its tests: this decides which edits the bids-placed lock
 * refuses, and loosening it would let a live auction be re-priced.
 */
export function sameEditableValue(current: unknown, next: unknown): boolean {
  if (next instanceof Date) {
    if (!(current instanceof Date)) return false;
    return Math.floor(current.getTime() / 60_000) === Math.floor(next.getTime() / 60_000);
  }
  if (typeof next === 'number') {
    if (current === null || current === undefined) return false;
    return toNum(current as Parameters<typeof toNum>[0]).toFixed(2) === next.toFixed(2);
  }
  return String(current ?? '') === String(next ?? '');
}
