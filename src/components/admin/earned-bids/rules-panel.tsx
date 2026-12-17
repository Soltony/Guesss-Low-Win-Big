'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, FlaskConical, Info, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { StatusBadge } from '@/components/admin/status-badge';
import { EmptyRow, TableCard } from '@/components/admin/data-shell';
import { useToast } from '@/hooks/use-toast';
import { describeRule, MAX_BIDS_PER_RULE, type RuleCopyContext } from '@/lib/earned-rules';
import { sendEarnedChange } from './mutate';

export interface RuleRow {
  id: string;
  source: string;
  name: string;
  minAmount: number | null;
  maxAmount: number | null;
  bidsAwarded: number;
  active: boolean;
  startsAt: string | null;
  endsAt: string | null;
  /** Events judged under this rule; a rule with any cannot be deleted. */
  eventCount: number;
  /** Switched on and inside its campaign window right now. */
  live: boolean;
}

interface Draft {
  id?: string;
  source: 'DEPOSIT' | 'REFERRAL';
  name: string;
  minAmount: string;
  maxAmount: string;
  bidsAwarded: string;
  active: boolean;
  startsAt: string;
  endsAt: string;
}

function toLocalInput(iso: string | null) {
  if (!iso) return '';
  const date = new Date(iso);
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function money(value: number | null, currency: string) {
  if (value === null) return '—';
  return `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${currency}`;
}

function windowText(rule: RuleRow) {
  if (!rule.startsAt && !rule.endsAt) return 'Always';
  const fmt = (iso: string) => new Date(iso).toLocaleDateString('en-GB');
  if (rule.startsAt && rule.endsAt) return `${fmt(rule.startsAt)} – ${fmt(rule.endsAt)}`;
  return rule.startsAt ? `From ${fmt(rule.startsAt)}` : `Until ${fmt(rule.endsAt!)}`;
}

const EMPTY_DRAFT: Draft = {
  source: 'DEPOSIT',
  name: '',
  minAmount: '',
  maxAmount: '',
  bidsAwarded: '1',
  active: true,
  startsAt: '',
  endsAt: '',
};

export function EarningRulesPanel({
  rules,
  canCreate,
  canUpdate,
  canDelete,
  copy,
  approvalRequired,
}: {
  rules: RuleRow[];
  canCreate: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  copy: RuleCopyContext;
  approvalRequired: boolean;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<RuleRow | null>(null);

  const deposits = rules
    .filter((rule) => rule.source === 'DEPOSIT')
    .sort((a, b) => (a.minAmount ?? 0) - (b.minAmount ?? 0));
  const referrals = rules.filter((rule) => rule.source === 'REFERRAL');

  // Two live tiers whose bands overlap are allowed — the more generous one
  // wins — but an operator should know they have built that.
  const overlaps = useMemo(() => {
    const live = deposits.filter((rule) => rule.live);
    const found: string[] = [];
    for (let i = 0; i < live.length; i += 1) {
      for (let j = i + 1; j < live.length; j += 1) {
        const a = live[i];
        const b = live[j];
        const aMax = a.maxAmount ?? Number.POSITIVE_INFINITY;
        const bMax = b.maxAmount ?? Number.POSITIVE_INFINITY;
        if ((b.minAmount ?? 0) <= aMax && (a.minAmount ?? 0) <= bMax) {
          found.push(`"${a.name}" and "${b.name}"`);
        }
      }
    }
    return found;
  }, [deposits]);

  const liveReferrals = referrals.filter((rule) => rule.live);

  const report = (result: Awaited<ReturnType<typeof sendEarnedChange>>, done: string) => {
    if (!result.ok) {
      toast({ variant: 'destructive', title: 'Not saved', description: result.message });
      return false;
    }
    toast({ title: result.pending ? 'Sent for approval' : done, description: result.message });
    router.refresh();
    return true;
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setSaving(true);
    setFormError(null);
    const body = {
      source: draft.source,
      name: draft.name,
      minAmount: draft.source === 'DEPOSIT' ? draft.minAmount : null,
      maxAmount: draft.source === 'DEPOSIT' ? draft.maxAmount || null : null,
      bidsAwarded: draft.bidsAwarded,
      active: draft.active,
      startsAt: draft.startsAt ? new Date(draft.startsAt).toISOString() : null,
      endsAt: draft.endsAt ? new Date(draft.endsAt).toISOString() : null,
    };
    const result = await sendEarnedChange(
      draft.id ? `/api/admin/earned-bids/rules/${draft.id}` : '/api/admin/earned-bids/rules',
      draft.id ? 'PATCH' : 'POST',
      body
    );
    setSaving(false);
    if (!result.ok) {
      setFormError(result.message ?? 'Could not save the rule.');
      return;
    }
    report(result, draft.id ? 'Rule updated' : 'Rule created');
    setDraft(null);
  };

  const toggle = async (rule: RuleRow, active: boolean) => {
    const result = await sendEarnedChange(`/api/admin/earned-bids/rules/${rule.id}`, 'PATCH', {
      active,
    });
    report(result, active ? 'Rule switched on' : 'Rule switched off');
  };

  const remove = async () => {
    if (!removing) return;
    const result = await sendEarnedChange(`/api/admin/earned-bids/rules/${removing.id}`, 'DELETE');
    if (report(result, 'Rule removed')) setRemoving(null);
  };

  const edit = (rule: RuleRow) => {
    setFormError(null);
    setDraft({
      id: rule.id,
      source: rule.source === 'REFERRAL' ? 'REFERRAL' : 'DEPOSIT',
      name: rule.name,
      minAmount: rule.minAmount?.toString() ?? '',
      maxAmount: rule.maxAmount?.toString() ?? '',
      bidsAwarded: String(rule.bidsAwarded),
      active: rule.active,
      startsAt: toLocalInput(rule.startsAt),
      endsAt: toLocalInput(rule.endsAt),
    });
  };

  const draftPreview =
    draft && Number(draft.bidsAwarded) > 0
      ? describeRule(
          {
            source: draft.source,
            minAmount: draft.minAmount ? Number(draft.minAmount) : 0,
            maxAmount: draft.maxAmount ? Number(draft.maxAmount) : null,
            bidsAwarded: Math.trunc(Number(draft.bidsAwarded)),
          },
          copy
        )
      : null;

  const ruleTable = (title: string, description: string, rows: RuleRow[], deposit: boolean) => (
    <div className="space-y-2">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <TableCard>
        <table className="w-full min-w-[860px] text-sm">
          <thead className="border-b border-border bg-secondary/50 text-left">
            <tr>
              <th className="px-4 py-2.5 font-semibold">Rule</th>
              {deposit && <th className="px-4 py-2.5 font-semibold">Deposit band</th>}
              <th className="px-4 py-2.5 text-right font-semibold">Free bids</th>
              <th className="px-4 py-2.5 font-semibold">Campaign</th>
              <th className="px-4 py-2.5 text-right font-semibold">Events</th>
              <th className="px-4 py-2.5 font-semibold">On</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.length === 0 && (
              <EmptyRow
                colSpan={deposit ? 7 : 6}
                message={deposit ? 'No deposit tiers yet — deposits earn nothing.' : 'No referral rule yet — referrals earn nothing.'}
              />
            )}
            {rows.map((rule) => (
              <tr key={rule.id} className="align-top hover:bg-secondary/30">
                <td className="px-4 py-2.5">
                  <p className="font-medium">{rule.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    “{describeRule(rule, copy)}”
                  </p>
                  {rule.active && !rule.live && (
                    <p className="mt-0.5 text-xs text-warning">Outside its campaign window</p>
                  )}
                </td>
                {deposit && (
                  <td className="px-4 py-2.5 tabular-nums">
                    {money(rule.minAmount, copy.currency)} –{' '}
                    {rule.maxAmount === null ? 'no limit' : money(rule.maxAmount, copy.currency)}
                  </td>
                )}
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                  {rule.bidsAwarded}
                </td>
                <td className="px-4 py-2.5 text-xs">{windowText(rule)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{rule.eventCount}</td>
                <td className="px-4 py-2.5">
                  <Switch
                    checked={rule.active}
                    disabled={!canUpdate}
                    onCheckedChange={(checked) => toggle(rule, checked)}
                    aria-label={`Switch ${rule.name} ${rule.active ? 'off' : 'on'}`}
                  />
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 text-right">
                  {canUpdate && (
                    <Button variant="ghost" size="sm" onClick={() => edit(rule)} aria-label="Edit">
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  {canDelete && rule.eventCount === 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive"
                      onClick={() => setRemoving(rule)}
                      aria-label="Remove"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableCard>
    </div>
  );

  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <div className="space-y-5 xl:col-span-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="max-w-2xl text-sm text-muted-foreground">
            What each deposit and referral is worth. When more than one tier matches a deposit, the
            most generous one applies. Every event keeps a copy of the rule it was judged under, so
            editing a rule never changes what was already granted.
            {approvalRequired && ' Changes here need a second approver.'}
          </p>
          {canCreate && (
            <Button
              size="sm"
              onClick={() => {
                setFormError(null);
                setDraft({ ...EMPTY_DRAFT });
              }}
            >
              <Plus className="mr-1.5 h-4 w-4" />
              Add rule
            </Button>
          )}
        </div>

        {overlaps.length > 0 && (
          <Alert>
            <Info className="h-4 w-4" />
            <AlertDescription className="text-xs">
              Overlapping live tiers: {overlaps.join('; ')}. A deposit inside both earns the more
              generous tier only — never both.
            </AlertDescription>
          </Alert>
        )}
        {liveReferrals.length > 1 && (
          <Alert>
            <Info className="h-4 w-4" />
            <AlertDescription className="text-xs">
              {liveReferrals.length} referral rules are live at once. A referral earns the most
              generous of them only.
            </AlertDescription>
          </Alert>
        )}

        {ruleTable(
          'Deposit tiers',
          `Money arriving in a customer’s ${copy.bankName} account from another bank, as core banking reports it.`,
          deposits,
          true
        )}
        {ruleTable(
          'Referral rewards',
          `Paid to the referrer when someone they referred to ${copy.referralAppName} opens an account. The person referred earns nothing.`,
          referrals,
          false
        )}
      </div>

      <RuleSimulator currency={copy.currency} />

      <Dialog open={draft !== null} onOpenChange={(open) => !open && setDraft(null)}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{draft?.id ? 'Edit earning rule' : 'New earning rule'}</DialogTitle>
            <DialogDescription>
              {approvalRequired
                ? 'Saved as a request — it takes effect once a second admin approves it.'
                : 'Takes effect as soon as it is saved.'}
            </DialogDescription>
          </DialogHeader>

          {draft && (
            <form onSubmit={save} className="space-y-3">
              {formError && (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="r-source">Rewards</Label>
                  <select
                    id="r-source"
                    value={draft.source}
                    disabled={Boolean(draft.id)}
                    onChange={(event) =>
                      setDraft({ ...draft, source: event.target.value as Draft['source'] })
                    }
                    className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
                  >
                    <option value="DEPOSIT">Deposits from other banks</option>
                    <option value="REFERRAL">Referrals that open an account</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="r-bids">Free bids awarded</Label>
                  <Input
                    id="r-bids"
                    type="number"
                    min={1}
                    max={MAX_BIDS_PER_RULE}
                    step={1}
                    required
                    value={draft.bidsAwarded}
                    onChange={(event) => setDraft({ ...draft, bidsAwarded: event.target.value })}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="r-name">Name</Label>
                <Input
                  id="r-name"
                  required
                  maxLength={100}
                  value={draft.name}
                  placeholder={draft.source === 'DEPOSIT' ? 'Deposit 5,000 ETB or more' : 'Refer a friend'}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </div>

              {draft.source === 'DEPOSIT' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="r-min">Minimum deposit ({copy.currency})</Label>
                    <Input
                      id="r-min"
                      type="number"
                      min={0.01}
                      step={0.01}
                      required
                      value={draft.minAmount}
                      onChange={(event) => setDraft({ ...draft, minAmount: event.target.value })}
                    />
                    <p className="text-xs text-muted-foreground">Inclusive.</p>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="r-max">Maximum deposit ({copy.currency})</Label>
                    <Input
                      id="r-max"
                      type="number"
                      min={0.01}
                      step={0.01}
                      value={draft.maxAmount}
                      placeholder="No limit"
                      onChange={(event) => setDraft({ ...draft, maxAmount: event.target.value })}
                    />
                    <p className="text-xs text-muted-foreground">
                      Inclusive. Leave empty for no upper limit.
                    </p>
                  </div>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="r-start">Campaign starts</Label>
                  <Input
                    id="r-start"
                    type="datetime-local"
                    value={draft.startsAt}
                    onChange={(event) => setDraft({ ...draft, startsAt: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="r-end">Campaign ends</Label>
                  <Input
                    id="r-end"
                    type="datetime-local"
                    value={draft.endsAt}
                    onChange={(event) => setDraft({ ...draft, endsAt: event.target.value })}
                  />
                </div>
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  Optional — leave both empty for a rule that always applies. Use them for a
                  limited-time promotion, e.g. double bids for a month.
                </p>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
                <div>
                  <Label htmlFor="r-active">Switched on</Label>
                  <p className="text-xs text-muted-foreground">
                    A rule that is off earns nothing but stays on record.
                  </p>
                </div>
                <Switch
                  id="r-active"
                  checked={draft.active}
                  onCheckedChange={(checked) => setDraft({ ...draft, active: checked })}
                />
              </div>

              {draftPreview && (
                <p className="rounded-lg bg-secondary/60 p-3 text-xs">
                  <span className="font-semibold">Customers will read:</span> “{draftPreview}”
                </p>
              )}

              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setDraft(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {approvalRequired ? 'Request approval' : 'Save rule'}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove “{removing?.name}”?</DialogTitle>
            <DialogDescription>
              Nobody has earned anything under this rule yet, so it can be removed outright.
              {approvalRequired && ' A second admin has to approve the removal.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>
              Keep it
            </Button>
            <Button variant="destructive" onClick={remove}>
              Remove rule
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface Preview {
  status: string;
  reasonCode: string | null;
  reason: string;
  bidsBeforeCaps: number;
  bids: number;
  rule: { id: string; name: string } | null;
  usage?: { depositRewardsToday: number; referralRewardsThisMonth: number; bidsThisMonth: number };
  expiresAt: string | null;
}

/** Runs an imaginary event through the live rules and caps. Records nothing. */
function RuleSimulator({ currency }: { currency: string }) {
  const [source, setSource] = useState<'DEPOSIT' | 'REFERRAL'>('DEPOSIT');
  const [amount, setAmount] = useState('5000');
  const [txCurrency, setTxCurrency] = useState(currency);
  const [sourceBank, setSourceBank] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const response = await sendEarnedChange('/api/admin/earned-bids/simulate', 'POST', {
      source,
      amount: source === 'DEPOSIT' ? amount : undefined,
      currency: source === 'DEPOSIT' ? txCurrency : undefined,
      sourceBank: source === 'DEPOSIT' ? sourceBank : undefined,
      phoneNumber: phone,
    });
    setBusy(false);
    if (!response.ok) {
      setResult(null);
      setError(response.message ?? 'Could not run the simulation.');
      return;
    }
    setResult(response.data as Preview);
  };

  return (
    <Card className="h-fit">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <FlaskConical className="h-4 w-4" />
          Try a rule
        </CardTitle>
        <CardDescription>
          See what an event would earn under the live rules and caps. Nothing is recorded and
          nobody is credited.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={run} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="s-source">Event</Label>
            <select
              id="s-source"
              value={source}
              onChange={(event) => setSource(event.target.value as 'DEPOSIT' | 'REFERRAL')}
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="DEPOSIT">Deposit from another bank</option>
              <option value="REFERRAL">Referral opened an account</option>
            </select>
          </div>
          {source === 'DEPOSIT' && (
            <>
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2 space-y-1.5">
                  <Label htmlFor="s-amount">Amount</Label>
                  <Input
                    id="s-amount"
                    type="number"
                    min={0.01}
                    step={0.01}
                    required
                    value={amount}
                    onChange={(event) => setAmount(event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="s-currency">Currency</Label>
                  <Input
                    id="s-currency"
                    maxLength={8}
                    value={txCurrency}
                    onChange={(event) => setTxCurrency(event.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="s-bank">Source bank code (optional)</Label>
                <Input
                  id="s-bank"
                  maxLength={64}
                  value={sourceBank}
                  onChange={(event) => setSourceBank(event.target.value)}
                />
              </div>
            </>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="s-phone">
              {source === 'DEPOSIT' ? 'Customer mobile' : 'Referrer mobile'} (optional)
            </Label>
            <Input
              id="s-phone"
              inputMode="tel"
              placeholder="0911234567"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Give one to apply the caps against that customer’s real history.
            </p>
          </div>
          <Button type="submit" variant="secondary" className="w-full" disabled={busy}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Simulate
          </Button>
        </form>

        {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
        {result && (
          <div className="mt-4 space-y-2 rounded-lg border border-border p-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <StatusBadge status={result.status} />
              <span className="text-lg font-bold tabular-nums">
                {result.bids} free bid{result.bids === 1 ? '' : 's'}
              </span>
            </div>
            {result.bidsBeforeCaps !== result.bids && (
              <p className="text-xs text-muted-foreground">
                The rule offers {result.bidsBeforeCaps}; the caps leave {result.bids}.
              </p>
            )}
            {result.rule && (
              <p className="text-xs">
                Rule: <span className="font-medium">{result.rule.name}</span>
              </p>
            )}
            <p className="text-xs text-muted-foreground">{result.reason}</p>
            {result.usage && (
              <p className="text-xs text-muted-foreground">
                History: {result.usage.depositRewardsToday} rewarded deposit(s) in 24 h,{' '}
                {result.usage.referralRewardsThisMonth} rewarded referral(s) and{' '}
                {result.usage.bidsThisMonth} free bid(s) earned in 30 days.
              </p>
            )}
            {result.bids > 0 && (
              <p className="text-xs text-muted-foreground">
                {result.expiresAt
                  ? `Would expire ${new Date(result.expiresAt).toLocaleDateString('en-GB')}.`
                  : 'Would never expire.'}
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
