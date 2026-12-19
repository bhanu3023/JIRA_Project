/**
 * Next.js instrumentation hook — runs once when the server starts.
 * Starts IMAP pollers from DB config and retries every 5 minutes for
 * any account that failed (e.g. OAuth tokens expired or not yet in DB).
 * (SLA breach/due-date warnings are handled separately by runMonitorAgentScan
 * in jira-pg-api.ts, an in-process setInterval that avoids the self-fetch
 * auth issues this file's own jobs have to work around below.)
 *
 * IMPORTANT: register() itself must return (resolve) quickly and must never
 * await anything that depends on this same server being ready to serve
 * requests. Next.js gates ALL request handling on register() finishing — so
 * if register() awaits a fetch() back into this same server, that's a
 * deadlock: the request can't be served until register() finishes, and
 * register() can't finish until that same request is served. This
 * previously took the whole site down, not just these two jobs, since every
 * unrelated request queued up behind the same block until the self-fetch's
 * own timeout eventually fired and unstuck it. Scheduling the actual work
 * via setTimeout/setInterval WITHOUT awaiting it here means register()
 * returns immediately, the server is marked ready right away, and the
 * scheduled jobs run afterward against an already-serving app — safe to
 * fetch() into it or await slow queries either way.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  // Safety switch for running this app against a COPY of production data
  // (e.g. a local dev DB restored from a prod dump) -- without this, a
  // local server boot would restart real IMAP pollers and auto-reply to
  // real customer email using the copied OAuth tokens/passwords, and the
  // 5-minute Jira sync / consistency-check jobs would hit real external
  // systems too. Production itself never sets this, so none of this
  // changes prod's own behavior.
  if (process.env.DISABLE_BACKGROUND_JOBS === 'true') {
    console.log('[Startup] DISABLE_BACKGROUND_JOBS=true -- skipping all startup jobs (pollers, Jira sync, consistency checks, AI suggestions).');
    return;
  }

  const internalPort = process.env.INTERNAL_PORT || process.env.PORT || '3000';
  const internalUrl  = `http://localhost:${internalPort}`;

  // Jira has no push/webhook wired up for these boards, and previously the
  // ONLY way a new L2B/L3B ticket ever reached this app was someone opening
  // its exact URL by hand (which also silently 404'd -- see the PREFIX_TO_META
  // fix in jira-pg-api.ts). Real gap found: local was ~900 L2B and ~100 L3B
  // tickets behind Jira, going back about a month.
  //
  // This calls the API over HTTP rather than importing runJiraIssueSync
  // directly -- importing anything from jira-pg-api.ts here drags in
  // email-service.ts's imapflow/mailsplit dependency chain (needs Node's
  // 'stream' module), which broke the build for every route the moment it
  // was tried. The endpoint has no user session to check since this is a
  // background job, so it authenticates with a per-process secret instead
  // (see internal-job-secret.ts) rather than an empty/missing Authorization
  // header -- an unauthenticated self-fetch like that just 401s at the
  // blanket "no session -> Unauthorized" gate and never does anything
  // (exactly what happened to this file's old SLA-breach-check job, which
  // called its endpoint with no auth header at all and so never once
  // notified anyone -- removed in favor of runMonitorAgentScan, which runs
  // in-process in jira-pg-api.ts and never hits this auth gate to begin
  // with).
  async function syncJiraIssues(label: string): Promise<void> {
    try {
      const { INTERNAL_JOB_SECRET } = await import('@/lib/internal-job-secret');
      // 500 is the endpoint's own hard cap (see jira-issue-sync's `limit`
      // clamp) -- asking for it explicitly just means a freshly-deployed
      // server clears a ~1000-issue backlog in 2 ticks instead of 20.
      const res = await fetch(`${internalUrl}/api/jira-issue-sync?limit=500`, {
        method: 'POST',
        headers: { 'x-internal-job-secret': INTERNAL_JOB_SECRET },
      });
      const data = await res.json().catch(() => ({}));
      const imported: string[] = data.imported ?? [];
      const errors: string[] = data.errors ?? [];
      const refreshed: string[] = data.refreshed ?? [];
      if (imported.length > 0) console.log(`[Jira Sync] ${label} — imported ${imported.length} issue(s):`, imported);
      // refreshed: tickets that already existed locally but had changed in
      // Jira since their last known state (assignee, status, etc.) --
      // see runJiraIssueSync's "catch up tickets that CHANGED" pass.
      if (refreshed.length > 0) console.log(`[Jira Sync] ${label} — refreshed ${refreshed.length} issue(s):`, refreshed);
      if (errors.length > 0) console.error(`[Jira Sync] ${label} — ${errors.length} error(s):`, errors.slice(0, 10));
      // Belt-and-suspenders: this endpoint is meant to always return
      // { imported, errors } (even on failure -- see the try/catch wrapped
      // around it in jira-pg-api.ts), but a non-2xx from something upstream
      // of that (an auth mismatch, a proxy, a crash before the route even
      // runs) would return some other shape entirely -- {error: '...'},
      // an HTML error page, or an empty body -- and neither check above
      // would ever catch it, silently losing the sync run exactly like the
      // errors/error naming mismatch this was written to guard against.
      if (!res.ok || (imported.length === 0 && errors.length === 0 && typeof data.error === 'string')) {
        console.error(`[Jira Sync] ${label} — unexpected response (HTTP ${res.status}):`, data.error || JSON.stringify(data).slice(0, 300));
      }
    } catch (err) {
      console.error(`[Jira Sync] ${label} — failed:`, err);
    }
  }

  async function tryRestartPollers(label: string): Promise<number> {
    try {
      const { INTERNAL_JOB_SECRET } = await import('@/lib/internal-job-secret');
      const res = await fetch(`${internalUrl}/api/email/restart-pollers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-job-secret': INTERNAL_JOB_SECRET },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      const started = data.started ?? 0;
      console.log(`[Startup] ${label} — pollers started: ${started}`, data.results ?? []);
      return started;
    } catch (err) {
      console.error(`[Startup] ${label} — restart-pollers failed:`, err);
      return -1;
    }
  }

  // One-time catch-up: fills Client Name (from the reporter's email domain)
  // on every EXISTING ticket that predates auto-fill at creation time. The
  // endpoint itself is idempotent (checks app_settings before touching
  // anything and only ever runs the bulk update once), so calling it on
  // every boot is safe -- it's a real no-op after the first successful run.
  async function backfillClientNames(label: string): Promise<void> {
    try {
      const { INTERNAL_JOB_SECRET } = await import('@/lib/internal-job-secret');
      const res = await fetch(`${internalUrl}/api/admin/backfill-client-names`, {
        method: 'POST',
        headers: { 'x-internal-job-secret': INTERNAL_JOB_SECRET },
      });
      const data = await res.json().catch(() => ({}));
      if (data.updated > 0) console.log(`[Client Name backfill] ${label} — filled ${data.updated} ticket(s).`);
    } catch (err) {
      console.error(`[Client Name backfill] ${label} — failed:`, err);
    }
  }

  // One-time correction for every L2B/L3B/CFITS ticket whose updatedAt was
  // silently corrupted by the custom-field auto-refresh bug (a plain
  // db.issue.update() call bumped updatedAt to NOW() via Prisma's
  // `@updatedAt`, even though that job only backfills previously-null
  // metadata fields, not anything a user would consider a real ticket
  // change -- see the fix and full explanation next to the endpoint itself).
  // Same idempotent, safe-to-call-every-boot pattern as backfillClientNames
  // above; batches through Jira 100 keys at a time, so a full run over the
  // whole ticket set can take a few minutes the first time.
  async function backfillUpdatedAt(label: string): Promise<void> {
    try {
      const { INTERNAL_JOB_SECRET } = await import('@/lib/internal-job-secret');
      const res = await fetch(`${internalUrl}/api/admin/backfill-updated-at`, {
        method: 'POST',
        headers: { 'x-internal-job-secret': INTERNAL_JOB_SECRET },
      });
      const data = await res.json().catch(() => ({}));
      if (data.fixed > 0) console.log(`[updatedAt backfill] ${label} — restored ${data.fixed} of ${data.checked} checked ticket(s).`);
    } catch (err) {
      console.error(`[updatedAt backfill] ${label} — failed:`, err);
    }
  }

  // One-time correction: jira_sla_breached (+_due_at/_start_at) was only ever
  // populated by a one-time static snapshot (jira-sla-breach-backfill-ids.json)
  // taken against Jira at some point in the past -- it can never cover a
  // ticket synced after that snapshot, and the ongoing sync never fetched
  // these Jira fields at all until now (see extractJiraSlaBreach). Reconciles
  // every L2B/L3B/PSM/SOPS/QA/CFITS ticket directly against live Jira instead.
  // Idempotent (app_settings flag), same shape as backfillClientNames/
  // backfillUpdatedAt above.
  async function backfillSlaBreach(label: string): Promise<void> {
    try {
      const { INTERNAL_JOB_SECRET } = await import('@/lib/internal-job-secret');
      const res = await fetch(`${internalUrl}/api/admin/backfill-sla-breach`, {
        method: 'POST',
        headers: { 'x-internal-job-secret': INTERNAL_JOB_SECRET },
      });
      const data = await res.json().catch(() => ({}));
      if (data.fixed > 0) console.log(`[SLA breach backfill] ${label} — checked ${data.checked}, corrected ${data.fixed} ticket(s), ${data.breachedFound} confirmed breached.`);
    } catch (err) {
      console.error(`[SLA breach backfill] ${label} — failed:`, err);
    }
  }

  // One-time correction: Root Cause / Fix Description are rich-text ADF
  // fields in Jira, and extractJiraValue only knew how to read plain
  // values/selects until now -- every sync of these two fields silently
  // wrote nothing for L2B/L3B (see adfNodeToPlainText and its call site in
  // jira-pg-api.ts). Reconciles every already-imported L2B/L3B ticket
  // directly against live Jira. Idempotent (app_settings flag), same shape
  // as backfillSlaBreach above.
  async function backfillRootCauseFixDescription(label: string): Promise<void> {
    try {
      const { INTERNAL_JOB_SECRET } = await import('@/lib/internal-job-secret');
      const res = await fetch(`${internalUrl}/api/admin/backfill-root-cause-fix-description`, {
        method: 'POST',
        headers: { 'x-internal-job-secret': INTERNAL_JOB_SECRET },
      });
      const data = await res.json().catch(() => ({}));
      if (data.fixed > 0) console.log(`[Root Cause/Fix Description backfill] ${label} — checked ${data.checked}, restored ${data.fixed} ticket(s).`);
    } catch (err) {
      console.error(`[Root Cause/Fix Description backfill] ${label} — failed:`, err);
    }
  }

  // Guards against the two biggest classes of bug a single long debugging
  // session kept finding: MBR-vs-Filters count mismatches, and whole-
  // database SLA consistency (impossible dates, a department shown
  // resolved while its own clock still runs, stale resolvedAt, breach-flag
  // disagreement). By explicit request: this needs to keep working every
  // day as new tickets come in, not just on the historical data it was
  // originally verified against -- see runDailyConsistencyCheck's own
  // comment in jira-pg-api.ts for exactly what it checks. Only emails
  // admins when something is actually wrong; a clean day is silent.
  async function runDailyConsistencyCheck(label: string): Promise<void> {
    try {
      const { INTERNAL_JOB_SECRET } = await import('@/lib/internal-job-secret');
      const res = await fetch(`${internalUrl}/api/admin/daily-consistency-check`, {
        method: 'POST',
        headers: { 'x-internal-job-secret': INTERNAL_JOB_SECRET },
      });
      const data = await res.json().catch(() => ({}));
      const issueCount = (data.mbrFiltersIssues?.length || 0) + (data.slaHealthIssues?.length || 0);
      if (issueCount > 0) {
        console.error(`[DailyConsistencyCheck] ${label} — ${issueCount} issue(s) found (admins emailed):`, data.mbrFiltersIssues, data.slaHealthIssues);
      } else {
        console.log(`[DailyConsistencyCheck] ${label} — clean, no issues found.`);
      }
    } catch (err) {
      console.error(`[DailyConsistencyCheck] ${label} — failed to run:`, err);
    }
  }

  // Automatic agent: drafts Root Cause / Fix Description for recently-
  // resolved tickets missing both, from their own comments/description,
  // via an LLM (see runAiSuggestionScan in jira-pg-api.ts and
  // llm-service.ts). A no-op (logs and returns) wherever ANTHROPIC_API_KEY
  // isn't configured -- the feature just stays off until someone adds one,
  // no code change needed either way.
  async function runAiSuggestionScan(label: string): Promise<void> {
    try {
      const { INTERNAL_JOB_SECRET } = await import('@/lib/internal-job-secret');
      const res = await fetch(`${internalUrl}/api/admin/ai-suggestion-scan`, {
        method: 'POST',
        headers: { 'x-internal-job-secret': INTERNAL_JOB_SECRET },
      });
      const data = await res.json().catch(() => ({}));
      if (data.drafted > 0) console.log(`[AiSuggestionScan] ${label} — attempted ${data.attempted}, drafted ${data.drafted} suggestion(s).`);
    } catch (err) {
      console.error(`[AiSuggestionScan] ${label} — failed:`, err);
    }
  }

  // Daily worklog summary email. Called every 15 minutes; the endpoint
  // itself decides whether it's time (after 09:00 IST) and whether today's
  // mail already went out, so restarts never skip or repeat a day. See
  // runWorklogDigest in jira-pg-api.ts.
  async function runWorklogDigest(label: string): Promise<void> {
    try {
      const { INTERNAL_JOB_SECRET } = await import('@/lib/internal-job-secret');
      const res = await fetch(`${internalUrl}/api/admin/worklog-digest?scheduled=true`, {
        method: 'POST',
        headers: { 'x-internal-job-secret': INTERNAL_JOB_SECRET },
      });
      const data = await res.json().catch(() => ({}));
      if (data.sent) console.log(`[WorklogDigest] ${label} — sent for ${data.date} (${data.entries} entries) to ${(data.recipients || []).length} recipient(s).`);
      else if (!res.ok) console.error(`[WorklogDigest] ${label} — HTTP ${res.status}:`, data.error || data.details);
    } catch (err) {
      console.error(`[WorklogDigest] ${label} — failed:`, err);
    }
  }

  // Fire-and-forget: schedule the boot-time run and both 5-minute intervals,
  // but do NOT await any of it here — see the note above for why.
  setTimeout(() => {
    tryRestartPollers('Boot');
    syncJiraIssues('Boot');
    backfillClientNames('Boot');
    backfillUpdatedAt('Boot');
    backfillSlaBreach('Boot');
    backfillRootCauseFixDescription('Boot');
    // Not run at Boot -- a freshly-deployed server's tables may still be
    // mid-migration/backfill for a few seconds, and this isn't time-
    // sensitive enough to risk a false alarm on day one. The periodic
    // interval below covers it within 24 hours regardless.

    // Retry loop: every 5 minutes, restart any pollers that are down.
    // This handles OAuth token expiry, network blips, and tokens that
    // weren't in DB yet when the server first booted.
    setInterval(() => { tryRestartPollers('Periodic'); }, 5 * 60 * 1000);

    // Catch up on new Jira tickets every 5 minutes. The very first run after
    // this ships processes the whole existing backlog (uncapped -- see
    // runJiraIssueSync's default maxPerRun), which takes a while the first
    // time; every run after that is just whatever's new since the last tick.
    setInterval(() => { syncJiraIssues('Periodic'); }, 5 * 60 * 1000);

    // Once a day -- see runDailyConsistencyCheck's own comment for why this
    // doesn't need the 5-minute cadence the SLA breach monitor uses.
    setInterval(() => { runDailyConsistencyCheck('Periodic'); }, 24 * 60 * 60 * 1000);

    // Every 30 minutes -- frequent enough that a freshly-resolved ticket
    // gets a draft suggestion within half an hour, slow enough not to
    // hammer the LLM API on a tight loop. Each run is already capped
    // (maxPerRun=15, see runAiSuggestionScan) and paced between calls.
    setInterval(() => { runAiSuggestionScan('Periodic'); }, 30 * 60 * 1000);

    // Daily worklog email -- checked every 15 minutes, sent once a day.
    runWorklogDigest('Boot');
    setInterval(() => { runWorklogDigest('Periodic'); }, 15 * 60 * 1000);
  }, 8000);
}
