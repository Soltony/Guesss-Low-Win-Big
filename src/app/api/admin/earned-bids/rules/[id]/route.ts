import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { isGuardFailure, jsonError, readJsonBody, requirePermission } from '@/lib/api';
import { diffFields, requestChange, requiresApproval } from '@/lib/approvals';
import {
  EarningRuleError,
  deleteEarningRule,
  loadEarningRules,
  ruleInputFromRow,
  ruleUsage,
  serializeRuleInput,
  updateEarningRule,
} from '@/lib/earned-bids';
import { parseRuleInput } from '@/lib/earned-rules';

export const dynamic = 'force-dynamic';

const MODULE = 'earned-bids.rules';

async function findRule(id: string) {
  const rules = await loadEarningRules(true);
  return rules.find((rule) => rule.id === id) ?? null;
}

/** Edits a rule — or, under maker-checker, asks for the edit. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requirePermission(MODULE, 'update');
  if (isGuardFailure(guard)) return guard.response;
  const { user } = guard;

  const { id } = await params;
  const existing = await findRule(id);
  if (!existing) return jsonError('Earning rule not found.', 404);

  const body = await readJsonBody(req);
  if (body instanceof NextResponse) return body;

  const current = ruleInputFromRow(existing);
  const parsed = parseRuleInput(body, current);
  if ('error' in parsed) return jsonError(parsed.error, 400);
  if (parsed.rule.source !== existing.source) {
    return jsonError('A rule cannot switch between deposits and referrals — create a new rule instead.', 400);
  }

  const before = serializeRuleInput(current);
  const after = serializeRuleInput(parsed.rule);
  if (diffFields(before, after).length === 0) {
    return NextResponse.json({ ok: true, unchanged: true });
  }

  if (await requiresApproval('earned')) {
    const change = await requestChange({
      entityType: 'EarningRule',
      entityId: id,
      action: 'UPDATE',
      payload: after,
      previousData: before,
      summary: `Change earning rule "${existing.name}"`,
      user,
    });
    return NextResponse.json({
      pending: true,
      changeId: change.id,
      message: 'The change was sent for approval. The rule keeps working as it is until then.',
    });
  }

  try {
    await updateEarningRule(id, parsed.rule, { id: user.id, name: user.fullName });
  } catch (error) {
    if (error instanceof EarningRuleError) return jsonError(error.message, 409);
    throw error;
  }
  return NextResponse.json({ ok: true });
}

/** Removes a rule nobody has earned under — or, under maker-checker, asks to. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requirePermission(MODULE, 'delete');
  if (isGuardFailure(guard)) return guard.response;
  const { user } = guard;

  const { id } = await params;
  const existing = await findRule(id);
  if (!existing) return jsonError('Earning rule not found.', 404);

  // Refused here as well as at apply time, so nobody files an approval request
  // that can only fail.
  const usage = await ruleUsage([id]);
  const grants = await prisma.earnedBidGrant.count({ where: { ruleId: id } });
  if ((usage[id] ?? 0) > 0 || grants > 0) {
    return jsonError(
      'Customers have already earned free bids under this rule, so it stays on record. Switch it off instead.',
      409
    );
  }

  if (await requiresApproval('earned')) {
    const change = await requestChange({
      entityType: 'EarningRule',
      entityId: id,
      action: 'DELETE',
      payload: { deleted: true },
      previousData: serializeRuleInput(ruleInputFromRow(existing)),
      summary: `Remove earning rule "${existing.name}"`,
      user,
    });
    return NextResponse.json({
      pending: true,
      changeId: change.id,
      message: 'Removal was sent for approval.',
    });
  }

  try {
    await deleteEarningRule(id, { id: user.id, name: user.fullName });
  } catch (error) {
    if (error instanceof EarningRuleError) return jsonError(error.message, 409);
    throw error;
  }
  return NextResponse.json({ ok: true });
}
