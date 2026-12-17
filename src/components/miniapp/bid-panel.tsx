'use client';

import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as Collapsible from '@radix-ui/react-collapsible';
import * as Dialog from '@radix-ui/react-dialog';
import {
  BadgeDollarSign,
  CheckCircle2,
  ChevronDown,
  Coins,
  Gavel,
  Gift,
  Info,
  Loader2,
  Minus,
  Package,
  Plus,
  ScrollText,
  ShieldCheck,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { useLanguage } from './language-provider';
import { useEarnedWallet } from './earned-wallet';
import {
  abortPendingPayment,
  nextPaint,
  startPendingPayment,
  subscribePaymentOutcome,
  type PendingPayment,
} from '@/lib/pending-payment';
import {
  bidAmountDecimals,
  bidAmountPattern,
  checkBidAmount,
  snapBidAmount,
} from '@/lib/bid-amount';
import type { PublicAuction, PublicTerms } from '@/lib/miniapp-data';

type Phase = 'idle' | 'submitting' | 'awaiting-payment' | 'confirmed' | 'failed';

interface Props {
  auction: PublicAuction;
  connected: boolean;
  bidsUsed: number;
  /** Bids paid for in an earlier round that this bidder can still spend here. */
  carriedBids?: number;
  /** The re-auction rules exclude this bidder from the round. */
  blockedReason?: string | null;
  /**
   * `card` brings its own card chrome (the detail page); `inline` drops it and
   * sits flush inside a host card, which is how the list cards embed it.
   */
  variant?: 'card' | 'inline';
  /** Rendered as a close control in the header when the host can collapse it. */
  onClose?: () => void;
  /**
   * Fires while a submission or a fee approval is in flight, so a host that can
   * be dismissed (the bid sheet) knows not to close out from under the poll.
   */
  onBusyChange?: (busy: boolean) => void;
}

/** "15" for a whole rate, "7.5" for a fractional one. Never "15.00%". */
function formatRate(rate: number): string {
  return String(Number(rate.toFixed(2)));
}

declare global {
  interface Window {
    /**
     * Injected into the webview by the super app. Posting a payment token to it
     * is what makes the wallet raise its PIN sheet — the same channel the loan
     * repayment flow uses.
     */
    myJsChannel?: { postMessage: (message: string) => void };
  }
}

/**
 * Hands the gateway's payment token to the super app so it prompts for the PIN.
 *
 * Our server only *registers* the charge; nothing debits the wallet until this
 * message lands, and the confirmation callback we poll for follows from the
 * bidder approving it. Skip this and the bid sits on "confirming payment"
 * until the poll gives up.
 */
function requestWalletApproval(paymentToken: string): boolean {
  if (typeof window === 'undefined') return false;
  const channel = window.myJsChannel;
  if (typeof channel?.postMessage !== 'function') {
    console.error('Super app channel (window.myJsChannel) not found — cannot prompt for the fee.');
    return false;
  }
  try {
    channel.postMessage(JSON.stringify({ token: paymentToken }));
    return true;
  } catch (error) {
    console.error('Super app channel rejected the payment token', error);
    return false;
  }
}

export function BidPanel({
  auction,
  connected,
  bidsUsed,
  carriedBids = 0,
  blockedReason = null,
  variant = 'card',
  onClose,
  onBusyChange,
}: Props) {
  const { t, lang } = useLanguage();
  const { toast } = useToast();
  const router = useRouter();
  const { wallet, setAvailable: setFreeBids, refresh: refreshWallet } = useEarnedWallet();

  const [amount, setAmount] = useState('');
  // The terms step sits between the submit button and the bid: nothing is sent
  // until the bidder has the terms in front of them and ticks the box.
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [accepted, setAccepted] = useState(false);
  // The full terms start folded away: the bid, the fee and the checkbox are
  // what the bidder came to check, and a wall of clauses above them buries all
  // three. Opening it is one tap for anyone who does want to read.
  const [termsOpen, setTermsOpen] = useState(false);
  const [terms, setTerms] = useState<PublicTerms | null>(null);
  const [termsLoaded, setTermsLoaded] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [message, setMessage] = useState<string | null>(null);
  // The field is cleared on success so the next bid starts blank, so the amount
  // that was accepted has to be kept separately for the confirmation to name it.
  const [registeredAmount, setRegisteredAmount] = useState<number | null>(null);
  // Server-confirmed balance after each accepted bid, so the panel does not
  // promise a free bid the credit ledger has already spent.
  const [creditsLeft, setCreditsLeft] = useState(carriedBids);
  /** The bid whose fee the shell's watcher is currently collecting, if any. */
  const watchedBid = useRef<string | null>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);

  /**
   * The idempotency key for the bid currently being attempted, held against the
   * amount it belongs to.
   *
   * A bid can be recorded and still look like it failed — the request times
   * out, or the webview loses the connection while the server is committing.
   * Tapping "place bid" again then places a *second* bid for a fee the bidder
   * thought they had not paid. Reusing the key means the server recognises the
   * retry and hands back the bid it already has.
   *
   * Keyed on the amount so it protects a retry without ever suppressing a
   * genuine second bid: change the amount and the attempt is a new one.
   */
  const attempt = useRef<{ amount: number; id: string } | null>(null);

  const attemptIdFor = (value: number): string => {
    if (attempt.current?.amount === value) return attempt.current.id;
    const id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '')
        : // Some older webviews expose no randomUUID. The key only has to be
          // unique among one bidder's attempts on one auction, so this is
          // enough — and a repeat would at worst replay their own last bid.
          `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
    attempt.current = { amount: value, id };
    return id;
  };
  // Several cards can have their form open at once, so the field needs an id
  // of its own rather than a shared literal.
  const amountId = useId();
  const hintId = `${amountId}-hint`;

  /** Inline sits inside a list card, so it trims to the essentials. */
  const compact = variant === 'inline';
  /** Shared chrome for the blocked/awaiting/confirmed/failed notes. */
  const noteClass = cn(
    'flex items-start gap-2.5 rounded-xl border px-3 py-2.5 leading-relaxed',
    compact ? 'mb-3 text-xs' : 'mb-3 text-sm'
  );
  /** Label cell in the confirmation dialog's bid summary. */
  const summaryLabel = 'flex shrink-0 items-center gap-2 text-xs font-medium text-muted-foreground';
  const currency = auction.currency === 'ETB' ? 'Br' : auction.currency;
  /** The auction's own range and increment, as both the field and the server read them. */
  const rules = { min: auction.minBidAmount, max: auction.maxBidAmount, step: auction.bidStep };
  const decimals = bidAmountDecimals(auction.bidStep);
  const pattern = bidAmountPattern(auction.bidStep);
  /** Live verdict on what is typed, for the hint under the field. */
  const typed = amount === '' ? null : checkBidAmount(amount, { ...rules, currency });
  const remaining = Math.max(0, auction.maxBidsPerUser - bidsUsed);
  const isLive = auction.status === 'LIVE';
  const busy = phase === 'submitting' || phase === 'awaiting-payment';
  const blocked = Boolean(blockedReason);
  // Only knowable when the bid count is public; the server enforces the cap
  // regardless, this just stops the form promising a bid it cannot take.
  const auctionFull =
    auction.maxTotalBids > 0 &&
    auction.bidCount !== null &&
    auction.bidCount >= auction.maxTotalBids;
  const disabled = !isLive || busy || blocked || auctionFull;
  /** The next bid is already paid for, so no wallet approval is coming. */
  const nextIsFree = creditsLeft > 0;
  /**
   * An earned auction charges no fee: each bid spends one of the free bids the
   * bidder earned by depositing or referring. A bid carried over from an
   * earlier round is spent before any of them, exactly as the server does.
   */
  const earned = auction.auctionType === 'EARNED';
  const freeBids = wallet?.available ?? 0;
  /** Nothing to pay for the next bid with. The server refuses it the same way. */
  const outOfFreeBids = earned && connected && wallet !== null && !nextIsFree && freeBids === 0;
  const howToEarn = wallet?.howTo[lang] ?? [];
  // The tax line is only shown against a fee that is actually being charged:
  // breaking down a fee of zero would read as though something were owed.
  const tax = nextIsFree ? null : auction.tax;

  /**
   * The verdict, reported by the shell's payment watcher.
   *
   * The wait itself is not run here: it has to outlive this panel, which sits
   * in a sheet that closes the moment the host takes the screen. What the
   * panel still wants is the ending — to clear the field on a confirmed bid,
   * to release the idempotency key, and to leave a note behind for whoever
   * comes back to the form after dismissing the payment screen.
   */
  useEffect(
    () =>
      subscribePaymentOutcome((outcome) => {
        if (outcome.bidId !== watchedBid.current) return;
        watchedBid.current = null;

        if (outcome.settled === 'confirmed') {
          setPhase('confirmed');
          setMessage(null);
          setRegisteredAmount(outcome.amount);
          setAmount('');
          // Settled: the next bid is a new intent and must not replay this one.
          attempt.current = null;
          router.refresh();
        } else {
          setPhase('failed');
          setMessage(outcome.message);
        }
      }),
    [router]
  );

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  // The balance came with the page, and a deposit can land while it is open.
  // Before telling someone they have nothing to bid with, ask once more.
  const walletRechecked = useRef(false);
  useEffect(() => {
    if (walletRechecked.current || !outOfFreeBids) return;
    walletRechecked.current = true;
    void refreshWallet();
  }, [outOfFreeBids, refreshWallet]);

  // A result that arrives while the sheet is scrolled past it would still go
  // unread, so every outcome pulls itself into view.
  useEffect(() => {
    if (phase === 'idle' || phase === 'submitting') return;
    statusRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [phase]);

  const step = (direction: 1 | -1) => {
    const current = Number(amount);
    const base = Number.isFinite(current) && amount !== '' ? current : auction.minBidAmount;
    // Snapped rather than simply added, so stepping away from an amount that is
    // already off the grid lands back on it instead of carrying the offset.
    setAmount(snapBidAmount(base + direction * auction.bidStep, rules).toFixed(decimals));
  };

  /**
   * The increment decides how fine a number may be typed at all: with a step of
   * 0.01 the third decimal is simply not accepted. Rejecting the keystroke is
   * what makes the rule visible — the alternative is a field that takes
   * 1.099955 happily and only argues about it after the terms have been read.
   */
  const changeAmount = (event: ChangeEvent<HTMLInputElement>) => {
    const next = event.target.value;
    // A number field reports anything it cannot parse — "1.2.3", a stray "e" —
    // as an empty string, which would otherwise read as the bidder clearing the
    // field and wipe an amount they had already typed.
    const unparseable = next === '' && event.target.validity.badInput;
    if (!unparseable && (next === '' || pattern.test(next))) {
      setAmount(next);
      return;
    }
    // State did not change, so React will not re-render the input; the typed
    // character has to be taken back out of the DOM by hand.
    event.target.value = amount;
  };

  /**
   * Hands the wait to the shell's watcher, and gets the waiting screen painted
   * before the host can take the screen away.
   *
   * The order here is the whole fix: `startPendingPayment` writes the wait down
   * and raises the page, `nextPaint` lets the browser actually draw it, and
   * only then does the token go over the channel. Posting in the same task
   * meant the PIN sheet opened over a page React had scheduled but never
   * committed — so the bidder saw whatever had been on screen before it.
   */
  const handOffToWallet = useCallback(
    async (payment: Omit<PendingPayment, 'startedAt'>, paymentToken: string | null) => {
      const bidId = payment.bidId;
      watchedBid.current = bidId;
      startPendingPayment(payment);
      await nextPaint();

      if (!paymentToken || !requestWalletApproval(paymentToken)) {
        // No token ever reached the wallet, so nothing is in flight and there
        // is no late confirmation to hold the screen for — unlike a failure
        // the gateway reports, this one is already final.
        const reason =
          'Could not open the wallet to approve the fee. Please reopen this mini app from the super app and try again.';
        watchedBid.current = null;
        abortPendingPayment(bidId, reason);
        setPhase('failed');
        setMessage(reason);
        return false;
      }

      return true;
    },
    []
  );

  /** Loaded once per panel, the first time the confirmation is opened. */
  const loadTerms = useCallback(async () => {
    if (termsLoaded) return;
    try {
      const response = await fetch(`/api/miniapp/terms?auctionId=${auction.id}`, {
        cache: 'no-store',
      });
      if (response.ok) {
        const data = await response.json();
        setTerms(data.terms ?? null);
      }
    } catch {
      // Left unset: the dialog falls back to the short notice, and the
      // acceptance step still has to be cleared either way.
    } finally {
      setTermsLoaded(true);
    }
  }, [auction.id, termsLoaded]);

  /**
   * The submit button now opens the terms step instead of placing the bid.
   * Everything that would reject the bid outright is still checked here, so the
   * bidder is not asked to accept terms for a bid that was never going to land.
   */
  const requestSubmit = () => {
    if (!connected) {
      toast({
        variant: 'destructive',
        title: 'Session required',
        description: 'Open GuessLow from the super app to place a bid.',
      });
      return;
    }

    if (outOfFreeBids) return;

    // The range and the increment are the server's rules, checked here against
    // the same module so the bidder hears about a bad amount now rather than
    // after accepting terms — and hears it in the same words either way.
    const checked = checkBidAmount(amount, { ...rules, currency });
    if (!checked.ok) {
      setMessage(
        checked.code === 'INVALID_AMOUNT' && !amount ? 'Enter a bid amount.' : checked.message
      );
      setPhase('failed');
      // Send them straight to the field. A note under the button reads as an
      // error about the button, and leaves the empty input to be hunted for.
      amountRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      amountRef.current?.focus();
      return;
    }

    // Acceptance is per bid, never carried over from the last one.
    setAccepted(false);
    setTermsOpen(false);
    setConfirmOpen(true);
    void loadTerms();
  };

  const submit = async (value: number) => {
    setPhase('submitting');
    setMessage(null);

    try {
      const response = await fetch('/api/miniapp/bids', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          auctionId: auction.id,
          amount: value,
          acceptedTerms: true,
          requestId: attemptIdFor(value),
        }),
      });
      const data = await response.json();

      if (!response.ok) {
        if (data?.code === 'NO_EARNED_BIDS') {
          // The wallet was emptier than this page knew. Saying so in place —
          // with how to earn more — beats repeating the server's sentence.
          setFreeBids(0);
          setPhase('idle');
          setMessage(null);
          attempt.current = null;
          return;
        }
        setPhase('failed');
        setMessage(data?.error || 'Your bid could not be placed.');
        return;
      }

      if (typeof data.carriedBidsRemaining === 'number') {
        setCreditsLeft(data.carriedBidsRemaining);
      }
      if (typeof data.earnedBidsRemaining === 'number') {
        setFreeBids(data.earnedBidsRemaining);
      }

      if (data.status === 'ACTIVE') {
        setPhase('confirmed');
        setMessage(
          data.carriedOver
            ? earned
              ? t('earned.carriedUsed')
              : 'Covered by a bid you already paid for in the previous round — no new fee was charged.'
            : data.earned
              ? t('earned.used', {
                  count:
                    typeof data.earnedBidsRemaining === 'number'
                      ? data.earnedBidsRemaining
                      : Math.max(0, freeBids - 1),
                })
              : null
        );
        setRegisteredAmount(typeof data.amount === 'number' ? data.amount : value);
        setAmount('');
        // Settled: the next bid is a new intent and must not replay this one.
        attempt.current = null;
        router.refresh();
        return;
      }

      // A retry the server recognised: the bid already exists and the fee was
      // already asked for on the first attempt, so there is no new token and
      // nothing to hand the wallet. Watch the bid that is there instead of
      // reporting a wallet failure for a payment that may be halfway done.
      // Everything the payment screen needs to stand on its own, including
      // after a reload that leaves it as the only thing still mounted.
      const pending: Omit<PendingPayment, 'startedAt'> = {
        bidId: data.bidId,
        amount: value,
        fee: auction.bidFee,
        currency,
        auctionTitle: auction.title,
        auctionCode: auction.code,
        imageUrl: auction.imageUrl ?? auction.images[0] ?? null,
        // The server's own count, never a local guess: it is `maxBidsPerUser`
        // less the sequence this bid was actually given.
        remainingBids: typeof data.remainingBids === 'number' ? data.remainingBids : null,
      };

      if (data.replayed) {
        // The charge from the first attempt may still be in flight, so this
        // rejoins the wait rather than handing the wallet a second token.
        watchedBid.current = data.bidId;
        setPhase('awaiting-payment');
        setMessage('This bid was already registered — waiting on the payment confirmation.');
        startPendingPayment(pending);
        return;
      }

      // The fee is taken by the super app, not by us: the PIN sheet only opens
      // once this token goes back over its channel, so a bid that cannot be
      // handed over is a bid nobody will ever be asked to pay for.
      setPhase('awaiting-payment');
      await handOffToWallet(pending, data.paymentToken ?? null);
    } catch {
      setPhase('failed');
      setMessage('Network error. Check your connection and try again.');
    }
  };

  const confirmAndSubmit = () => {
    if (!accepted) return;
    // Re-checked rather than re-parsed: the field is still editable behind the
    // dialog, so what is sent has to be legal at the moment it is sent.
    const checked = checkBidAmount(amount, { ...rules, currency });
    if (!checked.ok) {
      setConfirmOpen(false);
      setMessage(checked.message);
      setPhase('failed');
      return;
    }
    setConfirmOpen(false);
    void submit(checked.amount);
  };

  const termsBody = terms
    ? (lang === 'am' && terms.contentAm ? terms.contentAm : terms.contentEn)
    : null;

  return (
    <div className={cn(compact ? 'border-t border-border' : 'gl-card overflow-hidden')}>
      <div
        className={cn(
          'flex items-center justify-between gap-2 border-b border-border px-4',
          compact ? 'py-2' : 'py-2.5'
        )}
      >
        <p className={cn('flex items-center gap-1.5 font-bold', compact ? 'text-[13px]' : 'text-sm')}>
          <Zap className="h-4 w-4 text-primary" strokeWidth={2.5} />
          Place your bid
        </p>
        <div className="flex items-center gap-1.5">
          {nextIsFree && (
            <span className="gl-pill border-success/40 bg-success/10 text-success">
              {earned ? t('earned.carriedPill', { count: creditsLeft }) : `${creditsLeft} free`}
            </span>
          )}
          {earned && wallet && (
            <Link
              href="/free-bids"
              className={cn(
                'gl-pill gap-1 tabular-nums',
                freeBids > 0 ? 'border-primary/40 bg-primary/10 text-primary' : 'text-muted-foreground'
              )}
              aria-label={freeBids === 1 ? t('earned.balanceOne') : t('earned.balance', { count: freeBids })}
            >
              <Gift className="h-3 w-3" />
              {freeBids}
            </Link>
          )}
          <span className="gl-pill">
            {remaining} {t('auction.bidsLeft')}
          </span>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close bid form"
              className="rounded-full p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      <div className={cn(compact ? 'p-3' : 'p-4')}>
        {/* The answer to "did my bid land?" leads the form. Under the submit
            button it was the last thing in a scrolling sheet, sitting on the
            bottom edge of the screen — the one place it reads as a footnote. */}
        <div ref={statusRef} aria-live="polite">
          {blockedReason && (
            <div className={cn(noteClass, 'border-border bg-secondary/60')}>
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <span>{blockedReason}</span>
            </div>
          )}

          {phase === 'awaiting-payment' && (
            <div className={cn(noteClass, 'border-accent/40 bg-accent/10')}>
              <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-accent" />
              <span>
                <span className="block text-sm font-bold">{t('bid.confirming')}</span>
                <span className="mt-0.5 block text-muted-foreground">
                  Approve the {auction.bidFee.toFixed(2)} {currency} fee in your wallet. Your bid
                  counts the moment the payment clears — keep this open.
                </span>
              </span>
            </div>
          )}

          {phase === 'confirmed' && (
            <div className={cn(noteClass, 'border-success/40 bg-success/10')}>
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" />
              <span className="min-w-0">
                <span className="block text-sm font-bold text-success">{t('bid.confirmed')}</span>

                {/* The figure the bidder is trusting us with, read back to them
                    at the size they typed it — the field is blank again by now. */}
                {registeredAmount !== null && (
                  <span className="mt-1.5 flex items-baseline gap-1.5">
                    <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      {t('bid.registered')}
                    </span>
                    <span className="text-xl font-extrabold leading-none tabular-nums">
                      {registeredAmount.toFixed(2)}
                      <span className="ml-1 text-xs font-semibold text-muted-foreground">
                        {currency}
                      </span>
                    </span>
                  </span>
                )}

                <span className="mt-1.5 block text-muted-foreground">
                  {message ? `${message} ` : ''}
                  {t('bid.hiddenUntilEnd')}
                </span>
              </span>
            </div>
          )}

          {phase === 'failed' && message && (
            <div className={cn(noteClass, 'border-destructive/40 bg-destructive/10')}>
              <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
              <span className="font-medium">{message}</span>
            </div>
          )}

          {outOfFreeBids && isLive && !blocked && !busy && (
            <div className={cn(noteClass, 'border-primary/30 bg-primary/[0.06]')}>
              <Gift className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
              <span className="min-w-0">
                <span className="block font-bold">{t('earned.noneShort')}</span>
                {howToEarn.length === 0 ? (
                  <span className="mt-0.5 block text-muted-foreground">{t('earned.programOff')}</span>
                ) : compact ? null : (
                  <>
                    <span className="mt-0.5 block text-muted-foreground">{t('earned.none')}</span>
                    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-muted-foreground">
                      {howToEarn.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </>
                )}
                <Link
                  href="/free-bids"
                  className="mt-1.5 inline-block font-semibold text-primary underline-offset-2 hover:underline"
                >
                  {howToEarn.length > 0 && compact ? t('earned.howToEarn') : t('earned.seeWallet')} →
                </Link>
              </span>
            </div>
          )}
        </div>

        <div className="flex items-stretch gap-2">
          <button
            type="button"
            onClick={() => step(-1)}
            disabled={disabled}
            aria-label="Decrease bid amount"
            className={cn(
              'flex shrink-0 items-center justify-center rounded-xl border border-border bg-secondary/50 text-foreground transition-colors hover:bg-secondary disabled:opacity-40',
              compact ? 'w-11' : 'w-12'
            )}
          >
            <Minus className={compact ? 'h-4 w-4' : 'h-5 w-5'} />
          </button>

          <div className="relative min-w-0 flex-1">
            <input
              id={amountId}
              ref={amountRef}
              type="number"
              inputMode="decimal"
              value={amount}
              onChange={changeAmount}
              disabled={disabled}
              placeholder={(0).toFixed(decimals)}
              aria-label={t('auction.bidAmount')}
              min={auction.minBidAmount}
              max={auction.maxBidAmount}
              step={auction.bidStep}
              aria-invalid={typed?.ok === false}
              aria-describedby={hintId}
              className={cn(
                'w-full rounded-xl border-2 bg-background px-3 pr-12 text-center font-extrabold tabular-nums outline-none transition-colors disabled:opacity-60',
                typed?.ok === false
                  ? 'border-destructive focus:border-destructive'
                  : 'border-input focus:border-primary',
                compact ? 'h-12 text-2xl' : 'h-16 text-3xl'
              )}
            />
            <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-muted-foreground">
              {currency}
            </span>
          </div>

          <button
            type="button"
            onClick={() => step(1)}
            disabled={disabled}
            aria-label="Increase bid amount"
            className={cn(
              'flex shrink-0 items-center justify-center rounded-xl border border-border bg-secondary/50 text-foreground transition-colors hover:bg-secondary disabled:opacity-40',
              compact ? 'w-11' : 'w-12'
            )}
          >
            <Plus className={compact ? 'h-4 w-4' : 'h-5 w-5'} />
          </button>
        </div>

        {/* Doubles as the field's error: the rule and the complaint about
            breaking it are the same sentence, so it is read in one place. */}
        <p
          id={hintId}
          className={cn(
            'text-center',
            typed?.ok === false ? 'font-semibold text-destructive' : 'text-muted-foreground',
            compact ? 'mt-2 text-[11px]' : 'mt-2.5 text-xs'
          )}
        >
          {typed?.ok === false
            ? typed.message
            : `${auction.minBidAmount.toFixed(2)} – ${auction.maxBidAmount.toFixed(2)} ${currency}, in steps of ${auction.bidStep.toFixed(2)}`}
        </p>

        <button
          type="button"
          onClick={requestSubmit}
          disabled={disabled || remaining === 0 || outOfFreeBids}
          className={cn(
            'gl-gold flex w-full items-center justify-center gap-2 rounded-xl px-4 font-bold',
            compact ? 'mt-2.5 py-3 text-sm' : 'mt-3 py-4 text-base',
            (disabled || remaining === 0 || outOfFreeBids) && 'cursor-not-allowed opacity-50'
          )}
        >
          {busy ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {phase === 'submitting' ? 'Submitting…' : t('bid.confirming')}
            </>
          ) : blocked ? (
            'Not open to you'
          ) : !isLive ? (
            t('auction.ended')
          ) : auctionFull ? (
            'Auction bid limit reached'
          ) : remaining === 0 ? (
            'Bid limit reached'
          ) : outOfFreeBids ? (
            t('earned.noneShort')
          ) : nextIsFree ? (
            earned ? t('earned.placeCarried') : 'Place bid — already paid'
          ) : earned ? (
            <>
              <Gift className="h-4 w-4" />
              {t('earned.placeBid')}
            </>
          ) : (
            t('auction.submitBid')
          )}
        </button>

        {/* Inline has no room for the full notice plus a terms footer, so the
            fee disclosure and the terms line collapse into one row. */}
        {earned ? (
          /* No fee to disclose: the only cost is a free bid, and the wallet
             figure in the header is the whole of what can be spent. */
          <p
            className={cn(
              'flex items-center justify-center gap-1 text-center leading-tight text-muted-foreground',
              compact ? 'mt-2 text-[10px]' : 'mt-2.5 text-xs'
            )}
          >
            {compact && <ShieldCheck className="h-3 w-3 shrink-0" />}
            <span>
              {nextIsFree
                ? t('earned.carriedNotice', { count: creditsLeft })
                : connected && wallet && !outOfFreeBids
                  ? t('earned.notice', { count: freeBids })
                  : t('earned.perBid')}
              {compact && ` · ${t('auction.terms')}`}
            </span>
          </p>
        ) : nextIsFree ? (
          <p
            className={cn(
              'text-center leading-tight text-muted-foreground',
              compact ? 'mt-2 text-[10px]' : 'mt-2.5 text-xs'
            )}
          >
            Your next {creditsLeft} bid{creditsLeft === 1 ? '' : 's'} carried over from the previous
            round and cost nothing. After that it is {auction.bidFee.toFixed(2)} {currency} per bid.
          </p>
        ) : compact ? (
          <p className="mt-2 flex items-center justify-center gap-1 text-center text-[10px] leading-tight text-muted-foreground">
            <ShieldCheck className="h-3 w-3 shrink-0" />
            {auction.bidFee.toFixed(2)} {currency} fee per bid · {t('auction.terms')}
          </p>
        ) : (
          /* The tax note sits with the fee it is part of, and before the
             confirmation dialog, so the breakdown is not something a bidder
             first meets at the moment they are asked to commit. */
          <p className="mt-2.5 text-center text-xs text-muted-foreground">
            {t('bid.feeNotice', { fee: `${auction.bidFee.toFixed(2)} ${currency}` })}
            {tax && (
              <span className="mt-0.5 block">
                {t('terms.feeIncludesTax', { label: tax.label, rate: formatRate(tax.rate) })} ·{' '}
                {tax.amount.toFixed(2)} {currency}
              </span>
            )}
          </p>
        )}

      </div>

      {!compact && (
        <p className="flex items-center justify-center gap-1.5 border-t border-border bg-secondary/40 py-2.5 text-[11px] text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5" />
          {t('auction.terms')}
        </p>
      )}

      {/* ---------- Terms acceptance ----------
          Opened by the submit button; the bid is only sent from in here. The
          panel itself can already be inside the bid sheet's dialog, so this one
          layers above it. */}
      <Dialog.Root open={confirmOpen} onOpenChange={setConfirmOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />

          <Dialog.Content className="fixed left-1/2 top-1/2 z-[70] flex max-h-[88dvh] w-[min(30rem,calc(100vw-1.5rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-[0_24px_60px_-20px_hsl(224_47%_9%/0.6)] outline-none data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95">
            <div className="flex shrink-0 items-start gap-3 border-b border-border px-4 py-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
                <Gavel className="h-[18px] w-[18px]" strokeWidth={2.5} />
              </span>
              <div className="min-w-0 flex-1">
                <Dialog.Title className="text-sm font-bold leading-tight">
                  {t('terms.confirmTitle')}
                </Dialog.Title>
                <Dialog.Description className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                  {t('terms.confirmIntro')}
                </Dialog.Description>
              </div>
              <Dialog.Close
                aria-label={t('common.close')}
                className="shrink-0 rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
              {/* What is being committed to — item, bid, fee — read back line by
                  line before any of it is sent. */}
              <dl className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                <div className="flex items-start justify-between gap-3 px-3 py-2.5">
                  <dt className={summaryLabel}>
                    <Package className="h-4 w-4 shrink-0" />
                    {t('terms.item')}:
                  </dt>
                  <dd className="min-w-0 text-right text-[13px] font-bold leading-snug text-primary">
                    {auction.title}
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <dt className={summaryLabel}>
                    <Coins className="h-4 w-4 shrink-0" />
                    {t('terms.yourBid')}:
                  </dt>
                  <dd className="shrink-0 text-lg font-extrabold leading-none tabular-nums text-success">
                    {(Number(amount) || 0).toFixed(2)}
                    <span className="ml-1 text-xs font-semibold">{currency}</span>
                  </dd>
                </div>

                {earned ? (
                  /* What pays for this bid, in place of a fee: a carried-over
                     bid if one is left, otherwise one free bid — with what the
                     wallet holds once it is spent. */
                  <div className="flex items-start justify-between gap-3 px-3 py-2.5">
                    <dt className={cn(summaryLabel, 'mt-0.5')}>
                      <Gift className="h-4 w-4 shrink-0" />
                      {t('earned.feeRow')}:
                    </dt>
                    <dd className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
                      <span className="text-base font-extrabold leading-none text-success">
                        {nextIsFree ? t('earned.carriedRow') : t('earned.oneFreeBid')}
                      </span>
                      <span className="rounded-full border border-border bg-secondary/60 px-2 py-0.5 text-[10px] font-bold leading-tight text-muted-foreground">
                        {nextIsFree
                          ? t('earned.carriedPill', { count: Math.max(0, creditsLeft - 1) })
                          : t('earned.leftAfter', { count: Math.max(0, freeBids - 1) })}
                      </span>
                    </dd>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-3 px-3 py-2.5">
                    <dt className={cn(summaryLabel, 'mt-0.5')}>
                      <BadgeDollarSign className="h-4 w-4 shrink-0" />
                      {t('auction.bidFee')}:
                    </dt>
                    <dd className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
                      <span
                        className={cn(
                          'text-lg font-extrabold leading-none tabular-nums',
                          nextIsFree ? 'text-success' : 'text-destructive'
                        )}
                      >
                        {(nextIsFree ? 0 : auction.bidFee).toFixed(2)}
                        <span className="ml-1 text-xs font-semibold">{currency}</span>
                      </span>
                      <span
                        className={cn(
                          'rounded-full border px-2 py-0.5 text-[10px] font-bold leading-tight',
                          nextIsFree
                            ? 'border-success/40 bg-success/10 text-success'
                            : 'border-destructive/40 bg-destructive/10 text-destructive'
                        )}
                      >
                        {nextIsFree ? t('terms.feeCovered') : t('terms.nonRefundable')}
                      </span>

                      {/* The tax is inside the figure above, not beside it, so it
                          sits under that figure as a breakdown and never as its
                          own charge line — a bidder who reads only the big number
                          has still read the whole of what they will pay. */}
                      {tax && (
                        <div className="w-full basis-full text-right text-[11px] leading-snug text-muted-foreground">
                          <p className="font-semibold text-primary">
                            {t('terms.feeIncludesTax', { label: tax.label, rate: formatRate(tax.rate) })}
                          </p>
                          <p className="mt-0.5 tabular-nums">
                            {t('terms.netLine', { label: tax.label })}: {tax.net.toFixed(2)} {currency}
                          </p>
                          <p className="tabular-nums">
                            {t('terms.taxLine', { label: tax.label })}: {tax.amount.toFixed(2)} {currency}
                          </p>
                          {tax.registrationNumber && (
                            <p className="mt-0.5 opacity-80">
                              {t('terms.taxRegistration', {
                                label: tax.label,
                                number: tax.registrationNumber,
                              })}
                            </p>
                          )}
                        </div>
                      )}
                    </dd>
                  </div>
                )}
              </dl>

              {/* What the fee buys and what it does not, in the bidder's words:
                  the amount typed above is not charged now, only the fee is. */}
              <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-primary/25 bg-primary/[0.06] px-3 py-2.5">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {nextIsFree && (
                    <span className="mb-1 block font-semibold text-success">
                      {earned ? t('earned.carriedCovers') : t('bid.freeNotice')}
                    </span>
                  )}
                  {earned ? t('earned.explainer') : t('terms.feeExplainer')}
                  {tax && (
                    <span className="mt-1.5 block">
                      {t('terms.taxExplainer', {
                        label: tax.label,
                        rate: formatRate(tax.rate),
                      })}
                    </span>
                  )}
                </p>
              </div>

              <Collapsible.Root
                open={termsOpen}
                onOpenChange={setTermsOpen}
                className="mt-3 overflow-hidden rounded-xl border border-border"
              >
                <Collapsible.Trigger className="flex w-full items-center gap-2 bg-secondary/40 px-3 py-2.5 text-left text-xs font-bold transition-colors hover:bg-secondary">
                  <ScrollText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">
                    {terms?.title || t('terms.title')}
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-[11px] font-semibold text-muted-foreground">
                    {termsOpen ? t('terms.hide') : t('terms.read')}
                    <ChevronDown
                      className={cn('h-3.5 w-3.5 transition-transform', termsOpen && 'rotate-180')}
                    />
                  </span>
                </Collapsible.Trigger>

                <Collapsible.Content className="border-t border-border">
                  <div className="max-h-52 overflow-y-auto overscroll-contain px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
                    {!termsLoaded ? (
                      <span className="flex items-center gap-2">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t('common.loading')}
                      </span>
                    ) : termsBody ? (
                      <span className="whitespace-pre-line">{termsBody}</span>
                    ) : (
                      t('terms.unavailable')
                    )}
                  </div>
                </Collapsible.Content>
              </Collapsible.Root>
            </div>

            <div
              className="shrink-0 border-t border-border px-4 pt-3"
              style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 0.75rem)' }}
            >
              <label
                className={cn(
                  'flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 text-xs font-medium leading-relaxed transition-colors',
                  accepted ? 'border-primary/50 bg-primary/5' : 'border-border hover:bg-secondary/50'
                )}
              >
                <input
                  type="checkbox"
                  checked={accepted}
                  onChange={(event) => setAccepted(event.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                />
                <span>{t('terms.accept')}</span>
              </label>

              <div className="mt-3 flex gap-2">
                <Dialog.Close className="flex-1 rounded-xl border border-border py-3 text-sm font-semibold transition-colors hover:bg-secondary">
                  {t('common.cancel')}
                </Dialog.Close>
                <button
                  type="button"
                  onClick={confirmAndSubmit}
                  disabled={!accepted}
                  className={cn(
                    'gl-gold flex flex-[1.6] items-center justify-center gap-2 rounded-xl px-3 py-3 text-sm font-bold',
                    !accepted && 'cursor-not-allowed opacity-50'
                  )}
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  {t('terms.confirmCta')}
                </button>
              </div>

              <p className="mt-2 text-center text-[11px] leading-snug text-muted-foreground">
                {t('terms.acceptRequired')}
              </p>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

    </div>
  );
}
