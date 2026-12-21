// Sets up the Pre-Sales-Team SLA rules on the TESTIN board (CloudFuze Board):
//
// 1. A "Time to Resolution" policy for the Pre-Sales-Team queue whose hours
//    come from the ticket's work type, the same for every priority:
//      Demo / Technical Discussions / POC ............ 2h
//      Internal Presales Requests ..................... 4h
//      Security Assessment (SMB) / RFP / RFQ /
//        Feasibility Check ............................ 24h
//      Security Assessment (Enterprise) ............... 48h
//    A ticket with any other type (e.g. not categorised yet) gets no clock.
//
// 2. On Dev's active "Time to resolution" policy, an extra rule that applies
//    ONLY to tickets that originated in Pre-Sales-Team: High 4h, Medium 6h,
//    Low 8h. Dev's normal hours for everyone else are left exactly as they are.
//
// 3. Adds two statuses to the Pre-Sales-Team queue: "Future Event" (pauses
//    the clock; only offered for Demo / Technical Discussions / POC) and
//    "Duplicate Event" (closes the ticket).
//
// Safe to re-run: updates in place instead of creating duplicates.
// Dry run by default; pass --apply to write.
// Usage: node setup-presales-sla.mjs [--apply]
import pg from 'pg';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const APPLY = process.argv.includes('--apply');

const SPACE_KEY = 'TESTIN';
const PRESALES = 'Pre-Sales-Team';

const workTypeRows = [
  ['demo', 2],
  ['technical_discussion', 2],
  ['poc', 2],
  ['security_assessment_enterprise', 48],
  ['security_assessment_smb', 24],
  ['rfp_rfq', 24],
  ['feasibility_check', 24],
  ['internal_presales_request', 4],
].map(([workType, h]) => ({ workType, timeValue: String(h), timeUnit: 'hours' }));

const presalesGoals = [{ id: 'wt_presales_team', isWorkTypeGroup: true, workTypeRows }];

const devOriginGroup = {
  id: 'og_presales_team',
  isOriginGroup: true,
  originDept: PRESALES,
  priorityRows: [
    { priority: 'highest', timeValue: '4', timeUnit: 'hours' },
    { priority: 'high', timeValue: '4', timeUnit: 'hours' },
    { priority: 'medium', timeValue: '6', timeUnit: 'hours' },
    { priority: 'low', timeValue: '8', timeUnit: 'hours' },
    { priority: 'lowest', timeValue: '8', timeUnit: 'hours' },
  ],
};

const rid = () => 'pg_' + Math.random().toString(36).slice(2, 12);

async function main() {
  const { rows: [space] } = await pool.query(`SELECT id, key FROM spaces WHERE key = $1`, [SPACE_KEY]);
  if (!space) { console.log(`Space ${SPACE_KEY} not found.`); return; }

  // 1. Pre-Sales-Team policy
  const { rows: existing } = await pool.query(
    `SELECT id, name, status, goals FROM sla_definitions WHERE "spaceId" = $1 AND LOWER(dept_name) = LOWER($2)`,
    [space.id, PRESALES],
  );
  if (existing.length) {
    for (const p of existing) {
      console.log(`Pre-Sales-Team policy exists: "${p.name}" (${p.id}, ${p.status}) -- will set work-type hours and activate.`);
      if (APPLY) {
        await pool.query(
          `UPDATE sla_definitions SET goals = $1::jsonb, status = 'active', "updatedAt" = NOW() WHERE id = $2`,
          [JSON.stringify(presalesGoals), p.id],
        );
      }
    }
  } else {
    console.log(`No Pre-Sales-Team policy yet -- will create "Time to Resolution" with work-type hours.`);
    if (APPLY) {
      await pool.query(
        `INSERT INTO sla_definitions (id, "spaceId", name, status, "startCondition", "pauseStatuses", "stopCondition", goals, dept_name, "createdAt", "updatedAt")
         VALUES ($1, $2, 'Time to Resolution', 'active', NULL, '[]'::jsonb, NULL, $3::jsonb, $4, NOW(), NOW())`,
        [rid(), space.id, JSON.stringify(presalesGoals), PRESALES],
      );
    }
  }
  for (const r of workTypeRows) console.log(`   ${r.workType}: ${r.timeValue}h`);

  // 2. Dev's active policy: add/refresh the Pre-Sales-origin rule
  const { rows: devPolicies } = await pool.query(
    `SELECT id, name, goals FROM sla_definitions WHERE "spaceId" = $1 AND LOWER(dept_name) = 'dev' AND status = 'active'`,
    [space.id],
  );
  if (!devPolicies.length) console.log(`\nNo active Dev policy found -- Dev Pre-Sales rule NOT added.`);
  for (const p of devPolicies) {
    const goals = (Array.isArray(p.goals) ? p.goals : []).filter((g) => !(g?.isOriginGroup && String(g.originDept).toLowerCase() === PRESALES.toLowerCase()));
    goals.push(devOriginGroup);
    console.log(`\nDev policy "${p.name}" (${p.id}): will add Pre-Sales-origin hours High 4h / Medium 6h / Low 8h. Its normal hours stay unchanged.`);
    if (APPLY) {
      await pool.query(`UPDATE sla_definitions SET goals = $1::jsonb, "updatedAt" = NOW() WHERE id = $2`, [JSON.stringify(goals), p.id]);
    }
  }

  // 3. Pre-Sales-Team queue statuses: Future Event (pauses the clock; only
  //    offered for Demo / Technical Discussions / POC) and Duplicate Event
  //    (closes the ticket). Added once; existing statuses are untouched.
  const { rows: [qRow] } = await pool.query(`SELECT queues FROM custom_queues WHERE space_key = $1`, [SPACE_KEY]);
  const queues = qRow?.queues || [];
  const psQueue = queues.find((q) => String(q.name || '').toLowerCase() === PRESALES.toLowerCase());
  if (!psQueue) {
    console.log(`\nPre-Sales-Team queue not found on ${SPACE_KEY} -- statuses NOT added.`);
  } else {
    const list = Array.isArray(psQueue.queueStatuses) ? psQueue.queueStatuses : [];
    const hasName = (n) => list.some((s) => String(s.name || '').trim().toLowerCase() === n);
    const nextOrder = () => list.reduce((m, s) => Math.max(m, Number(s.order) || 0), 0) + 1;
    const toAdd = [];
    if (!hasName('future event')) toAdd.push({ id: 'qst_presalesteam_futureevent', name: 'Future Event', color: '#8B5CF6', category: 'in_progress' });
    if (!hasName('duplicate event')) toAdd.push({ id: 'qst_presalesteam_duplicateevent', name: 'Duplicate Event', color: '#6B7280', category: 'done' });
    // Statuses that already existed (e.g. added by hand) must still have the
    // right category: Future Event 'in_progress' (the clock pauses, ticket
    // stays open), Duplicate Event 'done' (closes the ticket, stops clocks).
    const WANT = { 'future event': 'in_progress', 'duplicate event': 'done' };
    let fixed = 0;
    for (const s of list) {
      const want = WANT[String(s.name || '').trim().toLowerCase()];
      if (!want) continue;
      if (s.category === want) {
        console.log(`\nPre-Sales-Team queue: "${s.name}" exists, category ${s.category} -- OK.`);
      } else {
        console.log(`\nPre-Sales-Team queue: "${s.name}" has category ${s.category || '(none)'} -- will change to ${want}.`);
        s.category = want;
        fixed++;
      }
    }
    for (const s of toAdd) { list.push({ ...s, order: nextOrder() }); console.log(`\nPre-Sales-Team queue: will add status "${s.name}" (${s.category}).`); }
    if (APPLY && (toAdd.length || fixed)) {
      psQueue.queueStatuses = list;
      await pool.query(`UPDATE custom_queues SET queues = $1::jsonb, updated_at = NOW() WHERE space_key = $2`, [JSON.stringify(queues), SPACE_KEY]);
    }
  }

  console.log(APPLY ? '\nApplied.' : '\nDry run only. Re-run with --apply to write.');
}

main().then(() => pool.end()).catch(async (err) => { console.error(err); await pool.end(); process.exit(1); });
