'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, Award, FileSpreadsheet, Info, Loader2, X } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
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
import {
  MAX_REWARD_BIDS,
  counted,
  onePerLine,
  type RejectedRecipient,
  type RewardPreview,
} from '@/lib/earned-reward-rules';
import { sendEarnedChange } from './mutate';

const ACCEPTED = '.csv,.txt,.tsv,.xlsx,.xlsm';

interface Failure {
  message: string;
  rejected: RejectedRecipient[];
  rejectedTotal: number;
}

/**
 * Asks for free bids to be given to a list of customers.
 *
 * Two steps, because a list is easy to get wrong and the maker is the person
 * who can tell: the server reads it back (who is on it, what it adds up to,
 * what was left out) and only then is it sent for approval. What was typed
 * survives closing the dialog, and is cleared once the request is raised.
 */
export function RewardCustomersButton() {
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [numbers, setNumbers] = useState('');
  const [file, setFile] = useState<File | null>(null);
  // Starts empty: typing 5 after a ready-made 1 gives everyone 15.
  const [bids, setBids] = useState('');
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<RewardPreview | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async (previewOnly: boolean) => {
    const form = new FormData();
    // Typed numbers go as a small text file, so the server reads both the same way.
    form.append('file', file ?? new File([onePerLine(numbers)], 'typed.txt', { type: 'text/plain' }));
    form.append('bidsPerCustomer', bids);
    form.append('reason', reason);
    if (previewOnly) form.append('preview', '1');

    setBusy(true);
    setFailure(null);
    const result = await sendEarnedChange('/api/admin/earned-bids/rewards', 'POST', form);
    setBusy(false);

    if (!result.ok) {
      setFailure({
        message: result.message ?? 'That did not work. Please try again.',
        rejected: result.data?.rejected ?? [],
        rejectedTotal: result.data?.rejectedTotal ?? 0,
      });
      return;
    }
    if (previewOnly) {
      setPreview(result.data.preview);
      return;
    }

    toast({ title: 'Sent for approval', description: result.message });
    setOpen(false);
    setNumbers('');
    setFile(null);
    setBids('');
    setReason('');
    setPreview(null);
    router.refresh();
  };

  const back = () => {
    setPreview(null);
    setFailure(null);
  };

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <Award className="mr-1.5 h-4 w-4" />
        Reward customers
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{preview ? 'Check the reward' : 'Reward customers'}</DialogTitle>
            <DialogDescription>
              {preview
                ? 'Nothing has been sent yet. Once you send it, a second admin has to approve it before any wallet changes.'
                : 'Give free bids to one customer or to thousands. A second admin has to approve it before any wallet changes.'}
            </DialogDescription>
          </DialogHeader>

          {preview ? (
            <Review preview={preview} />
          ) : (
            <form
              id="reward-form"
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                void send(true);
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="reward-numbers">Customers</Label>
                {file ? (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-input px-3 py-2 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      <FileSpreadsheet className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{file.name}</span>
                    </span>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setFile(null)}>
                      <X className="mr-1 h-3.5 w-3.5" />
                      Remove
                    </Button>
                  </div>
                ) : (
                  <>
                    <Textarea
                      id="reward-numbers"
                      rows={5}
                      value={numbers}
                      onChange={(event) => setNumbers(event.target.value)}
                      placeholder={'0911234567\n0922345678, Sara Tesfaye'}
                      className="font-mono text-xs"
                    />
                    <p className="text-xs text-muted-foreground">
                      One mobile number on each line, or separated by commas. A name after the number
                      is optional.
                    </p>
                    <Label htmlFor="reward-file" className="block pt-1 text-xs font-normal">
                      Or choose a .csv, .txt or .xlsx file. A list exported from Content →
                      Participant lists works as it is.
                    </Label>
                    <Input
                      id="reward-file"
                      type="file"
                      accept={ACCEPTED}
                      onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                    />
                  </>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="reward-bids">Free bids for each customer</Label>
                <Input
                  id="reward-bids"
                  type="number"
                  min={1}
                  max={MAX_REWARD_BIDS}
                  step={1}
                  required
                  value={bids}
                  onChange={(event) => setBids(event.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="reward-reason">Reason</Label>
                <Textarea
                  id="reward-reason"
                  rows={2}
                  required
                  minLength={5}
                  maxLength={300}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="e.g. Customer appreciation week, approved by Marketing"
                />
                <p className="text-xs text-muted-foreground">
                  The approver reads this, and it stays on each customer’s record. Customers do not
                  see it.
                </p>
              </div>
            </form>
          )}

          {failure && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription className="space-y-1 text-xs">
                <p className="font-semibold">{failure.message}</p>
                <RejectedRows rows={failure.rejected} total={failure.rejectedTotal} />
              </AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            {preview ? (
              <>
                <Button type="button" variant="outline" disabled={busy} onClick={back}>
                  Back
                </Button>
                <Button type="button" disabled={busy} onClick={() => void send(false)}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Send for approval
                </Button>
              </>
            ) : (
              <>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  form="reward-form"
                  disabled={
                    busy || (!file && !numbers.trim()) || !bids || reason.trim().length < 5
                  }
                >
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Review
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Review({ preview }: { preview: RewardPreview }) {
  const more = preview.customers - preview.sample.length;
  const notes = [
    preview.duplicates > 0 &&
      `Repeated on the list: ${counted(preview.duplicates, 'row')}. Each customer is rewarded once.`,
    preview.notOpened > 0 &&
      `Not on GuessLow yet: ${counted(preview.notOpened, 'customer')}. Their free bids wait for them until they open it.`,
    preview.barred > 0 &&
      `Suspended or blocked on GuessLow: ${counted(preview.barred, 'customer')}. They cannot play until that is lifted.`,
  ].filter((note): note is string => Boolean(note));

  return (
    <div className="space-y-4 text-sm">
      <dl className="grid grid-cols-3 gap-2 text-center">
        {[
          ['Customers', preview.customers],
          ['Free bids each', preview.bidsPerCustomer],
          ['Free bids in total', preview.totalBids],
        ].map(([label, value]) => (
          <div
            key={label}
            className="flex flex-col-reverse rounded-lg border border-border bg-secondary/40 px-2 py-3"
          >
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-xl font-bold tabular-nums">{value.toLocaleString('en-US')}</dd>
          </div>
        ))}
      </dl>

      <dl className="space-y-2 text-xs">
        <div>
          <dt className="font-semibold">Reason</dt>
          <dd className="break-words text-muted-foreground">{preview.reason}</dd>
        </div>
        <div>
          <dt className="font-semibold">Validity</dt>
          <dd className="text-muted-foreground">
            {preview.validityDays > 0
              ? `${counted(preview.validityDays, 'day')} from approval, as set in Settings → Earned Bids`
              : 'The free bids never expire'}
          </dd>
        </div>
        <div>
          <dt className="font-semibold">Message</dt>
          <dd className="text-muted-foreground">
            {preview.notifies
              ? 'Each customer is told by SMS once it is approved'
              : 'No SMS is sent, because messages about free bids are switched off'}
          </dd>
        </div>
        <div>
          <dt className="font-semibold">Going to</dt>
          <dd className="text-muted-foreground">
            <ul>
              {preview.sample.map((recipient) => (
                <li key={recipient.phoneNumber}>
                  <span className="font-mono">{recipient.phoneNumber}</span>
                  {recipient.fullName && ` ${recipient.fullName}`}
                </li>
              ))}
              {more > 0 && <li>and {more.toLocaleString('en-US')} more</li>}
            </ul>
          </dd>
        </div>
      </dl>

      {(preview.rejectedTotal > 0 || preview.doubledUp > 0) && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription className="space-y-1 text-xs">
            {preview.doubledUp > 0 && (
              <p className="font-semibold">
                Two phone numbers on one row: {counted(preview.doubledUp, 'row')}. Only the first is
                rewarded, so give every customer a row of their own.
              </p>
            )}
            {preview.rejectedTotal > 0 && (
              <>
                <p className="font-semibold">
                  Left out, and not rewarded: {counted(preview.rejectedTotal, 'row')}
                </p>
                <RejectedRows rows={preview.rejected} total={preview.rejectedTotal} />
              </>
            )}
          </AlertDescription>
        </Alert>
      )}

      {notes.length > 0 && (
        <Alert>
          <Info className="h-4 w-4" />
          <AlertDescription className="space-y-1 text-xs">
            {notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function RejectedRows({ rows, total }: { rows: RejectedRecipient[]; total: number }) {
  if (rows.length === 0) return null;
  return (
    <ul className="max-h-32 overflow-y-auto">
      {rows.map((row, index) => (
        <li key={index}>
          {row.line !== null && `Row ${row.line}: `}
          <span className="font-mono">{row.value || '(empty)'}</span> — {row.reason}
        </li>
      ))}
      {total > rows.length && <li>and {(total - rows.length).toLocaleString('en-US')} more</li>}
    </ul>
  );
}
