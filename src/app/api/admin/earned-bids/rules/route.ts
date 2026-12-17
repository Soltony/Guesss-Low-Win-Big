import { NextRequest, NextResponse } from 'next/server';
import { isGuardFailure, jsonError, readJsonBody, requirePermission } from '@/lib/api';
import { requestChange, requiresApproval } from '@/lib/approvals';
import {
  createEarningRule,
  loadEarningRules,
  ruleUsage,
  serializeRuleInput,
} from '@/lib/earned-bids';
import { parseRuleInput } from '@/lib/earned-rules';

export const dynamic = 'force-dynamic';

const MODULE = 'earned-bids.rules';

export async function GET() {
  const guard = await requirePermission(MODULE, 'read');
  if (isGuardFailure(guard)) return guard.response;

  const rules = await loadEarningRules(true);
  const usage = await ruleUsage(rules.map((rule) => rule.id));
  return NextResponse.json({
    rules: rules.map((rule) => ({ ...rule, eventCount: usage[rule.id] ?? 0 })),
  });
}

/** Creates a rule — or, under maker-checker, asks for one to be created. */
export async function POST(req: NextRequest) {
  const guard = await requirePermission(MODULE, 'create');
  if (isGuardFailure(guard)) return guard.response;
  const { user } = guard;

  const body = await readJsonBody(req);
  if (body instanceof NextResponse) return body;

  const parsed = parseRuleInput(body);
  if ('error' in parsed) return jsonError(parsed.error, 400);
  const rule = parsed.rule;

  if (await requiresApproval('earned')) {
    const change = await requestChange({
      entityType: 'EarningRule',
      action: 'CREATE',
      payload: serializeRuleInput(rule),
      summary: `New ${rule.source === 'DEPOSIT' ? 'deposit tier' : 'referral rule'} "${rule.name}" — ${rule.bidsAwarded} free bid(s)`,
      user,
    });
    return NextResponse.json({
      pending: true,
      changeId: change.id,
      message: 'The new rule was sent for approval. It takes effect once a second admin approves it.',
    });
  }

  const created = await createEarningRule(rule, { id: user.id, name: user.fullName });
  return NextResponse.json({ ok: true, id: created.id }, { status: 201 });
}
