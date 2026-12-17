import prisma from '@/lib/prisma';
import { MiniAppShell } from '@/components/miniapp/mini-app-shell';
import { AuctionsBrowser } from '@/components/miniapp/auctions-browser';
import { browseAuctions, countLiveEarnedAuctions } from '@/lib/miniapp-data';
import { carriedBidsByAuction } from '@/lib/reauction';
import { blockedAuctionIds } from '@/lib/eligibility';
import { getBidCountsByAuction, getFavoriteAuctionIds, getShellUser } from '@/lib/miniapp-user';
import { getSettings } from '@/lib/settings';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Auctions' };

type Status = 'ALL' | 'LIVE' | 'ENDING_SOON' | 'ENDED' | 'WINNERS';

export default async function AuctionsPage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string; q?: string; status?: string; type?: string }>;
}) {
  const params = await searchParams;
  const status = (['ALL', 'LIVE', 'ENDING_SOON', 'ENDED', 'WINNERS'] as const).includes(
    params.status as Status
  )
    ? (params.status as Status)
    : 'LIVE';
  // Only the earned filter exists: "paid only" is not something anyone asks for.
  const auctionType = params.type === 'EARNED' ? 'EARNED' : undefined;

  const [user, categories, settings] = await Promise.all([
    getShellUser(),
    prisma.category.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { displayOrder: 'asc' },
      select: { id: true, name: true, nameAm: true },
    }),
    getSettings(),
  ]);

  const { auctions, total } = await browseAuctions({
    categoryId: params.category,
    search: params.q,
    status,
    auctionType,
    take: 48,
  });

  const [favorites, bidCounts, carriedBids, blockedAuctions, liveEarned] = await Promise.all([
    getFavoriteAuctionIds(user?.bidderId),
    getBidCountsByAuction(user?.bidderId),
    carriedBidsByAuction(user?.bidderId),
    blockedAuctionIds(user?.bidderId),
    countLiveEarnedAuctions(),
  ]);

  return (
    <MiniAppShell user={user}>
      <AuctionsBrowser
        auctions={auctions}
        total={total}
        categories={categories}
        favorites={Array.from(favorites)}
        activeCategory={params.category ?? ''}
        activeStatus={status}
        activeType={auctionType ?? ''}
        showEarnedFilter={liveEarned > 0 || auctionType === 'EARNED'}
        query={params.q ?? ''}
        connected={Boolean(user)}
        bidCounts={bidCounts}
        carriedBids={carriedBids}
        blockedAuctions={blockedAuctions}
      />
    </MiniAppShell>
  );
}
