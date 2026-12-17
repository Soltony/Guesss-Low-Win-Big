'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, MinusCircle, PlusCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { sendEarnedChange } from './mutate';

/** Adds free bids to, or takes them from, one customer's wallet. */
export function WalletAdjustButtons({
  phoneNumber,
  available,
  approvalRequired,
  maxAdjustment,
}: {
  phoneNumber: string;
  available: number;
  approvalRequired: boolean;
  maxAdjustment: number;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [kind, setKind] = useState<'GRANT' | 'REVOKE' | null>(null);
  const [bids, setBids] = useState('1');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const close = () => {
    setKind(null);
    setBids('1');
    setNote('');
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!kind) return;
    setBusy(true);
    const result = await sendEarnedChange('/api/admin/earned-bids/wallets', 'POST', {
      phoneNumber,
      kind,
      bids,
      note,
    });
    setBusy(false);
    if (!result.ok) {
      toast({ variant: 'destructive', title: 'Not applied', description: result.message });
      return;
    }
    toast({
      title: result.pending ? 'Sent for approval' : 'Wallet updated',
      description: result.pending ? result.message : `New balance: ${result.data.balance} free bid(s).`,
    });
    close();
    router.refresh();
  };

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => setKind('GRANT')}>
          <PlusCircle className="mr-1.5 h-4 w-4" />
          Add free bids
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={available <= 0}
          onClick={() => setKind('REVOKE')}
        >
          <MinusCircle className="mr-1.5 h-4 w-4" />
          Take back
        </Button>
      </div>

      <Dialog open={kind !== null} onOpenChange={(open) => !open && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {kind === 'GRANT' ? 'Add free bids' : 'Take back free bids'} — {phoneNumber}
            </DialogTitle>
            <DialogDescription>
              {kind === 'GRANT'
                ? 'Added as a new batch with the usual validity. Use for goodwill or to correct a missed reward.'
                : `Taken from the batches closest to expiring first. The customer holds ${available}.`}
              {approvalRequired && ' A second admin has to approve it.'}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="adj-bids">Free bids</Label>
              <Input
                id="adj-bids"
                type="number"
                min={1}
                max={kind === 'REVOKE' ? Math.max(1, available) : maxAdjustment}
                step={1}
                required
                value={bids}
                onChange={(event) => setBids(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="adj-note">Reason</Label>
              <Textarea
                id="adj-note"
                rows={3}
                required
                minLength={5}
                maxLength={300}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="e.g. Deposit on 12 Dec missed by the integration, ticket #…"
              />
              <p className="text-xs text-muted-foreground">
                Kept in the audit log against this customer.
              </p>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant={kind === 'REVOKE' ? 'destructive' : 'default'}
                disabled={busy || note.trim().length < 5}
              >
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {approvalRequired ? 'Request approval' : kind === 'GRANT' ? 'Add' : 'Take back'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
