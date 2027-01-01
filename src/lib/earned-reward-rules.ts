import type { ParsedList } from './eligibility-list';
import { isEthiopianMobile, parseEthiopianMobile } from './format';
import { containsMarkup } from './plain-text';

/**
 * What a reward may give and who it may go to, free of any database import so
 * the admin dialog, the API route and the tests share one implementation.
 * `earned-rewards.ts` holds everything that touches Prisma.
 */

/** The most free bids one reward can give each customer. */
export const MAX_REWARD_BIDS = 1_000;

/**
 * The most customers one reward can go to. They are all credited in the
 * transaction that approves it, so this is what keeps that short.
 */
export const MAX_REWARD_CUSTOMERS = 10_000;

/** What a reward gives and why. Who gets it comes from the list sent with it. */
export interface RewardTerms {
  bidsPerCustomer: number;
  reason: string;
}

/** Validates the terms as typed into the dialog. */
export function parseRewardTerms(
  fields: Record<string, unknown>
): { terms: RewardTerms } | { error: string } {
  // Refused rather than rounded: 2.5 free bids each is a typing mistake, and
  // guessing which way to fix it changes what thousands of people receive.
  const bidsPerCustomer = Number(fields.bidsPerCustomer);
  if (
    !Number.isInteger(bidsPerCustomer) ||
    bidsPerCustomer < 1 ||
    bidsPerCustomer > MAX_REWARD_BIDS
  ) {
    return {
      error: `Free bids for each customer must be a whole number from 1 to ${MAX_REWARD_BIDS.toLocaleString('en-US')}.`,
    };
  }

  const reason = String(fields.reason ?? '').trim();
  if (reason.length < 5) return { error: 'Give a reason of at least a few words.' };
  if (reason.length > 300) return { error: 'Keep the reason under 300 characters.' };
  // The terms arrive as form fields beside the file, which is the one way in
  // that does not pass through readJsonBody's markup check.
  if (containsMarkup(reason)) return { error: 'HTML and script tags are not allowed in the reason.' };

  return { terms: { bidsPerCustomer, reason } };
}

export interface RewardRecipient {
  /** 251XXXXXXXXX, the wallet's key. */
  phoneNumber: string;
  fullName: string | null;
}

export interface RejectedRecipient {
  /** The row in the file, or null when only the number itself is known. */
  line: number | null;
  value: string;
  reason: string;
}

export interface RewardRecipients {
  recipients: RewardRecipient[];
  rejected: RejectedRecipient[];
  /**
   * Rows carrying a second phone number where the name or note belongs. Only
   * the first number on a row is rewarded, so the operator is told rather than
   * left to find out from the customer who got nothing.
   */
  doubledUp: number;
}

/**
 * The people on an uploaded list who can be rewarded.
 *
 * A list for an auction accepts any Ethiopian number, but a wallet is kept
 * under a mobile number and its owner is told by SMS, so a landline is handed
 * back instead of being credited where nobody would ever find it.
 */
export function rewardRecipients(parsed: ParsedList): RewardRecipients {
  const recipients: RewardRecipient[] = [];
  const rejected: RejectedRecipient[] = [...parsed.rejected];
  let doubledUp = 0;

  for (const { phoneNumber, fullName, note } of parsed.entries) {
    if (!isEthiopianMobile(phoneNumber)) {
      rejected.push({ line: null, value: phoneNumber, reason: 'Not a mobile number.' });
      continue;
    }
    if ([fullName, note].some((cell) => cell && parseEthiopianMobile(cell))) doubledUp += 1;
    recipients.push({ phoneNumber, fullName });
  }

  return { recipients, rejected, doubledUp };
}

const isNumeric = (cell: string) => /^[+\d\s()-]+$/.test(cell);

/** "0911234567 0922345678" as two cells; "0911 23 45 67" as the one it is. */
function splitSpaced(cell: string): string[] {
  if (parseEthiopianMobile(cell)) return [cell];
  const parts = cell.split(/\s+/);
  return parts.length > 1 && parts.every((part) => parseEthiopianMobile(part)) ? parts : [cell];
}

/**
 * Numbers typed side by side, put on a line each.
 *
 * The list parser reads a line as one customer: number, name, note. That is
 * right for a spreadsheet, but "0911…, 0922…, 0933…" typed into a box means
 * three customers, and read as a spreadsheet row it would reward the first and
 * silently drop the other two. A line with anything but numbers in it is left
 * as it is, so "0911234567, Abebe Bekele" still carries a name.
 */
export function onePerLine(text: string): string {
  return text
    .split(/\r?\n/)
    .flatMap((line) => {
      const cells = line
        .split(/[,;\t]/)
        .map((cell) => cell.trim())
        .filter(Boolean);
      return cells.length > 0 && cells.every(isNumeric) ? cells.flatMap(splitSpaced) : [line];
    })
    .join('\n');
}

/** `1 customer`, `1,200 customers`. */
export function counted(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`;
}

/** One line saying who gets what and why, as the checker reads it in Approvals. */
export function rewardSummary(terms: RewardTerms, recipients: RewardRecipient[]): string {
  const { bidsPerCustomer, reason } = terms;
  const total = recipients.length * bidsPerCustomer;
  return recipients.length === 1
    ? `Reward ${recipients[0].phoneNumber} with ${counted(bidsPerCustomer, 'free bid')} — ${reason}`
    : `Reward ${counted(recipients.length, 'customer')} with ${counted(bidsPerCustomer, 'free bid')} each, ${total.toLocaleString('en-US')} in total — ${reason}`;
}

/** What approving a reward brings with it, as the settings stand now. */
export interface RewardEffects {
  /** Days the free bids last once approved; 0 means they never expire. */
  validityDays: number;
  /** Whether each customer is then told by SMS. */
  notifies: boolean;
}

/** What the operator is shown before sending a reward for approval. Nothing is stored yet. */
export interface RewardPreview extends RewardEffects {
  customers: number;
  bidsPerCustomer: number;
  totalBids: number;
  reason: string;
  /** The first few, so a short list can be read back in full. */
  sample: RewardRecipient[];
  /** Rows dropped because the number was already on the list. */
  duplicates: number;
  /** The first rows left out, and how many there are altogether. */
  rejected: RejectedRecipient[];
  rejectedTotal: number;
  doubledUp: number;
  /** Customers who have never opened GuessLow. Their free bids wait for them. */
  notOpened: number;
  /** Bidders who are suspended or blocked, and so could not play what they are given. */
  barred: number;
}
