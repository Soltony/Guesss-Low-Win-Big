import type { PendingChange } from '@prisma/client';
import prisma from './prisma';
import { getSettings, setSetting } from './settings';
import { createAuditLog } from './audit-log';
import { settleAuction } from './auction-engine';
import { AppLockError, acquireAppLock, type TxClient } from './db-lock';
import {
  applyAdjustment,
  createEarningRule,
  deleteEarningRule,
  parseAdjustment,
  returnEarnedBidsForAuction,
  reverseDeposit,
  updateEarningRule,
} from './earned-bids';
import { grantReward, startRewardMessages } from './earned-rewards';
import { parseRuleInput } from './earned-rules';
import type { PendingChangeAction, SessionUser } from './types';

/**
 * Maker–checker workflow.
 *
 * Sensitive operations are recorded as a PendingChange instead of being applied
 * directly. A second admin with `approve` on the module reviews the exact diff
 * and applies it. The maker can never approve their own change.
 */

export interface RequestChangeInput {
  entityType: string;
  entityId?: string;
  action: PendingChangeAction;
  payload: Record<string, unknown>;
  previousData?: Record<string, unknown> | null;
  summary?: string;
  user: SessionUser;
}

/** Field-level diff so reviewers see exactly what changed, not two blobs. */
export function diffFields(
  previous: Record<string, unknown> | null | undefined,
  next: Record<string, unknown>
): string[] {
  if (!previous) return Object.keys(next);
  const changed: string[] = [];
  for (const [key, value] of Object.entries(next)) {
    const before = previous[key];
    const normalize = (v: unknown) =>
      v instanceof Date ? v.toISOString() : v === null || v === undefined ? null : v;
    if (JSON.stringify(normalize(before)) !== JSON.stringify(normalize(value))) {
      changed.push(key);
    }
  }
  return changed;
}

export async function requiresApproval(kind: 'publish' | 'settings' | 'settlement' | 'earned') {
  const settings = await getSettings();
  if (kind === 'publish') return Boolean(settings['security.requireApprovalForPublish']);
  if (kind === 'settings') return Boolean(settings['security.requireApprovalForSettings']);
  if (kind === 'earned') return Boolean(settings['security.requireApprovalForEarnedBids']);
  return Boolean(settings['security.requireApprovalForSettlement']);
}

/**
 * Raises a request for a second admin to decide.
 *
 * `alongside` writes whatever only makes sense together with the request, in
 * the same transaction, so neither can exist without the other.
 */
export async function requestChange(
  input: RequestChangeInput,
  alongside?: (tx: TxClient, changeId: string) => Promise<void>
) {
  const changedFields = diffFields(input.previousData, input.payload);
  const data = {
    entityType: input.entityType,
    entityId: input.entityId,
    action: input.action,
    payload: JSON.stringify(input.payload),
    previousData: input.previousData ? JSON.stringify(input.previousData) : undefined,
    changedFields: JSON.stringify(changedFields),
    summary: input.summary,
    status: 'PENDING',
    createdById: input.user.id,
  };

  const change = alongside
    ? await prisma.$transaction(
        async (tx) => {
          const created = await tx.pendingChange.create({ data });
          await alongside(tx, created.id);
          return created;
        },
        { timeout: 60_000 }
      )
    : await prisma.pendingChange.create({ data });

  await createAuditLog({
    actorId: input.user.id,
    actorName: input.user.fullName,
    action: 'CHANGE_REQUESTED',
    entity: input.entityType,
    entityId: input.entityId,
    details: { changeId: change.id, action: input.action, changedFields, summary: input.summary },
  });

  return change;
}

export interface DecisionResult {
  ok: boolean;
  message: string;
  applied?: boolean;
}

/** Why a decision was not taken, in words meant for the person taking it. */
class DecisionRefused extends Error {}

/**
 * Long enough that this never runs out before the change has been applied. Most
 * changes apply through their own writes, which do not roll back with it: were
 * it to expire while a very large auction was settling, the auction would end up
 * settled and its request still pending. Staying open costs one connection, and
 * holds up nothing but another decision on the same request.
 */
const DECISION_TIMEOUT_MS = 15 * 60_000;

/**
 * Takes one decision at a time on a request, against its status as it stands
 * once any earlier decision has finished.
 *
 * Reading the status and then acting on it is not enough: two checkers
 * approving at the same moment would both find it PENDING and both apply it,
 * and a request withdrawn while it was being approved would end up applied and
 * marked withdrawn. This transaction takes no other lock, and nothing holding
 * one (a wallet, an auction) ever waits for a decision, so they cannot deadlock.
 */
async function decideOnce(
  changeId: string,
  decide: (tx: TxClient, change: PendingChange) => Promise<void>
): Promise<{ change: PendingChange } | { refused: string }> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        await acquireAppLock(tx, `guesslow:change:${changeId}`);
        const change = await tx.pendingChange.findUnique({ where: { id: changeId } });
        if (!change) throw new DecisionRefused('Change request not found.');
        if (change.status !== 'PENDING') {
          throw new DecisionRefused(`This request was already ${change.status.toLowerCase()}.`);
        }
        await decide(tx, change);
        return { change };
      },
      { timeout: DECISION_TIMEOUT_MS }
    );
  } catch (error) {
    if (error instanceof DecisionRefused) return { refused: error.message };
    if (error instanceof AppLockError) {
      return { refused: 'Someone else is deciding this request right now. Refresh to see the outcome.' };
    }
    throw error;
  }
}

export async function decideChange(
  changeId: string,
  decision: 'APPROVED' | 'REJECTED',
  user: SessionUser,
  comment?: string
): Promise<DecisionResult> {
  const outcome = await decideOnce(changeId, async (tx, change) => {
    if (change.createdById === user.id) {
      throw new DecisionRefused('You cannot approve a change you requested yourself.');
    }

    if (decision === 'APPROVED') {
      let applied = false;
      let applyError: string | null = null;
      try {
        applied = await applyChange(change, user, tx);
      } catch (error: any) {
        applyError = error?.message || 'Failed to apply the change.';
      }
      // Thrown rather than returned, so anything already written on `tx` is
      // rolled back and the request stays pending.
      if (!applied) throw new DecisionRefused(applyError || 'The change could not be applied.');
    }

    await tx.pendingChange.update({
      where: { id: changeId },
      data: { status: decision, approvedById: user.id, decidedAt: new Date(), comment },
    });
  });
  if ('refused' in outcome) return { ok: false, message: outcome.refused };
  const { change } = outcome;

  if (decision === 'REJECTED') {
    await createAuditLog({
      actorId: user.id,
      actorName: user.fullName,
      action: 'CHANGE_REJECTED',
      entity: change.entityType,
      entityId: change.entityId ?? undefined,
      details: { changeId, comment },
    });
    return { ok: true, message: 'Change request rejected.' };
  }

  await createAuditLog({
    actorId: user.id,
    actorName: user.fullName,
    action: 'CHANGE_APPROVED',
    entity: change.entityType,
    entityId: change.entityId ?? undefined,
    details: { changeId, action: change.action, comment },
  });

  if (change.entityType === 'EarnedBidReward') startRewardMessages();

  return { ok: true, message: 'Change approved and applied.', applied: true };
}

/** Takes back a request its maker no longer wants, unless it has been decided meanwhile. */
export async function withdrawChange(
  changeId: string,
  user: SessionUser,
  comment?: string
): Promise<DecisionResult> {
  const outcome = await decideOnce(changeId, async (tx, change) => {
    if (change.createdById !== user.id) {
      throw new DecisionRefused('Only the requester can withdraw this request.');
    }
    await tx.pendingChange.update({
      where: { id: changeId },
      data: { status: 'CANCELLED', decidedAt: new Date(), comment },
    });
  });
  if ('refused' in outcome) return { ok: false, message: outcome.refused };

  await createAuditLog({
    actorId: user.id,
    actorName: user.fullName,
    action: 'CHANGE_WITHDRAWN',
    entity: outcome.change.entityType,
    entityId: outcome.change.entityId ?? undefined,
    details: { changeId, comment },
  });
  return { ok: true, message: 'Request withdrawn.' };
}

/**
 * Applies an approved change. Each entity type states exactly what it accepts.
 *
 * Most apply through their own writes, before the approval is recorded. One
 * that must never be applied twice, or in part, writes through `tx` instead
 * and so commits together with the approval.
 */
async function applyChange(
  change: {
    id: string;
    entityType: string;
    entityId: string | null;
    action: string;
    payload: string;
    createdById: string;
  },
  user: SessionUser,
  tx: TxClient
): Promise<boolean> {
  const payload = JSON.parse(change.payload || '{}');
  const approver = { id: user.id, name: user.fullName };
  const ref = { changeId: change.id, requestedById: change.createdById };

  switch (change.entityType) {
    // Earned bids. Every payload is validated again here rather than trusted
    // from the request: the rules may have moved on while it waited.
    case 'EarningRule': {
      if (change.action === 'DELETE') {
        if (!change.entityId) throw new Error('Change is missing its rule reference.');
        await deleteEarningRule(change.entityId, approver, ref);
        return true;
      }
      const parsed = parseRuleInput(payload);
      if ('error' in parsed) throw new Error(parsed.error);
      if (change.action === 'CREATE') {
        await createEarningRule(parsed.rule, approver, ref);
        return true;
      }
      if (!change.entityId) throw new Error('Change is missing its rule reference.');
      await updateEarningRule(change.entityId, parsed.rule, approver, ref);
      return true;
    }

    case 'EarnedBidWallet': {
      await applyAdjustment(parseAdjustment(payload), approver, ref);
      return true;
    }

    case 'EarnedBidReward': {
      if (!change.entityId) throw new Error('Change is missing its reward reference.');
      try {
        await grantReward(tx, change.entityId, approver);
      } catch (error) {
        console.error('[approvals] crediting a reward failed', change.entityId, error);
        // True because `tx` rolls back with this: it is everyone or no one.
        throw new Error('The free bids could not be credited, so no customer received any. The request is still pending; please try again.');
      }
      return true;
    }

    case 'EarningEvent': {
      if (change.action !== 'CANCEL') {
        throw new Error(`Unsupported earning event change action: ${change.action}`);
      }
      await reverseDeposit(
        {
          transactionRef: String(payload.transactionRef ?? ''),
          reversalRef: null,
          reason: payload.reason ? String(payload.reason) : null,
        },
        { id: user.id, name: user.fullName, type: 'ADMIN' }
      );
      return true;
    }

    case 'Auction': {
      if (!change.entityId) throw new Error('Change is missing its auction reference.');

      if (change.action === 'PUBLISH') {
        const auction = await prisma.auction.findUnique({ where: { id: change.entityId } });
        if (!auction) throw new Error('Auction no longer exists.');
        const status = auction.startAt <= new Date() ? 'LIVE' : 'SCHEDULED';
        await prisma.auction.update({
          where: { id: change.entityId },
          data: { status, publishedAt: new Date() },
        });
        return true;
      }

      if (change.action === 'CANCEL') {
        const cancelled = await prisma.auction.update({
          where: { id: change.entityId },
          data: { status: 'CANCELLED', cancelledReason: payload.reason ?? 'Cancelled by admin' },
          select: { auctionType: true },
        });
        if (cancelled.auctionType === 'EARNED') {
          await returnEarnedBidsForAuction(change.entityId, { id: user.id, name: user.fullName });
        }
        return true;
      }

      if (change.action === 'SETTLE') {
        const result = await settleAuction(
          change.entityId,
          { id: user.id, name: user.fullName },
          { force: Boolean(payload.force) }
        );
        if (!result.settled) throw new Error(result.reason || 'Settlement was not applied.');
        return true;
      }

      if (change.action === 'UPDATE') {
        await prisma.auction.update({ where: { id: change.entityId }, data: payload });
        return true;
      }
      throw new Error(`Unsupported auction change action: ${change.action}`);
    }

    case 'SystemSetting': {
      const entries = Object.entries(payload as Record<string, string | number | boolean>);
      for (const [key, value] of entries) {
        await setSetting(key, value, user.id);
      }
      return true;
    }

    case 'Item': {
      if (change.action === 'CREATE') {
        await prisma.item.create({ data: { ...payload, createdById: user.id } });
        return true;
      }
      if (!change.entityId) throw new Error('Change is missing its item reference.');
      if (change.action === 'DELETE') {
        await prisma.item.update({ where: { id: change.entityId }, data: { status: 'INACTIVE' } });
        return true;
      }
      await prisma.item.update({ where: { id: change.entityId }, data: payload });
      return true;
    }

    case 'Category': {
      if (change.action === 'CREATE') {
        await prisma.category.create({ data: payload });
        return true;
      }
      if (!change.entityId) throw new Error('Change is missing its category reference.');
      await prisma.category.update({ where: { id: change.entityId }, data: payload });
      return true;
    }

    case 'Banner': {
      if (change.action === 'CREATE') {
        await prisma.banner.create({ data: payload });
        return true;
      }
      if (!change.entityId) throw new Error('Change is missing its banner reference.');
      if (change.action === 'DELETE') {
        await prisma.banner.delete({ where: { id: change.entityId } });
        return true;
      }
      await prisma.banner.update({ where: { id: change.entityId }, data: payload });
      return true;
    }

    default:
      throw new Error(`No apply handler is registered for ${change.entityType}.`);
  }
}

export async function pendingCountForUser(user: SessionUser) {
  return prisma.pendingChange.count({
    where: { status: 'PENDING', NOT: { createdById: user.id } },
  });
}
