'use client';

import Link from 'next/link';
import { CalendarClock, CheckCircle2, ChevronRight, Gift, Package, PauseCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Countdown } from './countdown';
import { MiniHero, SectionHeading } from './section-heading';
import { useLanguage } from './language-provider';
import { useEarnedWallet } from './earned-wallet';
import type { TranslationKey } from '@/lib/i18n';

/** One batch of free bids, as the customer's own history shows it. */
export interface FreeBidGrant {
  id: string;
  source: string;
  status: string;
  granted: number;
  consumed: number;
  remaining: number;
  revoked: number;
  expiresAt: string | null;
  expired: boolean;
  createdAt: string;
  depositAmount: number | null;
  depositCurrency: string | null;
  reversed: boolean;
}

/** An earned auction open to spend free bids on. */
export interface EarnedAuctionLink {
  id: string;
  code: string;
  title: string;
  imageUrl: string | null;
  endAt: string;
}

const SOURCE_LABELS: Record<string, TranslationKey> = {
  DEPOSIT: 'earned.source.DEPOSIT',
  REFERRAL: 'earned.source.REFERRAL',
  MANUAL: 'earned.source.MANUAL',
  // To the customer both are a bonus from us; only the console tells them apart.
  REWARD: 'earned.source.MANUAL',
  RETURNED: 'earned.source.RETURNED',
};

const SOURCE_DETAILS: Record<string, TranslationKey> = {
  REFERRAL: 'earned.detail.referral',
  MANUAL: 'earned.detail.manual',
  REWARD: 'earned.detail.manual',
  RETURNED: 'earned.detail.returned',
};

const currencyLabel = (currency: string | null) => (!currency || currency === 'ETB' ? 'Br' : currency);

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function GrantRow({ grant }: { grant: FreeBidGrant }) {
  const { t } = useLanguage();

  const detail =
    grant.source === 'DEPOSIT' && grant.depositAmount !== null
      ? t('earned.detail.deposit', {
          amount: `${grant.depositAmount.toFixed(2)} ${currencyLabel(grant.depositCurrency)}`,
        })
      : SOURCE_DETAILS[grant.source]
        ? t(SOURCE_DETAILS[grant.source])
        : null;

  // One state per batch, most final first: a reversal outranks an expiry,
  // which outranks simply having been played to the end.
  const live = grant.status === 'ACTIVE' && !grant.expired && grant.remaining > 0;
  const state =
    grant.status === 'REVOKED'
      ? { label: t('earned.revoked'), tone: 'border-destructive/40 bg-destructive/10 text-destructive' }
      : grant.expired && grant.remaining > 0
        ? { label: t('earned.expired'), tone: 'border-border bg-secondary text-muted-foreground' }
        : grant.remaining === 0
          ? { label: t('earned.usedUp'), tone: 'border-border bg-secondary text-muted-foreground' }
          : {
              label: t('earned.left', { count: grant.remaining }),
              tone: 'border-primary/40 bg-primary/10 text-primary',
            };

  return (
    <li className="flex items-start justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-semibold">
          {t(SOURCE_LABELS[grant.source] ?? 'earned.source.MANUAL')}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {detail ? `${detail} · ` : ''}
          {formatDate(grant.createdAt)}
        </p>
        {live && grant.expiresAt && (
          <p className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
            <CalendarClock className="h-3 w-3 shrink-0" />
            {t('earned.validUntil', { date: formatDate(grant.expiresAt) })}
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <span
          className={cn(
            'text-base font-extrabold leading-none tabular-nums',
            grant.status === 'REVOKED' ? 'text-muted-foreground line-through' : 'text-primary'
          )}
        >
          +{grant.granted}
        </span>
        <span className={cn('rounded-full border px-2 py-0.5 text-[10px] font-bold', state.tone)}>
          {state.label}
        </span>
      </div>
    </li>
  );
}

export function FreeBidsView({
  history,
  auctions,
  totals,
}: {
  history: FreeBidGrant[];
  auctions: EarnedAuctionLink[];
  /** Earned over the customer's lifetime, and played on earned auctions. */
  totals: { earned: number; played: number };
}) {
  const { t, lang } = useLanguage();
  const { wallet } = useEarnedWallet();
  const available = wallet?.available ?? 0;
  const howTo = wallet?.howTo[lang] ?? [];

  return (
    <div className="pb-10">
      <MiniHero
        title={t('earned.walletTitle')}
        subtitle={t('earned.walletSub')}
        icon={Gift}
        stats={[
          { label: t('earned.available'), value: available },
          { label: t('earned.statEarned'), value: totals.earned },
          { label: t('earned.statUsed'), value: totals.played },
        ]}
      />

      <div className="space-y-2 px-4 pt-4">
        {wallet?.nextExpiry && wallet.expiringCount > 0 ? (
          <p className="gl-panel flex items-center gap-2 px-4 py-3 text-xs font-medium">
            <CalendarClock className="h-4 w-4 shrink-0 text-accent" />
            {t('earned.expires', {
              count: wallet.expiringCount,
              date: formatDate(wallet.nextExpiry),
            })}
          </p>
        ) : available > 0 ? (
          <p className="gl-panel flex items-center gap-2 px-4 py-3 text-xs font-medium">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
            {t('earned.neverExpire')}
          </p>
        ) : null}

        {wallet && !wallet.earning && (
          <p className="gl-panel flex items-start gap-2 border-l-4 border-l-accent px-4 py-3 text-xs leading-relaxed text-muted-foreground">
            <PauseCircle className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
            {t('earned.programOff')}
          </p>
        )}
      </div>

      {howTo.length > 0 && (
        <section className="pt-6">
          <SectionHeading title={t('earned.howToEarn')} icon={Gift} />
          <ul className="space-y-2 px-4">
            {howTo.map((line) => (
              <li key={line} className="gl-panel flex items-start gap-2.5 px-4 py-3 text-sm leading-snug">
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
                  <Gift className="h-3.5 w-3.5" />
                </span>
                <span>{line}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="pt-6">
        <SectionHeading
          title={t('earned.playNow')}
          href={auctions.length > 0 ? '/auctions?type=EARNED' : undefined}
          hrefLabel={t('earned.browse')}
        />
        {auctions.length === 0 ? (
          <p className="mx-4 rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
            {t('earned.noAuctions')}
          </p>
        ) : (
          <ul className="gl-panel mx-4 divide-y divide-border">
            {auctions.map((auction) => (
              <li key={auction.id}>
                <Link
                  href={`/auctions/${auction.code}`}
                  className="flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-secondary/50"
                >
                  <span className="gl-product h-12 w-12 shrink-0 rounded-lg">
                    {auction.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={auction.imageUrl}
                        alt=""
                        className="h-full w-full object-contain p-1"
                        loading="lazy"
                      />
                    ) : (
                      <Package className="h-5 w-5 text-muted-foreground" strokeWidth={1.5} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{auction.title}</span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="font-mono">#{auction.code}</span>
                      <span aria-hidden>·</span>
                      <Countdown endAt={auction.endAt} />
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="pt-6">
        <SectionHeading title={t('earned.history')} />
        {history.length === 0 ? (
          <p className="mx-4 rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
            {t('earned.historyEmpty')}
          </p>
        ) : (
          <ul className="gl-panel mx-4 divide-y divide-border">
            {history.map((grant) => (
              <GrantRow key={grant.id} grant={grant} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
