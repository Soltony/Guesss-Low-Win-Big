'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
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

/** Reverses one deposit from the console — the fallback for a reversal core banking cannot send. */
export function ReverseDepositButton({
  eventId,
  reference,
  bidsGranted,
  approvalRequired,
}: {
  eventId: string;
  reference: string;
  bidsGranted: number;
  approvalRequired: boolean;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    const result = await sendEarnedChange(
      `/api/admin/earned-bids/events/${eventId}/reverse`,
      'POST',
      { reason }
    );
    setBusy(false);
    if (!result.ok) {
      toast({ variant: 'destructive', title: 'Not reversed', description: result.message });
      return;
    }
    toast({
      title: result.pending ? 'Sent for approval' : 'Deposit reversed',
      description: result.pending
        ? result.message
        : `${result.data.bidsRevoked} free bid(s) taken back; ${result.data.bidsAlreadyUsed} had already been played.`,
    });
    setOpen(false);
    setReason('');
    router.refresh();
  };

  return (
    <>
      <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setOpen(true)}>
        <Undo2 className="mr-1 h-3.5 w-3.5" />
        Reverse
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reverse deposit {reference}</DialogTitle>
            <DialogDescription>
              Takes back whatever is still unplayed of the {bidsGranted} free bid(s) this deposit
              earned. Bids already placed with them stand. Use this only when the bank has reversed
              the transfer and core banking cannot send the reversal itself.
              {approvalRequired && ' A second admin has to approve it.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor={`reason-${eventId}`}>Reason</Label>
            <Textarea
              id={`reason-${eventId}`}
              rows={3}
              maxLength={300}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="e.g. Transfer recalled by the sending bank, ticket #…"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={busy || reason.trim().length < 5} onClick={submit}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {approvalRequired ? 'Request reversal' : 'Reverse deposit'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
