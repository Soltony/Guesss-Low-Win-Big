import Link from 'next/link';
import { Lock } from 'lucide-react';
import prisma from '@/lib/prisma';
import { MiniAppShell } from '@/components/miniapp/mini-app-shell';
import { EmptyState } from '@/components/miniapp/section-heading';
import { FreeBidsView, type FreeBidGrant } from '@/components/miniapp/free-bids-view';
import { getShellUser } from '@/lib/miniapp-user';
import { walletGrants } from '@/lib/earned-bids';
import { browseAuctions } from '@/lib/miniapp-data';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Free bids' };

/**
 * The customer's free-bid wallet: what they hold, when it lapses, how to earn
 * more, where it came from, and the earned auctions open to spend it on.
 */
export default async function FreeBidsPage() {
  const user = await getShellUser();

  if (!user) {
    return (
      <MiniAppShell user={null}>
        <div className="px-4 py-10">
          <EmptyState
            icon={Lock}
            title="Connect to see your free bids"
            description="Open GuessLow from the super app so we can identify your account."
            action={
              <Link
                href="/connect"
                className="rounded-md bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
              >
                Connect
              </Link>
            }
          />
        </div>
      </MiniAppShell>
    );
  }

  const [grants, { auctions }, earned, played] = await Promise.all([
    walletGrants(user.phone, 50),
    browseAuctions({ status: 'LIVE', auctionType: 'EARNED', take: 6 }),
    // Bids handed back from a cancelled auction were earned once already, so
    // counting their return as well would inflate the total.
    prisma.earnedBidGrant.aggregate({
      where: { phoneNumber: user.phone, source: { not: 'RETURNED' } },
      _sum: { granted: true },
    }),
    prisma.bid.count({
      where: { bidderId: user.bidderId, earnedGrantId: { not: null }, status: 'ACTIVE' },
    }),
  ]);

  // Only what the customer's own screen needs. The operator's note on a manual
  // grant is written for colleagues, so it never leaves the server.
  const history: FreeBidGrant[] = grants.map((grant) => ({
    id: grant.id,
    source: grant.source,
    status: grant.status,
    granted: grant.granted,
    consumed: grant.consumed,
    remaining: grant.remaining,
    revoked: grant.revoked,
    expiresAt: grant.expiresAt,
    expired: grant.expired,
    createdAt: grant.createdAt,
    depositAmount: grant.depositAmount,
    depositCurrency: grant.depositCurrency,
    reversed: grant.reversed,
  }));

  return (
    <MiniAppShell user={user}>
      <FreeBidsView
        history={history}
        totals={{ earned: earned._sum.granted ?? 0, played }}
        auctions={auctions.map((auction) => ({
          id: auction.id,
          code: auction.code,
          title: auction.title,
          imageUrl: auction.imageUrl ?? auction.images[0] ?? null,
          endAt: auction.endAt,
        }))}
      />
    </MiniAppShell>
  );
}
