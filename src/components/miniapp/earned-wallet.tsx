'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Language } from '@/lib/types';

/**
 * The signed-in customer's free bids, as the mini-app shows them. Mirrors
 * `MiniAppWallet` in `lib/earned-bids.ts`, which the server fills it from.
 */
export interface WalletSnapshot {
  /** Free bids that can be spent right now. */
  available: number;
  /** When the soonest-expiring of them lapse, or null if none of them ever do. */
  nextExpiry: string | null;
  /** How many lapse at `nextExpiry`. */
  expiringCount: number;
  /** Deposits or referrals can still earn more. Spending never depends on it. */
  earning: boolean;
  /** "How to earn" lines per language, one per live rule. */
  howTo: Record<Language, string[]>;
}

interface EarnedWalletContextValue {
  /** Null outside a bidder session. */
  wallet: WalletSnapshot | null;
  /** Take over the balance a bid response reported. */
  setAvailable: (available: number) => void;
  /** Re-read the wallet, e.g. after a bid was refused for want of free bids. */
  refresh: () => Promise<WalletSnapshot | null>;
}

const EarnedWalletContext = createContext<EarnedWalletContextValue>({
  wallet: null,
  setAvailable: () => {},
  refresh: async () => null,
});

/**
 * Holds the wallet for every screen under the shell, so the top bar, the bid
 * sheet and the auction pages all show the same figure, and a bid placed in
 * one of them moves it everywhere at once.
 */
export function EarnedWalletProvider({
  initial,
  children,
}: {
  initial: WalletSnapshot | null;
  children: React.ReactNode;
}) {
  const [wallet, setWallet] = useState<WalletSnapshot | null>(initial);

  // A navigation renders the shell again with the server's figure, which is the
  // freshest there is, so it replaces whatever this page counted locally.
  useEffect(() => {
    setWallet(initial);
  }, [initial]);

  const signedIn = initial !== null;

  const setAvailable = useCallback((available: number) => {
    const next = Math.max(0, Math.trunc(Number(available) || 0));
    setWallet((current) => {
      if (!current || current.available === next) return current;
      // Bids are spent soonest-expiring first, so a drop comes off the batch the
      // expiry line describes. Once that batch is gone the next one's date is
      // unknown here, and the line is hidden until `refresh` reads it.
      const spent = Math.max(0, current.available - next);
      const expiringCount = Math.max(0, Math.min(next, current.expiringCount - spent));
      return {
        ...current,
        available: next,
        expiringCount,
        nextExpiry: expiringCount > 0 ? current.nextExpiry : null,
      };
    });
  }, []);

  const inflight = useRef<Promise<WalletSnapshot | null> | null>(null);
  const refresh = useCallback(() => {
    if (!signedIn) return Promise.resolve(null);
    if (inflight.current) return inflight.current;

    const request = fetch('/api/miniapp/earned-bids', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const next: WalletSnapshot | null = data?.wallet ?? null;
        if (next) setWallet(next);
        return next;
      })
      .catch(() => null)
      .finally(() => {
        inflight.current = null;
      });
    inflight.current = request;
    return request;
  }, [signedIn]);

  const value = useMemo(() => ({ wallet, setAvailable, refresh }), [wallet, setAvailable, refresh]);

  return <EarnedWalletContext.Provider value={value}>{children}</EarnedWalletContext.Provider>;
}

export function useEarnedWallet() {
  return useContext(EarnedWalletContext);
}
