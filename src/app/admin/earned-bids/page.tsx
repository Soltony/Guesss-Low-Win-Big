import Link from 'next/link';
import { headers } from 'next/headers';
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { PageHeader } from '@/components/admin/page-header';
import { StatCard, StatGrid } from '@/components/admin/stat-card';
import { EmptyRow, FilterBar, Pager, TableCard } from '@/components/admin/data-shell';
import { StatusBadge } from '@/components/admin/status-badge';
import { EarnedTabs } from '@/components/admin/earned-bids/earned-tabs';
import { EarningRulesPanel } from '@/components/admin/earned-bids/rules-panel';
import { ReverseDepositButton } from '@/components/admin/earned-bids/event-actions';
import { RewardCustomersButton } from '@/components/admin/earned-bids/reward-customers';
import { WalletAdjustButtons } from '@/components/admin/earned-bids/wallet-adjust';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getCurrentUser } from '@/lib/session';
import { hasPermission, readableTabs, type TabPermission } from '@/lib/permissions';
import { getSettings } from '@/lib/settings';
import { normalizePhone, parseEthiopianMobile, toNum } from '@/lib/format';
import {
  MAX_MANUAL_ADJUSTMENT,
  earnedBalance,
  earnedConfigFrom,
  earnedOverview,
  loadEarningRules,
  ruleUsage,
  walletGrants,
  type EarnedConfig,
} from '@/lib/earned-bids';
import { counted, type RewardEffects } from '@/lib/earned-reward-rules';
import { listRewards, rewardDetail, rewardEffects, type RewardView } from '@/lib/earned-rewards';
import { EARNING_EVENT_STATUSES, EARNING_SOURCES, ruleIsLive } from '@/lib/earned-rules';
import { partnerStatuses } from '@/lib/integration-auth';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Earned Bids' };

const PAGE_SIZE = 25;

type Params = {
  tab?: string;
  q?: string;
  source?: string;
  status?: string;
  page?: string;
  phone?: string;
  reward?: string;
};

/** The page of one tab's table. The address holds a single `page`, and it belongs to the open tab. */
function pageOf(params: Params, tab: string): number {
  return params.tab === tab ? Math.max(1, Math.trunc(Number(params.page)) || 1) : 1;
}

function dateTime(value: Date | string | null | undefined) {
  return value ? new Date(value).toLocaleString('en-GB') : '—';
}

export default async function EarnedBidsPage({
  searchParams,
}: {
  searchParams: Promise<Params>;
}) {
  const params = await searchParams;
  const user = await getCurrentUser({ allowRefresh: false });
  const tabs = readableTabs(user, 'earned-bids');
  const tab = (key: string) => tabs.find((entry) => entry.tab === key);

  const [settings, overview] = await Promise.all([getSettings(), earnedOverview()]);
  const config = earnedConfigFrom(settings);
  const approvalRequired = Boolean(settings['security.requireApprovalForEarnedBids']);
  const granted30 = overview.eventsLast30Days
    .filter((row) => row.status === 'GRANTED')
    .reduce((sum, row) => sum + row.count, 0);
  const events30 = overview.eventsLast30Days.reduce((sum, row) => sum + row.count, 0);

  const panels: Record<string, React.ReactNode> = {};
  if (tab('rules')) panels.rules = await rulesPanel(tab('rules')!, config, approvalRequired);
  if (tab('events')) panels.events = await eventsPanel(params, tab('events')!, approvalRequired);
  if (tab('wallets')) panels.wallets = await walletsPanel(params, tab('wallets')!, approvalRequired);
  if (tab('rewards')) {
    panels.rewards = await rewardsPanel(params, tab('rewards')!, {
      wallets: Boolean(tab('wallets')),
      approvals: hasPermission(user, 'approvals', 'read'),
    });
  }
  if (tab('integration')) panels.integration = await integrationPanel(config);

  return (
    <>
      <PageHeader
        title="Earned Bids"
        description="Free bids customers earn from deposits and referrals or are given as rewards, and spend on earned auctions."
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/admin/settings">Programme settings</Link>
          </Button>
        }
      />

      {!config.enabled && (
        <div className="mb-4 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
          Earning is switched off in Settings → Earned Bids. Deposits and referrals are still
          received and recorded, but earn nothing. Free bids customers already hold can still be
          played.
        </div>
      )}

      <StatGrid>
        <StatCard
          label="Free bids outstanding"
          value={overview.outstanding.toLocaleString()}
          hint={`${overview.walletsWithBalance.toLocaleString()} customer(s) holding some`}
          tone="primary"
        />
        <StatCard
          label="Earned · 30 days"
          value={overview.grantedLast30Days.toLocaleString()}
          hint={
            `${granted30} of ${events30} event(s) earned bids` +
            (overview.rewardedLast30Days > 0
              ? ` · ${overview.rewardedLast30Days.toLocaleString()} more given as rewards`
              : '')
          }
          tone="success"
        />
        <StatCard label="Played · 30 days" value={overview.spentLast30Days.toLocaleString()} />
        <StatCard
          label="Expired unplayed"
          value={overview.expiredUnused.toLocaleString()}
          tone={overview.expiredUnused > 0 ? 'warning' : 'default'}
        />
      </StatGrid>

      <div className="mt-6">
        <EarnedTabs tabs={tabs} panels={panels} />
      </div>
    </>
  );
}

// --------------------------------------
// RULES
// --------------------------------------

async function rulesPanel(perm: TabPermission, config: EarnedConfig, approvalRequired: boolean) {
  const rules = await loadEarningRules(true);
  const usage = await ruleUsage(rules.map((rule) => rule.id));
  const now = new Date();

  return (
    <>
      {(!config.depositsEnabled || !config.referralsEnabled) && (
        <div className="mb-4 rounded-xl border border-border bg-secondary/40 px-4 py-3 text-xs">
          {!config.depositsEnabled && 'Deposits are switched off in Settings, so deposit tiers earn nothing right now. '}
          {!config.referralsEnabled && 'Referrals are switched off in Settings, so referral rules earn nothing right now.'}
        </div>
      )}
      <EarningRulesPanel
        rules={rules.map((rule) => ({
          id: rule.id,
          source: rule.source,
          name: rule.name,
          minAmount: rule.minAmount,
          maxAmount: rule.maxAmount,
          bidsAwarded: rule.bidsAwarded,
          active: rule.active,
          startsAt: rule.startsAt ? new Date(rule.startsAt).toISOString() : null,
          endsAt: rule.endsAt ? new Date(rule.endsAt).toISOString() : null,
          eventCount: usage[rule.id] ?? 0,
          live: ruleIsLive(rule, now),
        }))}
        canCreate={perm.canCreate}
        canUpdate={perm.canUpdate}
        canDelete={perm.canDelete}
        copy={config.copy}
        approvalRequired={approvalRequired}
      />
    </>
  );
}

// --------------------------------------
// EVENTS
// --------------------------------------

async function eventsPanel(params: Params, perm: TabPermission, approvalRequired: boolean) {
  const page = pageOf(params, 'events');
  const source = EARNING_SOURCES.includes(params.source as any) ? params.source : undefined;
  const status = EARNING_EVENT_STATUSES.includes(params.status as any) ? params.status : undefined;
  const q = params.q?.trim();
  const phoneQ = q && /^[+\d\s-]+$/.test(q) ? normalizePhone(q) : q;

  const where: Prisma.EarningEventWhereInput = {
    ...(source ? { source } : {}),
    ...(status ? { status } : {}),
    ...(q
      ? {
          OR: [
            { externalRef: { contains: q } },
            { phoneNumber: { contains: phoneQ } },
            { refereePhone: { contains: phoneQ } },
          ],
        }
      : {}),
  };

  const [events, total] = await Promise.all([
    prisma.earningEvent.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true,
        source: true,
        partner: true,
        externalRef: true,
        phoneNumber: true,
        refereePhone: true,
        accountMasked: true,
        amount: true,
        currency: true,
        sourceBank: true,
        status: true,
        reasonCode: true,
        reason: true,
        bidsGranted: true,
        reversedAt: true,
        bidsRevoked: true,
        createdAt: true,
        rule: { select: { name: true } },
      },
    }),
    prisma.earningEvent.count({ where }),
  ]);

  return (
    <>
      <FilterBar>
        <input type="hidden" name="tab" value="events" />
        <div className="min-w-[240px] flex-1">
          <Label htmlFor="ev-q" className="text-xs">
            Search
          </Label>
          <Input id="ev-q" name="q" defaultValue={q} placeholder="Partner reference or mobile number" />
        </div>
        <div className="min-w-[150px]">
          <Label htmlFor="ev-source" className="text-xs">
            Source
          </Label>
          <select
            id="ev-source"
            name="source"
            defaultValue={source ?? ''}
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="">All</option>
            <option value="DEPOSIT">Deposits</option>
            <option value="REFERRAL">Referrals</option>
          </select>
        </div>
        <div className="min-w-[150px]">
          <Label htmlFor="ev-status" className="text-xs">
            Outcome
          </Label>
          <select
            id="ev-status"
            name="status"
            defaultValue={status ?? ''}
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="">All</option>
            <option value="GRANTED">Granted</option>
            <option value="CAPPED">Capped</option>
            <option value="NOT_ELIGIBLE">Not eligible</option>
          </select>
        </div>
        <Button type="submit" variant="secondary">
          Apply
        </Button>
      </FilterBar>

      <TableCard>
        <table className="w-full min-w-[1100px] text-sm">
          <thead className="border-b border-border bg-secondary/50 text-left">
            <tr>
              <th className="px-4 py-2.5 font-semibold">Received</th>
              <th className="px-4 py-2.5 font-semibold">Event</th>
              <th className="px-4 py-2.5 font-semibold">Customer</th>
              <th className="px-4 py-2.5 font-semibold">Details</th>
              <th className="px-4 py-2.5 font-semibold">Outcome</th>
              <th className="px-4 py-2.5 text-right font-semibold">Free bids</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {events.length === 0 && (
              <EmptyRow
                colSpan={7}
                message={
                  q || source || status
                    ? 'No events match these filters.'
                    : 'Nothing received from the partners yet.'
                }
              />
            )}
            {events.map((event) => (
              <tr key={event.id} className="align-top hover:bg-secondary/30">
                <td className="px-4 py-2.5 text-xs text-muted-foreground">
                  {dateTime(event.createdAt)}
                </td>
                <td className="px-4 py-2.5">
                  <p className="font-medium">{event.source === 'DEPOSIT' ? 'Deposit' : 'Referral'}</p>
                  <p className="font-mono text-xs text-muted-foreground">{event.externalRef}</p>
                </td>
                <td className="px-4 py-2.5">
                  <Link
                    href={`/admin/earned-bids?tab=wallets&phone=${event.phoneNumber}`}
                    className="font-mono text-xs hover:text-primary"
                  >
                    {event.phoneNumber}
                  </Link>
                  {event.source === 'REFERRAL' && (
                    <p className="text-xs text-muted-foreground">referrer</p>
                  )}
                </td>
                <td className="px-4 py-2.5 text-xs">
                  {event.source === 'DEPOSIT' ? (
                    <>
                      <p className="font-semibold tabular-nums">
                        {toNum(event.amount).toLocaleString('en-US', { maximumFractionDigits: 2 })}{' '}
                        {event.currency ?? ''}
                      </p>
                      <p className="text-muted-foreground">
                        {[event.sourceBank && `from ${event.sourceBank}`, event.accountMasked && `to ${event.accountMasked}`]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </p>
                    </>
                  ) : (
                    <p className="text-muted-foreground">
                      Referred{' '}
                      {event.refereePhone && <span className="font-mono">{event.refereePhone}</span>}
                      {event.refereePhone && event.accountMasked && ' · '}
                      {event.accountMasked && `account ${event.accountMasked}`}
                    </p>
                  )}
                </td>
                <td className="max-w-[280px] px-4 py-2.5">
                  <StatusBadge status={event.status} />
                  <p className="mt-1 text-xs text-muted-foreground">
                    {event.rule?.name && event.status === 'GRANTED' ? `${event.rule.name}. ` : ''}
                    {event.status !== 'GRANTED' || event.reasonCode ? event.reason : ''}
                  </p>
                  {event.reversedAt && (
                    <p className="mt-1 text-xs text-destructive">
                      Reversed {dateTime(event.reversedAt)} — {event.bidsRevoked} taken back
                    </p>
                  )}
                </td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                  {event.bidsGranted}
                </td>
                <td className="px-4 py-2.5 text-right">
                  {perm.canUpdate &&
                    event.source === 'DEPOSIT' &&
                    !event.reversedAt &&
                    event.bidsGranted > 0 && (
                      <ReverseDepositButton
                        eventId={event.id}
                        reference={event.externalRef}
                        bidsGranted={event.bidsGranted}
                        approvalRequired={approvalRequired}
                      />
                    )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Pager
          page={page}
          pageSize={PAGE_SIZE}
          total={total}
          basePath="/admin/earned-bids"
          params={{ tab: 'events', q, source, status }}
        />
      </TableCard>
    </>
  );
}

// --------------------------------------
// WALLETS
// --------------------------------------

const GRANT_SOURCE_LABELS: Record<string, string> = {
  DEPOSIT: 'Deposit',
  REFERRAL: 'Referral',
  MANUAL: 'Manual',
  REWARD: 'Reward',
  RETURNED: 'Returned',
};

async function walletsPanel(params: Params, perm: TabPermission, approvalRequired: boolean) {
  const raw = params.phone?.trim() ?? '';
  const phone = raw ? parseEthiopianMobile(raw) : null;

  const lookup = (
    <FilterBar>
      <input type="hidden" name="tab" value="wallets" />
      <div className="min-w-[240px] flex-1">
        <Label htmlFor="w-phone" className="text-xs">
          Customer mobile number
        </Label>
        <Input id="w-phone" name="phone" defaultValue={raw} placeholder="0911234567" inputMode="tel" />
      </div>
      <Button type="submit" variant="secondary">
        Open wallet
      </Button>
    </FilterBar>
  );

  if (!phone) {
    const recent = await prisma.earnedBidGrant.findMany({
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        phoneNumber: true,
        source: true,
        granted: true,
        remaining: true,
        status: true,
        createdAt: true,
      },
    });
    return (
      <>
        {lookup}
        {raw && (
          <p className="mb-3 text-sm text-destructive">
            “{raw}” is not an Ethiopian mobile number.
          </p>
        )}
        <h3 className="mb-2 text-sm font-semibold">Recently credited</h3>
        <TableCard>
          <table className="w-full min-w-[720px] text-sm">
            <thead className="border-b border-border bg-secondary/50 text-left">
              <tr>
                <th className="px-4 py-2.5 font-semibold">When</th>
                <th className="px-4 py-2.5 font-semibold">Customer</th>
                <th className="px-4 py-2.5 font-semibold">Source</th>
                <th className="px-4 py-2.5 text-right font-semibold">Granted</th>
                <th className="px-4 py-2.5 text-right font-semibold">Left</th>
                <th className="px-4 py-2.5 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {recent.length === 0 && <EmptyRow colSpan={6} message="No free bids have been credited yet." />}
              {recent.map((grant) => (
                <tr key={grant.id} className="hover:bg-secondary/30">
                  <td className="px-4 py-2.5 text-xs text-muted-foreground">{dateTime(grant.createdAt)}</td>
                  <td className="px-4 py-2.5">
                    <Link
                      href={`/admin/earned-bids?tab=wallets&phone=${grant.phoneNumber}`}
                      className="font-mono text-xs hover:text-primary"
                    >
                      {grant.phoneNumber}
                    </Link>
                  </td>
                  <td className="px-4 py-2.5 text-xs">{GRANT_SOURCE_LABELS[grant.source] ?? grant.source}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{grant.granted}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{grant.remaining}</td>
                  <td className="px-4 py-2.5">
                    <StatusBadge status={grant.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableCard>
      </>
    );
  }

  const [bidder, balance, grants, bids, adjustments] = await Promise.all([
    prisma.bidder.findUnique({
      where: { phoneNumber: phone },
      select: { id: true, fullName: true, status: true },
    }),
    earnedBalance(phone),
    walletGrants(phone, 100),
    prisma.bid.findMany({
      where: { bidder: { phoneNumber: phone }, earnedGrantId: { not: null } },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        status: true,
        createdAt: true,
        auction: { select: { id: true, code: true, title: true } },
      },
    }),
    prisma.auditLog.findMany({
      where: { entity: 'EarnedBidWallet', entityId: phone },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, action: true, actorName: true, details: true, createdAt: true },
    }),
  ]);

  return (
    <>
      {lookup}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-4 rounded-xl border border-border bg-card p-4">
        <div>
          <p className="font-mono text-sm font-semibold">{phone}</p>
          {bidder ? (
            <p className="text-sm">
              <Link href={`/admin/bidders/${bidder.id}`} className="hover:text-primary">
                {bidder.fullName || 'GuessLow bidder'}
              </Link>{' '}
              <StatusBadge status={bidder.status} className="ml-1" />
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              Has not opened GuessLow yet — free bids wait here until they do.
            </p>
          )}
          <p className="mt-2 text-3xl font-bold tabular-nums">
            {balance.available}{' '}
            <span className="text-base font-medium text-muted-foreground">free bid(s) available</span>
          </p>
          {balance.nextExpiry && (
            <p className="text-xs text-warning">
              {balance.expiringCount} expire {new Date(balance.nextExpiry).toLocaleDateString('en-GB')}
            </p>
          )}
        </div>
        {perm.canUpdate && (
          <WalletAdjustButtons
            phoneNumber={phone}
            available={balance.available}
            approvalRequired={approvalRequired}
            maxAdjustment={MAX_MANUAL_ADJUSTMENT}
          />
        )}
      </div>

      <h3 className="mb-2 text-sm font-semibold">Batches</h3>
      <TableCard className="mb-5">
        <table className="w-full min-w-[900px] text-sm">
          <thead className="border-b border-border bg-secondary/50 text-left">
            <tr>
              <th className="px-4 py-2.5 font-semibold">Credited</th>
              <th className="px-4 py-2.5 font-semibold">From</th>
              <th className="px-4 py-2.5 text-right font-semibold">Granted</th>
              <th className="px-4 py-2.5 text-right font-semibold">Played</th>
              <th className="px-4 py-2.5 text-right font-semibold">Revoked</th>
              <th className="px-4 py-2.5 text-right font-semibold">Left</th>
              <th className="px-4 py-2.5 font-semibold">Expires</th>
              <th className="px-4 py-2.5 font-semibold">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {grants.length === 0 && <EmptyRow colSpan={8} message="This customer has never been credited." />}
            {grants.map((grant) => (
              <tr key={grant.id} className="align-top hover:bg-secondary/30">
                <td className="px-4 py-2.5 text-xs text-muted-foreground">{dateTime(grant.createdAt)}</td>
                <td className="px-4 py-2.5 text-xs">
                  <p className="font-medium">{GRANT_SOURCE_LABELS[grant.source] ?? grant.source}</p>
                  {grant.detail && <p className="text-muted-foreground">{grant.detail}</p>}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{grant.granted}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{grant.consumed}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{grant.revoked}</td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{grant.remaining}</td>
                <td className="px-4 py-2.5 text-xs">
                  {grant.expiresAt ? new Date(grant.expiresAt).toLocaleDateString('en-GB') : 'Never'}
                </td>
                <td className="px-4 py-2.5">
                  {grant.expired && grant.status === 'ACTIVE' && grant.remaining > 0 ? (
                    <Badge variant="outline">Expired</Badge>
                  ) : (
                    <StatusBadge status={grant.status} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableCard>

      <div className="grid gap-5 lg:grid-cols-2">
        <div>
          <h3 className="mb-2 text-sm font-semibold">Played on</h3>
          <TableCard>
            <table className="w-full text-sm">
              <tbody className="divide-y divide-border">
                {bids.length === 0 && <EmptyRow colSpan={3} message="No free bids played yet." />}
                {bids.map((bid) => (
                  <tr key={bid.id} className="hover:bg-secondary/30">
                    <td className="px-4 py-2.5 text-xs text-muted-foreground">{dateTime(bid.createdAt)}</td>
                    <td className="px-4 py-2.5 text-xs">
                      <Link href={`/admin/auctions/${bid.auction.id}`} className="hover:text-primary">
                        #{bid.auction.code}
                      </Link>{' '}
                      <span className="text-muted-foreground">{bid.auction.title}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusBadge status={bid.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableCard>
        </div>
        <div>
          <h3 className="mb-2 text-sm font-semibold">Manual adjustments</h3>
          <TableCard>
            <table className="w-full text-sm">
              <tbody className="divide-y divide-border">
                {adjustments.length === 0 && <EmptyRow colSpan={3} message="No manual adjustments." />}
                {adjustments.map((entry) => {
                  let details: { bids?: number; note?: string } = {};
                  try {
                    details = JSON.parse(entry.details ?? '{}');
                  } catch {
                    details = {};
                  }
                  const grant = entry.action === 'EARNED_BIDS_MANUAL_GRANT';
                  return (
                    <tr key={entry.id} className="align-top hover:bg-secondary/30">
                      <td className="px-4 py-2.5 text-xs text-muted-foreground">{dateTime(entry.createdAt)}</td>
                      <td className="px-4 py-2.5 text-xs">
                        <p className={grant ? 'font-semibold text-success' : 'font-semibold text-destructive'}>
                          {grant ? '+' : '−'}
                          {details.bids ?? '?'} free bid(s)
                        </p>
                        {details.note && <p className="text-muted-foreground">{details.note}</p>}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-muted-foreground">{entry.actorName ?? '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableCard>
        </div>
      </div>
    </>
  );
}

// --------------------------------------
// REWARDS
// --------------------------------------

/** Who decided a reward and when, or what it is waiting for. */
function RewardDecision({ reward }: { reward: RewardView }) {
  return (
    <>
      <StatusBadge status={reward.status} />
      <p className="mt-1 text-xs text-muted-foreground">
        {reward.status === 'PENDING'
          ? 'Waiting for a second admin'
          : [reward.decidedBy, dateTime(reward.decidedAt)].filter(Boolean).join(' · ')}
      </p>
      {reward.comment && <p className="mt-1 text-xs text-muted-foreground">“{reward.comment}”</p>}
    </>
  );
}

async function rewardsPanel(
  params: Params,
  perm: TabPermission,
  can: { wallets: boolean; approvals: boolean }
) {
  const page = pageOf(params, 'rewards');
  if (params.reward) {
    const detail = await rewardDetail(params.reward, page, PAGE_SIZE);
    if (detail) {
      const effects = detail.reward.status === 'PENDING' ? await rewardEffects() : null;
      return rewardPage(detail, page, can, effects);
    }
  }

  const { rewards, total } = await listRewards(page, PAGE_SIZE);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Free bids you give customers yourselves, outside the earning rules. Every reward waits for
          a second admin, and no wallet changes until they approve it.
        </p>
        {perm.canCreate && <RewardCustomersButton />}
      </div>

      {params.reward && (
        <p className="mb-3 text-sm text-destructive">That reward could not be found.</p>
      )}

      <TableCard>
        <table className="w-full min-w-[980px] text-sm">
          <thead className="border-b border-border bg-secondary/50 text-left">
            <tr>
              <th className="px-4 py-2.5 font-semibold">Requested</th>
              <th className="px-4 py-2.5 font-semibold">Reason</th>
              <th className="px-4 py-2.5 text-right font-semibold">Customers</th>
              <th className="px-4 py-2.5 text-right font-semibold">Free bids each</th>
              <th className="px-4 py-2.5 text-right font-semibold">Total</th>
              <th className="px-4 py-2.5 text-right font-semibold">Played</th>
              <th className="px-4 py-2.5 font-semibold">Decision</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rewards.length === 0 && (
              <EmptyRow colSpan={8} message="No customers have been rewarded this way yet." />
            )}
            {rewards.map((reward) => (
              <tr key={reward.id} className="align-top hover:bg-secondary/30">
                <td className="px-4 py-2.5 text-xs text-muted-foreground">
                  {dateTime(reward.requestedAt)}
                  <span className="block">by {reward.requestedBy}</span>
                </td>
                <td className="max-w-[280px] break-words px-4 py-2.5">{reward.reason}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {reward.customers.toLocaleString()}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {reward.bidsPerCustomer.toLocaleString()}
                </td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                  {(reward.customers * reward.bidsPerCustomer).toLocaleString()}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {reward.status === 'APPROVED' ? reward.played.toLocaleString() : '—'}
                </td>
                <td className="max-w-[240px] px-4 py-2.5">
                  <RewardDecision reward={reward} />
                </td>
                <td className="px-4 py-2.5 text-right">
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/admin/earned-bids?tab=rewards&reward=${reward.id}`}>View</Link>
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Pager
          page={page}
          pageSize={PAGE_SIZE}
          total={total}
          basePath="/admin/earned-bids"
          params={{ tab: 'rewards' }}
        />
      </TableCard>
    </>
  );
}

/** One reward: what was asked for, what became of it, and everyone it is for. */
function rewardPage(
  { reward, recipients }: NonNullable<Awaited<ReturnType<typeof rewardDetail>>>,
  page: number,
  can: { wallets: boolean; approvals: boolean },
  /** What approving it would bring with it, while that is still to be decided. */
  effects: RewardEffects | null
) {
  const approved = reward.status === 'APPROVED';
  const total = reward.customers * reward.bidsPerCustomer;
  const columns = approved ? 5 : 3;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <Button asChild variant="ghost" size="sm">
          <Link href="/admin/earned-bids?tab=rewards">← All rewards</Link>
        </Button>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <a href={`/api/admin/earned-bids/rewards/${reward.id}`} download>
              Download the customers
            </a>
          </Button>
          {reward.status === 'PENDING' && can.approvals && (
            <Button asChild size="sm">
              <Link href="/admin/approvals">Open Approvals</Link>
            </Button>
          )}
        </div>
      </div>

      <div className="mb-5 grid gap-4 rounded-xl border border-border bg-card p-4 md:grid-cols-[1fr_auto]">
        <div className="min-w-0">
          <p className="text-lg font-semibold">
            {counted(reward.bidsPerCustomer, 'free bid')} each for {counted(reward.customers, 'customer')}
          </p>
          <p className="mt-1 break-words text-sm">{reward.reason}</p>
          <p className="mt-2 text-xs text-muted-foreground">
            Requested by {reward.requestedBy} · {dateTime(reward.requestedAt)}
          </p>
          <div className="mt-3">
            <RewardDecision reward={reward} />
          </div>
          {effects && (
            <p className="mt-1 text-xs text-muted-foreground">
              Once approved, the free bids{' '}
              {effects.validityDays > 0
                ? `last ${counted(effects.validityDays, 'day')}`
                : 'never expire'}
              , and {effects.notifies ? 'each customer is told by SMS' : 'no SMS is sent'}.
            </p>
          )}
        </div>
        <dl className="flex gap-6 text-right">
          <div className="flex flex-col-reverse justify-end">
            <dt className="text-xs text-muted-foreground">Free bids in total</dt>
            <dd className="text-2xl font-bold tabular-nums">{total.toLocaleString()}</dd>
          </div>
          {approved && (
            <div className="flex flex-col-reverse justify-end">
              <dt className="text-xs text-muted-foreground">Played so far</dt>
              <dd className="text-2xl font-bold tabular-nums">{reward.played.toLocaleString()}</dd>
            </div>
          )}
        </dl>
      </div>

      <TableCard>
        <table className="w-full min-w-[640px] text-sm">
          <thead className="border-b border-border bg-secondary/50 text-left">
            <tr>
              <th className="px-4 py-2.5 font-semibold">Customer</th>
              <th className="px-4 py-2.5 font-semibold">Name on the list</th>
              <th className="px-4 py-2.5 font-semibold">On GuessLow</th>
              {approved && (
                <>
                  <th className="px-4 py-2.5 text-right font-semibold">Played</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Left</th>
                </>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {recipients.length === 0 && <EmptyRow colSpan={columns} message="No customers on this page." />}
            {recipients.map(({ phoneNumber, fullName, bidder, grant }) => (
              <tr key={phoneNumber} className="hover:bg-secondary/30">
                <td className="px-4 py-2.5 font-mono text-xs">
                  {can.wallets ? (
                    <Link
                      href={`/admin/earned-bids?tab=wallets&phone=${phoneNumber}`}
                      className="hover:text-primary"
                    >
                      {phoneNumber}
                    </Link>
                  ) : (
                    phoneNumber
                  )}
                </td>
                <td className="px-4 py-2.5">{fullName ?? '—'}</td>
                <td className="px-4 py-2.5 text-xs">
                  {bidder ? (
                    <>
                      {bidder.fullName || 'Registered'}
                      {bidder.status !== 'ACTIVE' && <StatusBadge status={bidder.status} className="ml-2" />}
                    </>
                  ) : (
                    <span className="text-muted-foreground">Not yet</span>
                  )}
                </td>
                {approved && (
                  <>
                    <td className="px-4 py-2.5 text-right tabular-nums">{grant?.consumed ?? 0}</td>
                    <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                      {grant?.remaining ?? 0}
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        <Pager
          page={page}
          pageSize={PAGE_SIZE}
          total={reward.customers}
          basePath="/admin/earned-bids"
          params={{ tab: 'rewards', reward: reward.id }}
        />
      </TableCard>
    </>
  );
}

// --------------------------------------
// INTEGRATION
// --------------------------------------

const SAMPLE_DEPOSIT = {
  transactionRef: 'FT24351ABCD1',
  phoneNumber: '251911234567',
  accountNumber: '1000123456789',
  amount: 7500,
  currency: 'ETB',
  sourceBank: 'CBE',
  transactionTime: '2026-12-17T09:30:00+03:00',
};

const SAMPLE_REVERSAL = {
  transactionRef: 'FT24351ABCD1',
  reversalRef: 'RV24351XYZ9',
  reason: 'Recalled by sending bank',
};

const SAMPLE_REFERRAL = {
  eventType: 'ACCOUNT_OPENED',
  referralId: 'REF-000123',
  referrerPhone: '251911234567',
  refereeAccountNumber: '1000987654321',
  accountOpenedAt: '2026-12-17T10:05:00+03:00',
  accountActivatedAt: null,
};

async function integrationPanel(config: EarnedConfig) {
  const headerList = await headers();
  const host = headerList.get('x-forwarded-host') ?? headerList.get('host') ?? 'your-guesslow-host';
  const proto =
    headerList.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  const base = `${proto}://${host}`;
  const partners = partnerStatuses();

  const endpoints = [
    { partner: 'Core banking', path: '/api/integrations/deposits', what: 'A deposit from another bank arrived', sample: SAMPLE_DEPOSIT },
    { partner: 'Core banking', path: '/api/integrations/deposits/reversals', what: 'A reported deposit was reversed', sample: SAMPLE_REVERSAL },
    { partner: 'Referral app', path: '/api/integrations/referrals', what: 'A referred person opened or activated an account', sample: SAMPLE_REFERRAL },
  ];

  const caps = config.caps;
  const limit = (n: number) => (n > 0 ? n.toLocaleString() : 'No limit');

  return (
    <div className="space-y-5">
      <div className="grid gap-3 md:grid-cols-2">
        {partners.map((partner) => (
          <div key={partner.partner} className="rounded-xl border border-border bg-card p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold">{partner.label}</p>
              {partner.enabled ? (
                <Badge variant="success">Receiving</Badge>
              ) : (
                <Badge variant="destructive">Not configured</Badge>
              )}
            </div>
            <dl className="mt-3 space-y-1.5 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">API key</dt>
                <dd>
                  <code>{partner.env.apiKey}</code> {partner.enabled ? '✓ set' : '✗ missing'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">Request signing</dt>
                <dd>
                  <code>{partner.env.signingSecret}</code>{' '}
                  {partner.signingRequired ? '✓ required' : '— optional (recommended)'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted-foreground">IP allowlist</dt>
                <dd>
                  <code>{partner.env.allowedIps}</code>{' '}
                  {partner.allowlistEntries > 0 ? `✓ ${partner.allowlistEntries} entr${partner.allowlistEntries === 1 ? 'y' : 'ies'}` : '— any address'}
                </dd>
              </div>
            </dl>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Credentials are environment variables on the server and are never shown here. Keys and
        secrets must be at least 24 random characters. The full partner contract — fields,
        responses, signing and retries — is in <code>docs/EARNED-BIDS-INTEGRATION.md</code>.
      </p>

      <div className="space-y-3">
        <h3 className="text-sm font-semibold">Endpoints</h3>
        {endpoints.map((endpoint) => (
          <details key={endpoint.path} className="rounded-xl border border-border bg-card p-4">
            <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2">
              <span>
                <span className="mr-2 rounded bg-secondary px-1.5 py-0.5 font-mono text-xs font-bold">
                  POST
                </span>
                <code className="text-xs">{base}{endpoint.path}</code>
              </span>
              <span className="text-xs text-muted-foreground">
                {endpoint.partner} · {endpoint.what}
              </span>
            </summary>
            <pre className="mt-3 overflow-x-auto rounded-lg bg-secondary/60 p-3 text-xs">
{`curl -X POST '${base}${endpoint.path}' \\
  -H 'Content-Type: application/json' \\
  -H 'X-Api-Key: <key>' \\
  -H 'X-Timestamp: <unix seconds>' \\
  -H 'X-Signature: <hex HMAC-SHA256 of "<timestamp>.<body>">' \\
  -d '${JSON.stringify(endpoint.sample)}'`}
            </pre>
          </details>
        ))}
      </div>

      <div className="rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Programme settings</h3>
          <Link href="/admin/settings" className="text-xs font-medium text-primary hover:underline">
            Change in Settings → Earned Bids
          </Link>
        </div>
        <dl className="mt-3 grid gap-x-6 gap-y-1.5 text-xs sm:grid-cols-2">
          {[
            ['Earning', config.enabled ? 'On' : 'Off'],
            ['Deposits earn', config.depositsEnabled ? 'Yes' : 'No'],
            ['Referrals earn', config.referralsEnabled ? 'Yes' : 'No'],
            ['Free bid validity', config.validityDays > 0 ? `${config.validityDays} day(s)` : 'Never expire'],
            ['Rewarded deposits / 24 h', limit(caps.maxDepositRewardsPerDay)],
            ['Rewarded referrals / 30 days', limit(caps.maxReferralRewardsPerMonth)],
            ['Free bids earned / 30 days', limit(caps.maxBidsPerMonth)],
            ['Excluded source banks', config.excludedSourceBanks.join(', ') || 'None'],
            ['Return free bids on cancel', config.returnBidsOnCancel ? 'Yes' : 'No'],
            ['Text customers when they earn', config.notifyOnGrant ? 'Yes' : 'No'],
          ].map(([label, value]) => (
            <div key={label} className="flex justify-between gap-2 border-b border-border/60 py-1">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
