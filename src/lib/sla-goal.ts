// The single rule for "how long does this SLA policy give this ticket".
// Every place that turns an sla_definitions row into a duration (SLA cards,
// the Filters breach column, MBR, the dept Summary sidebar, the Due Date
// property, list views) calls this, so they can never disagree.
//
// A policy's `goals` array can hold, in any order:
//   - { isWorkTypeGroup: true, workTypeRows: [{ workType, timeValue, timeUnit }] }
//       Duration by the ticket's work type (issues.type), priority ignored.
//       Used by Pre-Sales-Team. A ticket whose type has no row gets no clock
//       (e.g. an email whose category hasn't been set yet).
//   - { isOriginGroup: true, originDept, priorityRows: [...] }
//       Duration by priority, but only for tickets that ORIGINATED in
//       originDept. Lets Dev run a different clock on Pre-Sales-Team tickets
//       without changing Dev's normal SLA for everyone else.
//   - { isPriorityGroup: true, priorityRows: [{ priority, timeValue, timeUnit }] }
//   - { timeValue, timeUnit }   (flat goal)
// A row whose value is explicitly 0 means "this tier was removed": no clock.

export type SlaGoalContext = {
  priority?: string | null;
  type?: string | null;
  originDept?: string | null;
};

export type SlaGoalRule = 'workType' | 'origin' | 'priority' | 'flat' | 'default';

export type SlaGoalResult = { durationMs: number; rule: SlaGoalRule } | null;

const DEFAULT_MS = 8 * 60 * 60 * 1000;

function toMs(timeValue: any, timeUnit: any): number | null {
  if (timeValue === undefined || timeValue === null || timeValue === '') return null;
  const val = parseFloat(String(timeValue));
  if (!Number.isFinite(val)) return null;
  const unit = String(timeUnit || 'hours').toLowerCase();
  return unit === 'minutes' ? val * 60_000 : unit === 'days' ? val * 86_400_000 : val * 3_600_000;
}

const norm = (s: any) => String(s ?? '').trim().toLowerCase();

export function resolveSlaGoal(policy: any, ctx: SlaGoalContext): SlaGoalResult {
  const goals: any[] = Array.isArray(policy?.goals) ? policy.goals : [];
  const priority = norm(ctx.priority) || 'medium';

  const workTypeGroup = goals.find((g) => g?.isWorkTypeGroup && Array.isArray(g.workTypeRows));
  if (workTypeGroup) {
    const row = workTypeGroup.workTypeRows.find((r: any) => norm(r.workType) === norm(ctx.type));
    const ms = row ? toMs(row.timeValue, row.timeUnit) : null;
    return ms ? { durationMs: ms, rule: 'workType' } : null;
  }

  const origin = norm(ctx.originDept);
  if (origin) {
    const originGroup = goals.find((g) => g?.isOriginGroup && norm(g.originDept) === origin && Array.isArray(g.priorityRows));
    if (originGroup) {
      const row = originGroup.priorityRows.find((r: any) => norm(r.priority) === priority);
      const ms = row ? toMs(row.timeValue, row.timeUnit) : null;
      if (ms === 0) return null;
      if (ms) return { durationMs: ms, rule: 'origin' };
    }
  }

  for (const goal of goals) {
    if (goal?.isWorkTypeGroup || goal?.isOriginGroup) continue;
    if (goal?.isPriorityGroup && Array.isArray(goal.priorityRows)) {
      const row = goal.priorityRows.find((r: any) => norm(r.priority) === priority);
      const ms = row ? toMs(row.timeValue, row.timeUnit) : null;
      if (ms === 0) return null;
      if (ms) return { durationMs: ms, rule: 'priority' };
    } else if (goal?.timeValue) {
      const ms = toMs(goal.timeValue, goal.timeUnit);
      if (ms === 0) return null;
      if (ms) return { durationMs: ms, rule: 'flat' };
    }
  }
  return { durationMs: DEFAULT_MS, rule: 'default' };
}

// Editors only understand priority/flat goals. When they rebuild `goals` on
// save, carry these special groups across untouched so saving a policy in
// the UI never silently erases them.
export function preserveSpecialGoals(originalGoals: any, rebuiltGoals: any[]): any[] {
  const kept = (Array.isArray(originalGoals) ? originalGoals : []).filter(
    (g: any) => g?.isWorkTypeGroup || g?.isOriginGroup,
  );
  return [...rebuiltGoals.filter((g: any) => !g?.isWorkTypeGroup && !g?.isOriginGroup), ...kept];
}
