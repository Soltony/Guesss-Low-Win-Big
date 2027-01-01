import prisma from './prisma';
import { applyClaimWindowToPendingWinners } from './claim-window';

/**
 * Central configuration registry.
 *
 * Everything the business may want to change without a redeploy is declared
 * here once: the admin Settings page renders itself from these definitions,
 * and the rest of the code reads values through `getSetting`.
 */

export type SettingType = 'number' | 'string' | 'boolean' | 'select' | 'textarea' | 'image';

export interface SettingDefinition {
  key: string;
  label: string;
  description: string;
  category: SettingCategory;
  type: SettingType;
  default: string | number | boolean;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  step?: number;
  /** Changing this requires a second approver when maker-checker is on. */
  sensitive?: boolean;
}

export const SETTING_CATEGORIES = [
  'platform',
  'bidding',
  'reveal',
  'winners',
  'reauction',
  'payments',
  'tax',
  'earned',
  'ads',
  'notifications',
  'security',
] as const;
export type SettingCategory = (typeof SETTING_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<SettingCategory, string> = {
  platform: 'Platform',
  bidding: 'Bidding Rules',
  reveal: 'Bid Visibility',
  winners: 'Winners & Claims',
  reauction: 'Re-Auction',
  payments: 'Payments',
  tax: 'Tax',
  earned: 'Earned Bids',
  ads: 'Ads & Popups',
  notifications: 'Notifications',
  security: 'Security & Governance',
};

export const SETTING_DEFINITIONS: SettingDefinition[] = [
  // ---- Platform ----
  {
    key: 'platform.name',
    label: 'Platform name',
    description: 'Shown in the mini-app header, SMS messages and page titles.',
    category: 'platform',
    type: 'string',
    default: 'GuessLow',
  },
  {
    key: 'platform.logoUrl',
    label: 'App icon',
    description:
      'Brand mark shown in the admin sidebar, the mini-app header, the sign-in screens and the browser tab. Leave it empty to use the built-in GuessLow mark. A square image reads best — around 512×512.',
    category: 'platform',
    type: 'image',
    default: '',
  },
  {
    key: 'platform.tagline',
    label: 'Tagline',
    description:
      'Strapline under the hero headline on the mini-app home page. Explains the offer — the headline already carries the slogan.',
    category: 'platform',
    type: 'string',
    default: 'Win premium items for a fraction of what they are worth.',
  },
  {
    key: 'platform.currency',
    label: 'Currency code',
    description: 'Currency all amounts are denominated in.',
    category: 'platform',
    type: 'string',
    default: 'ETB',
  },
  {
    key: 'platform.defaultLanguage',
    label: 'Default language',
    description: 'Language used before a bidder picks one.',
    category: 'platform',
    type: 'select',
    default: 'en',
    options: [
      { value: 'en', label: 'English' },
      { value: 'am', label: 'አማርኛ (Amharic)' },
    ],
  },
  {
    key: 'platform.supportPhone',
    label: 'Support phone',
    description: 'Contact number shown in the mini-app.',
    category: 'platform',
    type: 'string',
    default: '8080',
  },
  {
    key: 'platform.maintenanceMode',
    label: 'Maintenance mode',
    description: 'Blocks all new bids and shows a maintenance notice in the mini-app.',
    category: 'platform',
    type: 'boolean',
    default: false,
    sensitive: true,
  },
  {
    key: 'platform.maintenanceMessage',
    label: 'Maintenance message',
    description: 'Message displayed to bidders while maintenance mode is on.',
    category: 'platform',
    type: 'textarea',
    default: 'GuessLow is briefly unavailable for maintenance. Please try again shortly.',
  },

  // ---- Bidding ----
  {
    key: 'bidding.defaultBidFee',
    label: 'Default bid service fee',
    description: 'Fee charged per bid on a new auction, before it is overridden per auction.',
    category: 'bidding',
    type: 'number',
    default: 30,
    min: 0,
    step: 0.5,
  },
  {
    key: 'bidding.defaultMinBid',
    label: 'Default minimum bid amount',
    description: 'Lowest amount a bidder may guess on a new auction.',
    category: 'bidding',
    type: 'number',
    default: 0.01,
    min: 0.01,
    step: 0.01,
  },
  {
    key: 'bidding.defaultMaxBid',
    label: 'Default maximum bid amount',
    description: 'Highest amount a bidder may guess on a new auction.',
    category: 'bidding',
    type: 'number',
    default: 999.99,
    min: 1,
    step: 0.01,
  },
  {
    key: 'bidding.defaultBidStep',
    label: 'Default bid increment',
    description: 'Step used by the −/+ buttons and enforced on submitted amounts.',
    category: 'bidding',
    type: 'number',
    default: 0.01,
    min: 0.01,
    step: 0.01,
  },
  {
    key: 'bidding.defaultMaxBidsPerUser',
    label: 'Default max bids per bidder',
    description: 'How many different amounts one bidder may submit on a single auction.',
    category: 'bidding',
    type: 'number',
    default: 100,
    min: 1,
    max: 1000,
    step: 1,
  },
  {
    key: 'bidding.defaultMaxTotalBids',
    label: 'Default max bids per auction',
    description:
      'Total bids a new auction accepts from everyone combined, before it stops taking bids. 0 means unlimited.',
    category: 'bidding',
    type: 'number',
    default: 0,
    min: 0,
    step: 1,
  },
  {
    key: 'bidding.allowRepeatOwnAmount',
    label: 'Allow repeating your own amount',
    description:
      'When off, a bidder cannot submit an amount they already bid on the same auction (their own duplicate would destroy their own uniqueness).',
    category: 'bidding',
    type: 'boolean',
    default: false,
  },
  {
    key: 'bidding.cooldownSeconds',
    label: 'Cooldown between bids (seconds)',
    description: 'Minimum gap between two bids from the same bidder. 0 disables the throttle.',
    category: 'bidding',
    type: 'number',
    default: 2,
    min: 0,
    max: 300,
    step: 1,
  },
  {
    key: 'bidding.defaultDurationDays',
    label: 'Default auction duration (days)',
    description: 'Pre-filled duration when creating an auction.',
    category: 'bidding',
    type: 'number',
    default: 10,
    min: 1,
    max: 90,
    step: 1,
  },
  {
    key: 'bidding.defaultAutoExtendMinutes',
    label: 'Default auto-extend window (minutes)',
    description:
      'If a bid lands within this many minutes of the end, the auction extends by the same amount. 0 disables it.',
    category: 'bidding',
    type: 'number',
    default: 0,
    min: 0,
    max: 120,
    step: 1,
  },
  {
    key: 'bidding.endingSoonHours',
    label: '"Ending soon" threshold (hours)',
    description: 'Auctions ending within this window appear in the Ending Soon rail.',
    category: 'bidding',
    type: 'number',
    default: 24,
    min: 1,
    max: 240,
    step: 1,
  },

  // ---- Bid visibility ----
  {
    key: 'reveal.policy',
    label: 'Bid status visibility',
    description:
      'Controls when a bidder can see whether their own bids are unique. Hiding it until the auction ends prevents probing the bid space.',
    category: 'reveal',
    type: 'select',
    default: 'END_ONLY',
    sensitive: true,
    options: [
      { value: 'END_ONLY', label: 'Hidden until the auction ends' },
      { value: 'LAST_WINDOW', label: 'Revealed in the final window only' },
      { value: 'LIVE', label: 'Live status on every bid' },
    ],
  },
  {
    key: 'reveal.windowMinutes',
    label: 'Final reveal window (minutes)',
    description: 'How long before the end status becomes visible, when the policy is "final window".',
    category: 'reveal',
    type: 'number',
    default: 60,
    min: 1,
    max: 1440,
    step: 1,
  },
  {
    key: 'reveal.showBidCount',
    label: 'Show total bid count',
    description: 'Display the number of bids placed on a live auction.',
    category: 'reveal',
    type: 'boolean',
    default: true,
  },
  {
    key: 'reveal.showViewCount',
    label: 'Show view count',
    description: 'Display how many times an auction has been viewed.',
    category: 'reveal',
    type: 'boolean',
    default: true,
  },
  {
    key: 'reveal.publishLedger',
    label: 'Publish the bid ledger',
    description:
      'After an auction settles, show every amount that was bid and how many bids landed on it, so anyone can check that the cheaper amounts were all matched and the winning one was not.',
    category: 'reveal',
    type: 'boolean',
    default: true,
  },
  {
    key: 'reveal.ledgerShowBidders',
    label: 'Name the bidders in the ledger',
    description:
      'List the masked phone numbers behind each amount. The counts alone already prove the result, and a masked number is the same across every auction a bidder takes part in, so turn this off if bidders should not be traceable between rounds.',
    category: 'reveal',
    type: 'boolean',
    default: true,
    sensitive: true,
  },

  // ---- Winners ----
  {
    key: 'winners.autoSettle',
    label: 'Auto-settle ended auctions',
    description:
      'Determine the winner automatically once an auction ends. When off, an operator must settle each auction manually.',
    category: 'winners',
    type: 'boolean',
    default: true,
  },
  {
    key: 'winners.settleGraceMinutes',
    label: 'Settlement grace period (minutes)',
    description:
      'Wait this long after the end time before settling, so in-flight payment callbacks can still confirm their bids.',
    category: 'winners',
    type: 'number',
    default: 10,
    min: 0,
    max: 1440,
    step: 1,
  },
  {
    key: 'winners.claimWindowHours',
    label: 'Claim window (hours)',
    description:
      'How long a winner has to claim their prize before it can be forfeited. Changing it also moves the deadline of every winner who has not claimed yet.',
    category: 'winners',
    type: 'number',
    default: 72,
    min: 1,
    max: 720,
    step: 1,
  },
  {
    key: 'winners.runnerUpDepth',
    label: 'Runner-ups to record',
    description:
      'How many ranked unique bids to store at settlement, used to promote a replacement if a winner forfeits.',
    category: 'winners',
    type: 'number',
    default: 5,
    min: 0,
    max: 50,
    step: 1,
  },
  {
    key: 'winners.publishWinnerPhone',
    label: 'Show winner phone publicly',
    description: 'When on, the winners board shows a masked phone number instead of nothing.',
    category: 'winners',
    type: 'boolean',
    default: true,
  },

  // ---- Re-auction ----
  {
    key: 'reauction.autoCreate',
    label: 'Create re-auctions automatically',
    description:
      'Master switch. When off, an auction that ends without a winner is only flagged for re-auction; an operator opens the next round by hand.',
    category: 'reauction',
    type: 'boolean',
    default: true,
    sensitive: true,
  },
  {
    key: 'reauction.autoPublish',
    label: 'Publish re-auctions immediately',
    description:
      'Open the new round to bidders as soon as it is created. When off it is saved as a draft for review, and carried-forward bids wait with it.',
    category: 'reauction',
    type: 'boolean',
    default: true,
  },
  {
    key: 'reauction.defaultEnabled',
    label: 'Enable re-auction on new auctions',
    description: 'Pre-fills the re-auction switch when an auction is created.',
    category: 'reauction',
    type: 'boolean',
    default: false,
  },
  {
    key: 'reauction.defaultMaxRounds',
    label: 'Default max re-auction rounds',
    description:
      'How many times one auction may be re-run before it is closed for good with no winner.',
    category: 'reauction',
    type: 'number',
    default: 1,
    min: 1,
    max: 20,
    step: 1,
  },
  {
    key: 'reauction.defaultDurationHours',
    label: 'Default re-auction duration (hours)',
    description: 'How long each re-auction round stays open.',
    category: 'reauction',
    type: 'number',
    default: 24,
    min: 1,
    max: 2160,
    step: 1,
  },
  {
    key: 'reauction.defaultStartDelayMinutes',
    label: 'Default re-auction start delay (minutes)',
    description:
      'Gap between the previous round settling and the new round opening, so bidders can be notified first. 0 starts it immediately.',
    category: 'reauction',
    type: 'number',
    default: 0,
    min: 0,
    max: 10080,
    step: 1,
  },
  {
    key: 'reauction.defaultAllowNewBidders',
    label: 'Let new bidders join re-auctions',
    description:
      'When off, only bidders from an earlier round of the same auction may bid in the re-run.',
    category: 'reauction',
    type: 'boolean',
    default: true,
  },
  {
    key: 'reauction.defaultAllowPreviousBidders',
    label: 'Let previous bidders join re-auctions',
    description:
      'When off, everyone who bid in an earlier round is excluded from the re-run and no bids are carried forward.',
    category: 'reauction',
    type: 'boolean',
    default: true,
  },
  {
    key: 'reauction.defaultMinBids',
    label: 'Minimum bids for a valid result',
    description:
      'A round that closes with fewer confirmed bids than this has no valid winner and is re-auctioned. 0 disables the floor.',
    category: 'reauction',
    type: 'number',
    default: 0,
    min: 0,
    step: 1,
  },

  // ---- Payments ----
  {
    key: 'payments.enabled',
    label: 'Charge bid fees',
    description:
      'When off, bids are accepted without a payment call. Intended for pilots and testing only.',
    category: 'payments',
    type: 'boolean',
    default: true,
    sensitive: true,
  },
  {
    key: 'payments.companyName',
    label: 'Merchant company name',
    description: 'Company name sent to the super-app payment gateway.',
    category: 'payments',
    type: 'string',
    default: 'GuessLow',
  },
  {
    key: 'payments.accountNo',
    label: 'Collection account number',
    description:
      'Merchant account credited with bid fees. Falls back to the ACCOUNT_NO environment variable when blank.',
    category: 'payments',
    type: 'string',
    default: '',
    sensitive: true,
  },
  {
    key: 'payments.pendingTimeoutMinutes',
    label: 'Payment timeout (minutes)',
    description:
      'A bid whose payment has not been confirmed within this window is voided and never counts toward the result.',
    category: 'payments',
    type: 'number',
    default: 15,
    min: 1,
    max: 240,
    step: 1,
  },
  {
    key: 'payments.refundVoidedBids',
    label: 'Flag voided paid bids for refund',
    description:
      'If a payment succeeds after its bid was voided, mark the transaction for refund instead of silently keeping it.',
    category: 'payments',
    type: 'boolean',
    default: true,
  },

  // ---- Tax ----
  // Inclusive: the quoted fee is what the bidder pays, and the tax is carved
  // out of it. Turning this on does not change any price. See src/lib/tax.ts.
  {
    key: 'tax.enabled',
    label: 'Apply tax to bid service fees',
    description:
      'Split every bid service fee into a net share and a tax share. The fee the bidder is charged does not change — the tax is included in it, not added to it.',
    category: 'tax',
    type: 'boolean',
    default: false,
    sensitive: true,
  },
  {
    key: 'tax.rate',
    label: 'Tax rate (%)',
    description:
      'Inclusive rate applied to the bid service fee. At 15% a 30.00 fee is 26.09 net and 3.91 tax. Each bid records the rate it was charged at, so changing this never rewrites past reports.',
    category: 'tax',
    type: 'number',
    default: 15,
    min: 0,
    max: 100,
    step: 0.01,
    sensitive: true,
  },
  {
    key: 'tax.label',
    label: 'Tax name',
    description: 'What the tax is called wherever a bidder sees it broken out of the fee.',
    category: 'tax',
    type: 'string',
    default: 'VAT',
  },
  {
    key: 'tax.accountNo',
    label: 'Tax collection account',
    description:
      'Account the collected tax is remitted to. Bid fees are still charged once, in full, to the collection account under Payments — the super-app gateway credits one account per charge, so a second charge would mean a second wallet prompt on every bid. This account is what the Tax report tells you to transfer to.',
    category: 'tax',
    type: 'string',
    default: '',
    sensitive: true,
  },
  {
    key: 'tax.registrationNumber',
    label: 'Tax registration number',
    description:
      "The platform's TIN or VAT registration, shown to bidders alongside the tax breakdown. Leave empty to omit it.",
    category: 'tax',
    type: 'string',
    default: '',
  },

  // ---- Earned bids ----
  // Free bids customers earn from deposits and referrals, spent on EARNED
  // auctions. What each event is worth is set per rule under Earned Bids;
  // these are the programme-wide switches and limits. See src/lib/earned-bids.ts.
  {
    key: 'earned.enabled',
    label: 'Earn free bids',
    description:
      'Master switch. When off, deposits and referrals still arrive and are recorded, but earn nothing. Free bids customers already hold stay spendable on earned auctions.',
    category: 'earned',
    type: 'boolean',
    default: true,
    sensitive: true,
  },
  {
    key: 'earned.depositsEnabled',
    label: 'Reward deposits',
    description:
      'Deposits into a customer account from another bank earn free bids according to the deposit tiers.',
    category: 'earned',
    type: 'boolean',
    default: true,
  },
  {
    key: 'earned.referralsEnabled',
    label: 'Reward referrals',
    description:
      'A customer whose referral opens an account earns free bids according to the referral rule.',
    category: 'earned',
    type: 'boolean',
    default: true,
  },
  {
    key: 'earned.validityDays',
    label: 'Free bid validity (days)',
    description:
      'How long earned free bids stay usable. 0 means they never expire. Each batch keeps the expiry it was granted with, so changing this only affects bids earned afterwards. The batch closest to expiring is always spent first.',
    category: 'earned',
    type: 'number',
    default: 0,
    min: 0,
    max: 3650,
    step: 1,
    sensitive: true,
  },
  {
    key: 'earned.maxDepositRewardsPerDay',
    label: 'Rewarded deposits per customer per 24 hours',
    description:
      'How many deposits can earn free bids for one customer in any 24 hours — stops the same money being moved out and back in for bids. 0 means no limit.',
    category: 'earned',
    type: 'number',
    default: 0,
    min: 0,
    max: 1000,
    step: 1,
    sensitive: true,
  },
  {
    key: 'earned.maxBidsPerMonth',
    label: 'Free bids per customer per 30 days',
    description:
      'Most free bids one customer can earn from deposits and referrals together in any 30 days. A reward that would cross the limit is cut down to fit. Manual grants do not count. 0 means no limit.',
    category: 'earned',
    type: 'number',
    default: 0,
    min: 0,
    max: 100000,
    step: 1,
    sensitive: true,
  },
  {
    key: 'earned.maxReferralRewardsPerMonth',
    label: 'Rewarded referrals per customer per 30 days',
    description:
      'How many referrals can earn free bids for one customer in any 30 days. 0 means no limit.',
    category: 'earned',
    type: 'number',
    default: 0,
    min: 0,
    max: 1000,
    step: 1,
    sensitive: true,
  },
  {
    key: 'earned.excludedSourceBanks',
    label: 'Source banks that do not count',
    description:
      'Comma-separated bank codes whose deposits never earn free bids, as core banking sends them in "sourceBank" — normally your own bank, so only transfers from other banks are rewarded. Leave empty to trust core banking to send only qualifying deposits.',
    category: 'earned',
    type: 'string',
    default: '',
  },
  {
    key: 'earned.returnBidsOnCancel',
    label: 'Return free bids when an earned auction is cancelled',
    description:
      'Give the free bids played on a cancelled earned auction back to the bidders, as fresh bids with the usual validity.',
    category: 'earned',
    type: 'boolean',
    default: true,
  },
  {
    key: 'earned.bankName',
    label: 'Bank name in customer copy',
    description: 'Used in the mini-app and SMS: "Deposit into your NIB account from another bank".',
    category: 'earned',
    type: 'string',
    default: 'NIB',
  },
  {
    key: 'earned.referralAppName',
    label: 'Referral app name in customer copy',
    description: 'Used in the mini-app: "Refer a friend to NIBtera Super App".',
    category: 'earned',
    type: 'string',
    default: 'NIBtera Super App',
  },

  // ---- Ads & popups ----
  {
    key: 'ads.enabled',
    label: 'Show ad popups',
    description:
      'Master switch for the promotional popup shown in the mini-app after a bidder connects. When off, no ad is served whatever is scheduled under Content → Ads.',
    category: 'ads',
    type: 'boolean',
    default: true,
  },
  {
    key: 'ads.maxPerLogin',
    label: 'Ads per app open',
    description:
      'How many popups a bidder may be shown in one visit. Extra scheduled ads wait for the next visit.',
    category: 'ads',
    type: 'number',
    default: 1,
    min: 1,
    max: 5,
    step: 1,
  },
  {
    key: 'ads.delaySeconds',
    label: 'Delay before the popup (seconds)',
    description:
      'Pause after the app opens before the popup appears, so the home page paints first. 0 shows it immediately.',
    category: 'ads',
    type: 'number',
    default: 2,
    min: 0,
    max: 30,
    step: 1,
  },
  {
    key: 'ads.showToTestSessions',
    label: 'Show ads in test sessions',
    description:
      'Whether sessions created through the authorization bypass also see popups. Keep on while previewing an ad before launch.',
    category: 'ads',
    type: 'boolean',
    default: true,
  },

  // ---- Notifications ----
  {
    key: 'notifications.enabled',
    label: 'Send notifications',
    description: 'Master switch for all outbound SMS and push messages.',
    category: 'notifications',
    type: 'boolean',
    default: true,
  },
  {
    key: 'notifications.onBidConfirmed',
    label: 'Notify on bid confirmation',
    description: 'Send a message once a bid fee payment succeeds.',
    category: 'notifications',
    type: 'boolean',
    default: true,
  },
  {
    key: 'notifications.onAuctionEnding',
    label: 'Notify before an auction ends',
    description: 'Remind bidders who placed a bid that their auction is about to close.',
    category: 'notifications',
    type: 'boolean',
    default: true,
  },
  {
    key: 'notifications.onWin',
    label: 'Notify the winner',
    description: 'Message the winning bidder as soon as an auction is settled.',
    category: 'notifications',
    type: 'boolean',
    default: true,
  },
  {
    key: 'notifications.onReauction',
    label: 'Notify on re-auction',
    description:
      'Tell everyone who bid in the previous round that the auction is being re-run, whether they can take part, and how many paid bids carried forward.',
    category: 'notifications',
    type: 'boolean',
    default: true,
  },
  {
    key: 'notifications.onEarnedBids',
    label: 'Notify when free bids are earned',
    description:
      'Text the customer when a deposit, a referral or a reward gives them free bids, with their new balance — the message that brings them into GuessLow to play.',
    category: 'notifications',
    type: 'boolean',
    default: true,
  },

  // ---- Security & governance ----
  {
    key: 'security.maxFailedLogins',
    label: 'Max failed admin logins',
    description: 'Failed attempts before an admin account is temporarily locked.',
    category: 'security',
    type: 'number',
    default: 5,
    min: 1,
    max: 20,
    step: 1,
  },
  {
    key: 'security.lockoutMinutes',
    label: 'Lockout duration (minutes)',
    description: 'How long an admin account stays locked after too many failed logins.',
    category: 'security',
    type: 'number',
    default: 15,
    min: 1,
    max: 1440,
    step: 1,
  },
  {
    key: 'security.activationLinkHours',
    label: 'Activation link lifetime (hours)',
    description:
      'How long the link emailed to a new admin account stays usable. Its holder chooses their password through it; once it lapses, send another from Users.',
    category: 'security',
    type: 'number',
    default: 24,
    min: 1,
    max: 168,
    step: 1,
  },
  {
    key: 'security.passwordResetLinkMinutes',
    label: 'Password reset link lifetime (minutes)',
    description:
      'How long a password reset link stays usable — one an administrator sent, or one the account holder asked for from the sign-in page.',
    category: 'security',
    type: 'number',
    default: 30,
    min: 5,
    max: 1440,
    step: 5,
  },
  {
    key: 'security.requireApprovalForPublish',
    label: 'Maker-checker on publishing auctions',
    description:
      'Publishing an auction creates a pending change that a second admin must approve.',
    category: 'security',
    type: 'boolean',
    default: true,
    sensitive: true,
  },
  {
    key: 'security.requireApprovalForSettings',
    label: 'Maker-checker on sensitive settings',
    description: 'Changes to settings marked sensitive require a second approver.',
    category: 'security',
    type: 'boolean',
    default: true,
    sensitive: true,
  },
  {
    key: 'security.requireApprovalForSettlement',
    label: 'Maker-checker on manual settlement',
    description: 'Manually settling or re-settling an auction requires a second approver.',
    category: 'security',
    type: 'boolean',
    default: true,
    sensitive: true,
  },
  {
    key: 'security.requireApprovalForEarnedBids',
    label: 'Maker-checker on earned bids',
    description:
      'Creating, editing or removing an earning rule, and adding free bids to or taking them from one customer’s wallet, require a second approver. Rewards always do, even with this off.',
    category: 'security',
    type: 'boolean',
    default: true,
    sensitive: true,
  },
];

export const SETTINGS_BY_KEY = new Map(SETTING_DEFINITIONS.map((d) => [d.key, d]));

export type SettingsMap = Record<string, string | number | boolean>;

export function defaultSettings(): SettingsMap {
  const out: SettingsMap = {};
  for (const def of SETTING_DEFINITIONS) out[def.key] = def.default;
  return out;
}

function coerce(def: SettingDefinition, raw: string): string | number | boolean {
  try {
    const parsed = JSON.parse(raw);
    if (def.type === 'number') {
      const n = Number(parsed);
      return Number.isFinite(n) ? n : (def.default as number);
    }
    if (def.type === 'boolean') return Boolean(parsed);
    return typeof parsed === 'string' ? parsed : String(parsed);
  } catch {
    if (def.type === 'number') {
      const n = Number(raw);
      return Number.isFinite(n) ? n : (def.default as number);
    }
    if (def.type === 'boolean') return raw === 'true';
    return raw;
  }
}

// Short-lived cache: settings are read on nearly every request but change rarely.
let cache: { value: SettingsMap; expiresAt: number } | null = null;
const CACHE_MS = 15_000;

export function invalidateSettingsCache() {
  cache = null;
}

export async function getSettings(force = false): Promise<SettingsMap> {
  if (!force && cache && cache.expiresAt > Date.now()) return cache.value;

  const merged = defaultSettings();
  try {
    const rows = await prisma.systemSetting.findMany();
    for (const row of rows) {
      const def = SETTINGS_BY_KEY.get(row.key);
      if (!def) continue;
      merged[row.key] = coerce(def, row.value);
    }
  } catch (error) {
    // A settings read must never take the site down; fall back to defaults.
    console.error('[settings] failed to load, using defaults', error);
  }

  cache = { value: merged, expiresAt: Date.now() + CACHE_MS };
  return merged;
}

export async function getSetting<T extends string | number | boolean>(
  key: string
): Promise<T> {
  const all = await getSettings();
  return all[key] as T;
}

export async function setSetting(
  key: string,
  value: string | number | boolean,
  updatedById?: string
) {
  const def = SETTINGS_BY_KEY.get(key);
  if (!def) throw new Error(`Unknown setting key: ${key}`);

  await prisma.systemSetting.upsert({
    where: { key },
    create: {
      key,
      value: JSON.stringify(value),
      description: def.description,
      category: def.category,
      updatedById,
    },
    update: { value: JSON.stringify(value), updatedById },
  });
  invalidateSettingsCache();

  // Handled here rather than by the callers so a change applied directly and
  // one released through maker-checker both reach the waiting winners.
  if (key === 'winners.claimWindowHours') {
    await applyClaimWindowToPendingWinners(Number(value));
  }
}

export function validateSettingValue(
  def: SettingDefinition,
  value: unknown
): { ok: true; value: string | number | boolean } | { ok: false; error: string } {
  if (def.type === 'boolean') return { ok: true, value: Boolean(value) };

  if (def.type === 'number') {
    const n = Number(value);
    if (!Number.isFinite(n)) return { ok: false, error: `${def.label} must be a number.` };
    if (def.min !== undefined && n < def.min)
      return { ok: false, error: `${def.label} must be at least ${def.min}.` };
    if (def.max !== undefined && n > def.max)
      return { ok: false, error: `${def.label} must be at most ${def.max}.` };
    return { ok: true, value: n };
  }

  // An image is stored as the URL the uploader produced. Only our own upload
  // paths and absolute http(s) URLs are accepted, so a stored value can never
  // become a `javascript:` or `data:` src once it is rendered.
  if (def.type === 'image') {
    const url = String(value ?? '').trim();
    if (!url) return { ok: true, value: '' };
    if (url.length > 2000) return { ok: false, error: `${def.label} URL is too long.` };

    const sameOrigin = url.startsWith('/') && !url.startsWith('//');
    if (!sameOrigin && !/^https?:\/\//i.test(url)) {
      return {
        ok: false,
        error: `${def.label} must be an uploaded image or an http(s) URL.`,
      };
    }
    return { ok: true, value: url };
  }

  const s = String(value ?? '');
  if (def.type === 'select' && def.options && !def.options.some((o) => o.value === s)) {
    return { ok: false, error: `${def.label} must be one of the listed options.` };
  }
  if (s.length > 4000) return { ok: false, error: `${def.label} is too long.` };
  return { ok: true, value: s };
}
