'use client';

import { Gift, PlugZap, ScrollText, Wallet } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { TabPermission } from '@/lib/permissions';

const TAB_ICONS: Record<string, typeof Gift> = {
  rules: Gift,
  events: ScrollText,
  wallets: Wallet,
  integration: PlugZap,
};

/**
 * The Earned Bids tabs. The panels are rendered on the server and handed in;
 * this only switches between them, and keeps the open tab in the address so a
 * reload, a filter submit or a link from Approvals lands on the same one.
 */
export function EarnedTabs({
  tabs,
  active,
  panels,
}: {
  tabs: TabPermission[];
  active: string;
  panels: Record<string, React.ReactNode>;
}) {
  if (tabs.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
        Your role opens this page but has no sections on it. Ask an administrator to grant a tab
        under <strong>Earned Bids</strong> in Access Control.
      </div>
    );
  }

  const initial = tabs.some((tab) => tab.tab === active) ? active : tabs[0].tab;

  const remember = (value: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', value);
    // Filters belong to the tab they were set on.
    for (const key of ['page', 'q', 'source', 'status']) url.searchParams.delete(key);
    window.history.replaceState(null, '', url.toString());
  };

  return (
    <Tabs defaultValue={initial} onValueChange={remember}>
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
