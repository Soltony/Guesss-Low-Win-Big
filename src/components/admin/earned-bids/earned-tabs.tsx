'use client';

import { useSearchParams } from 'next/navigation';
import { Award, Gift, PlugZap, ScrollText, Wallet } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { TabPermission } from '@/lib/permissions';

const TAB_ICONS: Record<string, typeof Gift> = {
  rules: Gift,
  events: ScrollText,
  wallets: Wallet,
  rewards: Award,
  integration: PlugZap,
};

/**
 * The Earned Bids tabs. The panels are rendered on the server and handed in;
 * this only switches between them. The open tab lives in the address and is
 * read from it on every render, not just the first: a link that changes it
 * (the customer's number in Partner events opens their wallet) is a client-side
 * navigation that keeps this component mounted, so a tab chosen once at mount
 * would stay put while the URL moved on. Choosing a tab rewrites the address
 * with replaceState, which Next.js feeds back through useSearchParams.
 */
export function EarnedTabs({
  tabs,
  panels,
}: {
  tabs: TabPermission[];
  panels: Record<string, React.ReactNode>;
}) {
  const searchParams = useSearchParams();

  if (tabs.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
        Your role opens this page but has no sections on it. Ask an administrator to grant a tab
        under <strong>Earned Bids</strong> in Access Control.
      </div>
    );
  }

  const requested = searchParams.get('tab');
  const current = tabs.some((tab) => tab.tab === requested) ? requested! : tabs[0].tab;

  const select = (value: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', value);
    // Filters belong to the tab they were set on.
    for (const key of ['page', 'q', 'source', 'status']) url.searchParams.delete(key);
    window.history.replaceState(null, '', url.toString());
  };

  return (
    <Tabs value={current} onValueChange={select}>
      <TabsList className="flex-wrap">
        {tabs.map((tab) => {
          const Icon = TAB_ICONS[tab.tab];
          return (
            <TabsTrigger key={tab.tab} value={tab.tab}>
              {Icon && <Icon className="mr-1.5 h-4 w-4" />}
              {tab.label}
            </TabsTrigger>
          );
        })}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent key={tab.tab} value={tab.tab} className="mt-4">
          {panels[tab.tab]}
        </TabsContent>
      ))}
    </Tabs>
  );
}
