import { NextRequest, NextResponse } from 'next/server';
import { isGuardFailure, jsonError, requirePermission } from '@/lib/api';
import { requestChange } from '@/lib/approvals';
import {
  MAX_REWARD_CUSTOMERS,
  counted,
  parseRewardTerms,
  rewardRecipients,
  rewardSummary,
} from '@/lib/earned-reward-rules';
import { previewReward, recordReward } from '@/lib/earned-rewards';
import { isUploadFailure, readParticipantUpload } from '@/lib/participant-upload';
import { secureUuid } from '@/lib/random';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Asks for free bids to be given to a list of customers.
 *
 * A form with the list as `file` (typed numbers arrive as a text file too, so
 * both are read the same way), `bidsPerCustomer` and `reason`. With `preview`
 * set it only reports what the reward would do. Otherwise it is recorded and
 * sent for approval, always: `security.requireApprovalForEarnedBids` governs
 * the other earned-bid changes and is deliberately not consulted here.
 */
export async function POST(req: NextRequest) {
  const guard = await requirePermission('earned-bids.rewards', 'create');
  if (isGuardFailure(guard)) return guard.response;
  const { user } = guard;

  const upload = await readParticipantUpload(req);
  if (isUploadFailure(upload)) return jsonError(upload.error, upload.status);

  const parsedTerms = parseRewardTerms(upload.fields);
  if ('error' in parsedTerms) return jsonError(parsedTerms.error, 400);
  const { terms } = parsedTerms;

  const list = rewardRecipients(upload.parsed);
  const customers = list.recipients.length;
  if (customers === 0) {
    return jsonError(
      list.rejected.length > 0
        ? `No customer to reward: ${counted(list.rejected.length, 'row')} could not be used.`
        : 'No phone numbers were found in what you supplied.',
      400,
      { rejected: list.rejected.slice(0, 20), rejectedTotal: list.rejected.length }
    );
  }
  if (customers > MAX_REWARD_CUSTOMERS) {
    return jsonError(
      `That list holds ${customers.toLocaleString('en-US')} customers. One reward can go to ${MAX_REWARD_CUSTOMERS.toLocaleString('en-US')} at most, so split it into several.`,
      413
    );
  }

  if (upload.fields.preview) {
    return NextResponse.json({ preview: await previewReward(terms, list, upload.parsed.duplicates) });
  }

  const rewardId = secureUuid();
  const change = await requestChange(
    {
      entityType: 'EarnedBidReward',
      entityId: rewardId,
      action: 'CREATE',
      // Shown field by field in Approvals. The customers themselves are on the
      // reward's own page, which the request links to.
      payload: {
        customers,
        bidsPerCustomer: terms.bidsPerCustomer,
        totalBids: customers * terms.bidsPerCustomer,
        reason: terms.reason,
      },
      summary: rewardSummary(terms, list.recipients),
      user,
    },
    (tx, changeId) => recordReward(tx, { id: rewardId, changeId, terms, recipients: list.recipients })
  );

  return NextResponse.json({
    pending: true,
    changeId: change.id,
    rewardId,
    message: 'The reward was sent for approval. No wallet changes until a second admin approves it.',
  });
}
