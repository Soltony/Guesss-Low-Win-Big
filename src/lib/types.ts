// Shared domain types. SQL Server has no Prisma enums, so these unions are the
// single source of truth for what the String status columns may contain.

export const AUCTION_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'SCHEDULED',
  'LIVE',
  'ENDED',
  'SETTLED',
  'CANCELLED',
] as const;
export type AuctionStatus = (typeof AUCTION_STATUSES)[number];

export const BID_STATUSES = [
  'PENDING_PAYMENT',
  'ACTIVE',
  'FAILED',
  'VOID',
  'REFUNDED',
] as const;
export type BidStatus = (typeof BID_STATUSES)[number];

export const PAYMENT_STATUSES = [
  'PENDING',
  'SUCCESS',
  'FAILED',
  'EXPIRED',
  'REVERSED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const WINNER_STATUSES = [
  'PENDING_CLAIM',
  'CLAIMED',
  'VERIFIED',
  'FULFILLED',
  'FORFEITED',
  'CANCELLED',
] as const;
export type WinnerStatus = (typeof WINNER_STATUSES)[number];

export const BIDDER_STATUSES = ['ACTIVE', 'SUSPENDED', 'BLOCKED'] as const;
export type BidderStatus = (typeof BIDDER_STATUSES)[number];

// How many bids a bidder has placed, bucketed for the Bidders admin filter
// and its engagement cards. `min`/`max` are inclusive bounds on
// Bidder.totalBids; a null `max` means no upper bound. The first three
// buckets partition every bidder, so their counts add up to the total.
export const BIDDER_BID_SEGMENTS = [
  { value: 'none', label: 'Never bid (0)', min: 0, max: 0 },
  { value: 'once', label: 'Bid once (1)', min: 1, max: 1 },
  { value: 'repeat', label: 'Bid more than once (2+)', min: 2, max: null },
  { value: '5plus', label: '5 or more', min: 5, max: null },
  { value: '10plus', label: '10 or more', min: 10, max: null },
] as const;
export type BidderBidSegment = (typeof BIDDER_BID_SEGMENTS)[number]['value'];

// How a bid on an auction is paid for. PAID charges the bid service fee
// through the super-app wallet; EARNED charges nothing and spends one of the
// bidder's earned free bids instead — see src/lib/earned-bids.ts.
export const AUCTION_TYPES = ['PAID', 'EARNED'] as const;
export type AuctionType = (typeof AUCTION_TYPES)[number];

export const AUCTION_TYPE_LABELS: Record<AuctionType, string> = {
  PAID: 'Paid — bid service fee',
  EARNED: 'Earned — free bids only',
};

// Who an auction admits. RESTRICTED admits only the phone numbers on the
// auction's uploaded participant list; EXCLUDED admits everyone except them —
// see src/lib/eligibility.ts.
export const ELIGIBILITY_MODES = ['OPEN', 'RESTRICTED', 'EXCLUDED'] as const;
export type EligibilityMode = (typeof ELIGIBILITY_MODES)[number];

// The modes that read a list, which are also the two kinds of list there are.
export const LIST_MODES = ['RESTRICTED', 'EXCLUDED'] as const;
export type ListMode = (typeof LIST_MODES)[number];

export const ELIGIBILITY_MODE_LABELS: Record<EligibilityMode, string> = {
  OPEN: 'Everyone',
  RESTRICTED: 'Invited participants only',
  EXCLUDED: 'Everyone except blocked participants',
};

/** What a list of each kind is called on its own, away from an auction. */
export const LIST_MODE_LABELS: Record<ListMode, string> = {
  RESTRICTED: 'Invited list',
  EXCLUDED: 'Blocked list',
};

export function isListMode(value: unknown): value is ListMode {
  return LIST_MODES.includes(value as ListMode);
}

// What settlement decided about re-running an auction that produced no winner.
export const REAUCTION_STATES = [
  'NONE', // not settled yet, so nothing has been decided
  'NOT_NEEDED', // settled with a valid winner
  'PENDING', // flagged for re-auction, waiting for an operator to open it
  'CREATED', // a re-auction round was opened
  'EXHAUSTED', // no winner, but the configured round limit is used up
  'DISABLED', // no winner, and re-auction is switched off for this auction
  'BLOCKED', // no winner, but the rules leave nobody able to bid in a re-run
] as const;
export type ReauctionState = (typeof REAUCTION_STATES)[number];

/** Who a settlement or re-auction is attributed to. `SYSTEM` is the scheduler. */
export interface SettlementActor {
  id: string;
  name?: string;
}

// --------------------------------------
// ADVERTISEMENTS
// --------------------------------------

/** Where an ad is surfaced in the mini-app. */
export const AD_PLACEMENTS = ['POST_LOGIN'] as const;
export type AdPlacement = (typeof AD_PLACEMENTS)[number];

/** How often one bidder may be shown the same ad. */
export const AD_FREQUENCIES = ['EVERY_LOGIN', 'ONCE_PER_DAY', 'ONCE'] as const;
export type AdFrequency = (typeof AD_FREQUENCIES)[number];

/** Upper bound on a forced view, so a typo cannot trap a bidder in the popup. */
export const MAX_MIN_VIEW_SECONDS = 30;
export const MAX_AUTO_CLOSE_SECONDS = 120;

export const AD_FREQUENCY_LABELS: Record<AdFrequency, string> = {
  EVERY_LOGIN: 'Every time the app is opened',
  ONCE_PER_DAY: 'Once every 24 hours',
  ONCE: 'Once ever',
};

export const PENDING_CHANGE_STATUSES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
] as const;
export type PendingChangeStatus = (typeof PENDING_CHANGE_STATUSES)[number];

export const PENDING_CHANGE_ACTIONS = [
  'CREATE',
  'UPDATE',
  'DELETE',
  'PUBLISH',
  'CANCEL',
  'SETTLE',
] as const;
export type PendingChangeAction = (typeof PENDING_CHANGE_ACTIONS)[number];

export type Language = 'en' | 'am';

// --------------------------------------
// PERMISSIONS
// --------------------------------------

export const PERMISSION_ACTIONS = [
  'read',
  'create',
  'update',
  'delete',
  'approve',
] as const;
export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];

export type ModulePermission = Partial<Record<PermissionAction, boolean>>;
export type Permissions = Record<string, ModulePermission>;

export interface SessionUser {
  id: string;
  fullName: string;
  email: string;
  phoneNumber: string;
  status: string;
  role: string;
  roleId: string;
  permissions: Permissions;
  passwordChangeRequired: boolean;
}

// --------------------------------------
// VIEW MODELS (Decimal-free, safe to serialize to the client)
// --------------------------------------

export interface AuctionListItem {
  id: string;
  code: string;
  title: string;
  subtitle: string | null;
  status: AuctionStatus;
  imageUrl: string | null;
  categoryName: string;
  retailPrice: number;
  bidFee: number;
  minBidAmount: number;
  maxBidAmount: number;
  bidStep: number;
  maxBidsPerUser: number;
  maxTotalBids: number;
  startAt: string;
  endAt: string;
  bidCount: number;
  viewCount: number;
  featured: boolean;
  currency: string;
  reauctionRound: number;
  reauctionState: ReauctionState;
}

export interface MyBidView {
  id: string;
  /**
   * A bidder always sees their own amounts, so this is only null when the
   * stored ciphertext could not be opened — the UI masks it rather than
   * pretending the bid was for zero.
   */
  amount: number | null;
  feeAmount: number;
  /** Paid for in an earlier round of this auction, so no fee was charged again. */
  carriedOver: boolean;
  /** Paid for with one of the bidder's earned free bids. */
  earned: boolean;
  status: BidStatus;
  createdAt: string;
  sequence: number;
  // Only ever populated once the auction is settled.
  isUnique: boolean | null;
  rank: number | null;
}
