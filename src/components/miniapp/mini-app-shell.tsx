'use client';

import Link from 'next/link';
import { Gavel, Gift, User } from 'lucide-react';
import { cn } from '@/lib/utils';
import { LANGUAGES } from '@/lib/i18n';
import { LanguageProvider, useLanguage } from './language-provider';
import { AdPopup } from './ad-popup';
import { PaymentWatcher } from './payment-watcher';
import { EarnedWalletProvider, useEarnedWallet, type WalletSnapshot } from './earned-wallet';
import { Logo } from '@/components/icons';
import { splitBrandName, useBrandName } from '@/components/brand-provider';
import type { Language } from '@/lib/types';

export interface ShellUser {
  bidderId: string;
  phone: string;
  fullName: string | null;
  language: Language;
  activeBids: number;
  /** Session was created through the authorization bypass. */
  isTest: boolean;
  /** Free bids earned outside GuessLow, spent on earned auctions. */
  wallet: WalletSnapshot;
}

/** Segmented control — clearer than a dropdown for exactly two languages. */
function LanguageToggle() {
  const { lang, setLang } = useLanguage();

  return (
    <div
      className="flex items-center rounded-full bg-white/10 p-0.5"
      role="group"
      aria-label="Language"
    >
      {LANGUAGES.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => setLang(option.value)}
          aria-pressed={lang === option.value}
          className={cn(
            'rounded-full px-2.5 py-0.5 text-xs font-semibold transition-colors',
            lang === option.value
              ? 'bg-primary text-primary-foreground'
              : 'text-white/70 hover:text-white'
          )}
        >
          {option.short}
        </button>
      ))}
    </div>
  );
}

/**
 * Free-bid balance, shown once there is something to spend or a way to earn
 * some — a customer the programme cannot reach is not shown an empty wallet.
 */
function FreeBidsChip() {
  const { wallet } = useEarnedWallet();
  const { t } = useLanguage();
  if (!wallet || (wallet.available === 0 && !wallet.earning)) return null;

  return (
    <Link
      href="/free-bids"
      className="gl-chip-dark hover:bg-white/20"
      aria-label={
        wallet.available === 1
          ? t('earned.balanceOne')
          : t('earned.balance', { count: wallet.available })
      }
    >
      <Gift className="h-3.5 w-3.5" />
      <span className="tabular-nums">{wallet.available}</span>
    </Link>
  );
}

function TopBar({ user }: { user: ShellUser | null }) {
  const name = useBrandName();
  const [head, tail] = splitBrandName(name);

  return (
    <header className="gl-ink sticky top-0 z-30">
      <div className="mx-auto flex w-full max-w-3xl items-center gap-2 px-4 py-3">
        {/* Connected bidders get the mini-app home; a visitor browsing without a
            session would be bounced from `/` to the admin login, so they get the
            auction list instead. */}
        <Link
          href={user ? '/' : '/auctions'}
          className="flex min-w-0 items-center gap-2"
          aria-label={`${name} home`}
        >
          <Logo className="h-8 w-8 shrink-0 text-black" />
          {/* Truncates rather than pushing the chips off a narrow screen. */}
          <span className="truncate text-[17px] font-bold tracking-tight">
            {head}
            {tail && <span className="text-primary">{tail}</span>}
          </span>
        </Link>

        <div className="flex-1" />

        <LanguageToggle />

        {user && <FreeBidsChip />}

        <Link
          href="/my-bids"
          className="gl-chip-dark hover:bg-white/20"
          aria-label={`${user?.activeBids ?? 0} active bids`}
        >
          <Gavel className="h-3.5 w-3.5" />
          <span className="tabular-nums">{user?.activeBids ?? 0}</span>
        </Link>

        <Link
          href="/profile"
          aria-label="Profile"
          className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
        >
          <User className="h-4 w-4" />
        </Link>
      </div>
    </header>
  );
}

export function MiniAppShell({
  children,
  user,
}: {
  children: React.ReactNode;
  user: ShellUser | null;
}) {
  return (
    <LanguageProvider initialLang={user?.language ?? 'en'}>
      <EarnedWalletProvider initial={user?.wallet ?? null}>
        <div className="flex min-h-screen flex-col bg-background">
          {user?.isTest && (
            <div className="bg-accent px-4 py-1.5 text-center text-[11px] font-semibold uppercase tracking-wide text-accent-foreground">
              Test session — authorization bypassed, no fees charged
            </div>
          )}
          <TopBar user={user} />
          <main
            className="mx-auto w-full max-w-3xl flex-1"
            style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 1.5rem)' }}
          >
            {children}
          </main>
          {/* Only a connected bidder can be served an ad — the endpoint needs the
              session, and impressions are tracked per bidder. */}
          {user && <AdPopup />}

          {/* Outside `main`, and outside every sheet and route, because the fee
              collection it watches outlives all of them: the bid sheet closes,
              the host takes the screen for its PIN keypad, and the webview may
              be reloaded before the payment settles. Mounted here it survives
              that and resumes the wait on boot. */}
          {user && <PaymentWatcher />}
        </div>
      </EarnedWalletProvider>
    </LanguageProvider>
  );
}
