import type { KbProduct } from '@/lib/kb-products';
/** Same-origin `/api` uses the embedded dev mock unless you point at a real server (e.g. NEXT_PUBLIC_API_URL=http://localhost:4000/api). */
const API_URL = (process.env.NEXT_PUBLIC_API_URL || '/api').replace(/\/$/, '');

class ApiClient {
  private getToken(): string | null {
    if (typeof window === 'undefined') return null;
    return localStorage.getItem('jira_token');
  }

  // Coalesce identical concurrent GET requests into one network call. The sidebar
  // and the page it's rendered alongside each independently fetch the same
  // custom-queues/rr-config data for the same space on every load — this cuts
  // that duplication (and any other accidental double-fetch) without needing to
  // restructure which component owns the data.
  private inFlightGets = new Map<string, Promise<any>>();

  // The in-flight map above only catches callers that overlap WHILE the first
  // request is still pending. Every actual duplicate-fetch bug found in this
  // app (sidebar + page each independently fetching custom-fields, custom-
  // queues/:key, rr-config, or the plain spaces list on the same page load)
  // was two callers just far enough apart in time to miss that window — not
  // simultaneous, just both firing on mount a few effects apart. Rather than
  // hunting down and merging each new instance of that pattern as it's found,
  // keep the resolved value around briefly for exactly this class of endpoint:
  // static/config data that doesn't need to reflect a mutation a moment ago.
  // Deliberately NOT applied to issues/notifications/anything else that does.
  private static STATIC_GET_PATTERNS = [/^custom-fields$/, /^custom-queues\//, /\/rr-config$/, /^spaces$/];
  private static STATIC_CACHE_MS = 5000;

  async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const method = (options.method || 'GET').toUpperCase();
    if (method === 'GET') {
      // Normalize so callers using "spaces/x" vs "/spaces/x" still coalesce —
      // they resolve to the same URL below but would otherwise miss each other.
      const dedupKey = endpoint.startsWith('/') ? endpoint.slice(1) : endpoint;
      const existing = this.inFlightGets.get(dedupKey);
      if (existing) return existing as Promise<T>;
      const isStatic = ApiClient.STATIC_GET_PATTERNS.some((re) => re.test(dedupKey));
      const promise = this.requestUncoalesced<T>(endpoint, options);
      promise.then(
        () => {
          if (isStatic) setTimeout(() => this.inFlightGets.delete(dedupKey), ApiClient.STATIC_CACHE_MS);
          else this.inFlightGets.delete(dedupKey);
        },
        () => { this.inFlightGets.delete(dedupKey); }, // always drop on failure so a retry can go straight to the network
      );
      this.inFlightGets.set(dedupKey, promise);
      return promise;
    }
    return this.requestUncoalesced<T>(endpoint, options);
  }

  private async requestUncoalesced<T>(endpoint: string, options: RequestInit = {}, attempt = 0): Promise<T> {
    const method = (options.method || 'GET').toUpperCase();
    const skipAuthHeader =
      method === 'POST' && (endpoint === '/auth/login' || endpoint === '/auth/register');
    const tokenUsed = skipAuthHeader ? null : this.getToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((options.headers as Record<string, string>) || {}),
    };
    if (tokenUsed) headers['Authorization'] = `Bearer ${tokenUsed}`;

    // Remove content-type for FormData
    if (options.body instanceof FormData) {
      delete headers['Content-Type'];
    }

    let res: Response;
    try {
      const url = endpoint.startsWith('/') ? `${API_URL}${endpoint}` : `${API_URL}/${endpoint}`;
      res = await fetch(url, {
        ...options,
        headers,
        // Explicit, matching the browser's own same-origin default -- the
        // httpOnly session cookie (see setSessionCookie in jira-pg-api.ts)
        // only authenticates the request if it's actually sent, and being
        // explicit here means that keeps working even if API_URL is ever
        // pointed at a different origin in some config.
        credentials: 'same-origin',
        // No timeout here at all previously meant a stalled request (a slow
        // query under real load, a dropped connection that never errors)
        // left the caller's promise pending forever -- e.g. the issue detail
        // page's "Loading issue..." spinner had nothing to ever clear it.
        // Respect a caller-supplied signal if one is already passed in.
        signal: options.signal ?? AbortSignal.timeout(20000),
      });
    } catch (e: any) {
      const target = endpoint.startsWith('/') ? `${API_URL}${endpoint}` : `${API_URL}/${endpoint}`;
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
        // This server shares its host with dozens of other unrelated
        // services -- a GET that times out is far more often a momentary
        // load/contention spike than a request that will never complete, and
        // retrying a moment later succeeds most of the time. Same reasoning
        // as the bodyParseFailed retry below; don't retry a caller-supplied
        // signal (they're managing their own cancellation, e.g. a user
        // navigating away) or a non-GET (not safe to blindly re-run a write).
        if (method === 'GET' && !options.signal && attempt < 1) {
          return this.requestUncoalesced<T>(endpoint, options, attempt + 1);
        }
        throw new Error(`Request timed out (${target}). The server took too long to respond -- please try again.`);
      }
      const hint =
        API_URL.includes('localhost:4000') || API_URL.includes('127.0.0.1:4000')
          ? ' Start the Jira API on port 4000, or unset NEXT_PUBLIC_API_URL to use the embedded /api mock from this Next app.'
          : '';
      throw new Error(`Cannot reach API (${target}).${hint}`);
    }

    let data: Record<string, unknown> = {};
    // A 200 with a body that fails to parse (truncated by a flaky connection
    // or proxy, a mid-response server crash, etc.) used to be silently treated
    // as "success, here's an empty object" -- the caller got back {} instead
    // of an error, and a page like the issue detail view (which only gates on
    // "is this null", not "is this actually populated") rendered every field
    // as its empty default instead of showing an error or retrying. Track
    // whether parsing genuinely failed so a 200 with a broken body still
    // throws instead of masquerading as a valid empty response.
    let bodyParseFailed = false;
    try {
      data = (await res.json()) as Record<string, unknown>;
    } catch {
      bodyParseFailed = true;
    }

    if (res.status === 401) {
      const isLoginOrRegister =
        method === 'POST' && (endpoint === '/auth/login' || endpoint === '/auth/register');
      const errMsg = typeof data.error === 'string' ? data.error : 'Unauthorized';
      // Already on an /auth/* page (login/register/oauth-callback) -- never
      // force-navigate there again. This guard didn't exist before, and
      // relied entirely on `current === null || current === tokenUsed` to
      // avoid redirect loops -- but a cookie-based session never has
      // anything in localStorage at all, so `current` (this.getToken()) is
      // now ALWAYS null, making that check pass unconditionally on every
      // single 401. Confirmed for real: after force-invalidating every
      // session, loadUser()'s GET /auth/me on the login page itself 401'd,
      // triggered this same window.location.href navigation to the page
      // already showing, which remounted the app and fired loadUser()
      // again -- an infinite reload loop that locked every user out of
      // logging in at all.
      const alreadyOnAuthPage = typeof window !== 'undefined' && window.location.pathname.startsWith('/auth');
      if (!isLoginOrRegister && !alreadyOnAuthPage && typeof window !== 'undefined') {
        const current = this.getToken();
        if (current === null || current === tokenUsed) {
          localStorage.removeItem('jira_token');
          window.location.href = '/auth/login';
        }
      }
      throw new Error(errMsg);
    }

    if (res.status === 413) {
      throw new Error('That request is too large — the description or an attached image/file is too big. Try a smaller image or remove an attachment and try again.');
    }

    // data.detail is an opt-in extra some admin-only endpoints (e.g. queue
    // rename) attach when server logs have proven unreliable to retrieve --
    // appended here only when actually present, so every other error path
    // is completely unaffected.
    if (!res.ok) {
      const base = typeof data.error === 'string' ? data.error : 'Request failed';
      throw new Error(typeof data.detail === 'string' && data.detail ? `${base} (${data.detail})` : base);
    }
    // DELETE and similar endpoints can legitimately return a 200/204 with no
    // body at all -- only GETs (which callers always expect real data back
    // from) need to fail loudly on an unparseable body; a DELETE returning
    // {} is normal, not evidence of a broken response.
    if (bodyParseFailed && method === 'GET') {
      // Most cases of this are a one-off truncated response (a slow connection
      // or an intermediate proxy cutting off a large payload mid-stream), not
      // a permanent condition -- retrying the exact same request a moment
      // later succeeds the vast majority of the time. Previously this always
      // threw immediately and made the user click "Retry" themselves for
      // something that would have quietly succeeded on its own; only surface
      // the hard error once a retry has also failed.
      if (attempt < 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        return this.requestUncoalesced<T>(endpoint, options, attempt + 1);
      }
      throw new Error(`Received an incomplete response from the server for ${endpoint} — please try again.`);
    }
    return data as T;
  }

  // Auth
  login(email: string, password: string) {
    return this.request<{ token: string; user: any }>('/auth/login', {
      method: 'POST', body: JSON.stringify({ email, password }),
    });
  }

  register(data: { email: string; password: string; firstName: string; lastName: string; organizationName: string }) {
    return this.request<{ token: string; user: any }>('/auth/register', {
      method: 'POST', body: JSON.stringify(data),
    });
  }

  getMe() {
    return this.request<any>('/auth/me');
  }

  getMyDashboard(params?: { from?: string; to?: string; userId?: string; viewedQueue?: string }) {
    const qs = params ? new URLSearchParams(params as Record<string, string>).toString() : '';
    return this.request<any>(`/my-dashboard${qs ? `?${qs}` : ''}`);
  }

  // Live "does a ticket like this already exist?" check for the Create
  // Issue modal, shown below the Summary field per explicit request.
  getSimilarIssues(spaceKey: string, summary: string, description?: string) {
    const params = new URLSearchParams({ spaceKey, summary });
    if (description) params.set('description', description);
    return this.request<{ matches: Array<{ key: string; displayKey: string; summary: string; status: string; statusCategory: string; matchPercent: number; isExactMatch: boolean }> }>(`/issues/similar?${params.toString()}`);
  }

  // Published KB articles the user can read that relate to the ticket being
  // written -- shown alongside the similar-ticket check in Create Issue.
  getSimilarKbArticles(summary: string, description?: string) {
    const params = new URLSearchParams({ summary });
    if (description) params.set('description', description);
    return this.request<{ matches: Array<{ id: string; title: string; excerpt: string; authorName: string | null; matchPercent: number }> }>(`/kb/similar?${params.toString()}`);
  }

  // Users
  getUsers() { return this.request<any[]>('/users'); }
  createUser(data: any) { return this.request<any>('/users', { method: 'POST', body: JSON.stringify(data) }); }
  updateUser(id: string, data: any) { return this.request<any>(`/users/${id}`, { method: 'PATCH', body: JSON.stringify(data) }); }
  deleteUser(id: string) { return this.request<any>(`/users/${id}`, { method: 'DELETE' }); }

  // Access requests -- self-service unlock for the three locked sections
  // (reports / test_repo / mbr). GET returns the caller's own requests for a
  // non-admin, or every pending request (for the Access Requests tab) for
  // an admin.
  getAccessRequests() { return this.request<any[]>('/access-requests'); }
  requestAccess(section: 'reports' | 'test_repo' | 'mbr') {
    return this.request<{ id: string; status: string; alreadyPending?: boolean }>('/access-requests', { method: 'POST', body: JSON.stringify({ section }) });
  }
  resolveAccessRequest(id: string, action: 'approve' | 'deny') {
    return this.request<{ ok: true }>(`/access-requests/${id}/${action}`, { method: 'POST' });
  }
  // The "Project Manager" custom field's option list used to be a
  // hand-maintained hardcoded name array (Harika, Abhishek, ...), which
  // drifted from reality -- Kiran U held the migration_manager role but was
  // missing from it, while Sri Ram/Chandra Mouli/Sravan were listed despite
  // no longer holding that role. Per explicit request, derives the list
  // live from whoever currently has the migration_manager role in User
  // Management instead, so it can never go stale again. Shared by Filters,
  // the ticket detail page's custom-field editor, and Create Issue -- one
  // fetch+filter instead of three independent copies.
  async getProjectManagerOptions(): Promise<string[]> {
    try {
      const users = await this.getUsers();
      const names = Array.from(new Set(
        users
          .filter((u: any) => u.role === 'migration_manager' && u.isActive)
          .map((u: any) => String(u.firstName || '').trim())
          .filter(Boolean)
      )).sort((a, b) => a.localeCompare(b));
      return [...names, 'Others'];
    } catch {
      return ['Others'];
    }
  }

  // Every distinct non-null value a text field (Customer Name, Client Name,
  // Combination, etc.) actually has across every space -- backs the
  // GET /field-values endpoint that already existed server-side but wasn't
  // wired into any picker on the Filters page for Customer Name/Client
  // Name, which instead used a plain free-text box. That box's typed value
  // was then matched with an EXACT string comparison server-side (same as
  // every other field in this family), so typing anything that didn't
  // exactly match a ticket's full, correctly-cased stored value returned
  // zero results with no indication why -- confirmed for real via a user
  // report ("options not showing" + "selecting it doesn't show tickets").
  async getFieldValues(field: string): Promise<string[]> {
    try {
      return await this.request<string[]>(`/field-values?field=${encodeURIComponent(field)}`);
    } catch {
      return [];
    }
  }

  // Spaces
  getSpaces() { return this.request<any[]>('/spaces'); }
  getSpace(key: string) { return this.request<any>(`/spaces/${key}`); }
  createSpace(data: any) { return this.request<any>('/spaces', { method: 'POST', body: JSON.stringify(data) }); }
  updateSpace(key: string, data: any) { return this.request<any>(`/spaces/${key}`, { method: 'PATCH', body: JSON.stringify(data) }); }
  deleteSpace(key: string) { return this.request<any>(`/spaces/${key}`, { method: 'DELETE' }); }
  addSpaceMember(key: string, data: any) { return this.request<any>(`/spaces/${key}/members`, { method: 'POST', body: JSON.stringify(data) }); }

  // Priority (global, app-wide -- see disabled-priorities in jira-pg-api.ts)
  getDisabledPriorities() { return this.request<{ disabled: string[] }>('/disabled-priorities'); }
  setDisabledPriorities(disabled: string[]) {
    return this.request<{ ok: boolean; disabled: string[] }>('/disabled-priorities', { method: 'PUT', body: JSON.stringify({ disabled }) });
  }

  // Issues
  getIssues(params: Record<string, string> = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.request<{
      issues: any[]; total: number; page: number; totalPages: number;
      // Only when params.productTypeCounts = '1'.
      productTypeCounts?: { content: number; message: number; email: number; multiple: number; other: number; none: number };
      // Same condition; per-option counts keyed by lower-cased value.
      facetCounts?: { infraIssueType: Record<string, number>; type: Record<string, number> };
    }>(`/issues?${qs}`);
  }
  getIssue(key: string) { return this.request<any>(`/issues/${key}`); }
  createIssue(data: any) { return this.request<any>('/issues', { method: 'POST', body: JSON.stringify(data) }); }
  updateIssue(key: string, data: any) { return this.request<any>(`/issues/${key}`, { method: 'PATCH', body: JSON.stringify(data) }); }
  dismissAiSuggestion(key: string, field: 'rootCause' | 'fixDescription') {
    return this.request<{ ok: boolean }>(`/issues/${key}/ai-suggestion`, { method: 'PATCH', body: JSON.stringify({ field }) });
  }
  setSlaWaiver(key: string, policyId: string, waived: boolean, reason?: string) {
    return this.request<{ ok: boolean; waived: boolean }>(`/issues/${key}/sla-waiver`, {
      method: 'PATCH', body: JSON.stringify({ policyId, waived, reason }),
    });
  }
  deleteIssue(key: string) { return this.request<any>(`/issues/${key}`, { method: 'DELETE' }); }
  getDeletedIssues() { return this.request<any>('/deleted-issues'); }
  restoreDeletedIssue(id: string) { return this.request<any>(`/deleted-issues/${id}/restore`, { method: 'POST' }); }
  purgeDeletedIssue(id: string) { return this.request<any>(`/deleted-issues/${id}`, { method: 'DELETE' }); }
  addComment(key: string, data: any) { return this.request<any>(`/issues/${key}/comments`, { method: 'POST', body: JSON.stringify(data) }); }
  updateComment(commentId: string, data: { body: string }) { return this.request<any>(`/comments/${commentId}`, { method: 'PATCH', body: JSON.stringify(data) }); }
  deleteComment(commentId: string) { return this.request<any>(`/comments/${commentId}`, { method: 'DELETE' }); }
  toggleCommentReaction(commentId: string, emoji: string) { return this.request<any>(`/comments/${commentId}/reactions`, { method: 'POST', body: JSON.stringify({ emoji }) }); }
  getWorklogs(key: string) { return this.request<any>(`/issues/${key}/worklogs`); }
  addWorklog(key: string, data: { department: string; timeSpentMinutes: number; description?: string; workDate?: string }) { return this.request<any>(`/issues/${key}/worklogs`, { method: 'POST', body: JSON.stringify(data) }); }
  deleteWorklog(id: string) { return this.request<any>(`/worklogs/${id}`, { method: 'DELETE' }); }
  getAllWorklogs(params: { from?: string; to?: string; userId?: string; spaceKey?: string; dept?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    if (params.userId) qs.set('userId', params.userId);
    if (params.spaceKey) qs.set('spaceKey', params.spaceKey);
    if (params.dept) qs.set('dept', params.dept);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<any>(`/worklogs${suffix}`);
  }
  createActivityWorklog(data: { workDate: string; spaceKey?: string; queue?: string; entries: Array<{ activityType: string; customReason?: string; timeSpentMinutes: number; description?: string }> }) {
    return this.request<{ ok: true; entries: any[] }>(`/activity-worklogs`, { method: 'POST', body: JSON.stringify(data) });
  }
  getActivityWorklogs(params: { from?: string; to?: string; userId?: string; spaceKey?: string; dept?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    if (params.userId) qs.set('userId', params.userId);
    if (params.spaceKey) qs.set('spaceKey', params.spaceKey);
    if (params.dept) qs.set('dept', params.dept);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<any[]>(`/activity-worklogs${suffix}`);
  }
  deleteActivityWorklog(id: string) { return this.request<any>(`/activity-worklogs/${id}`, { method: 'DELETE' }); }
  resyncFromJira(key: string) { return this.request<any>(`/issues/${key}/resync-from-jira`, { method: 'POST' }); }
  addLink(key: string, data: any) { return this.request<any>(`/issues/${key}/links`, { method: 'POST', body: JSON.stringify(data) }); }
  addIssueLink(key: string, data: { targetKey: string; linkType: string }) { return this.addLink(key, data); }
  deleteIssueLink(linkId: string) { return this.request<any>(`/issues/links/${linkId}`, { method: 'DELETE' }); }

  uploadAttachment(key: string, file: File, displayName?: string) {
    const formData = new FormData();
    formData.append('file', file, displayName || file.name);
    return this.request<any>(`/issues/${key}/attachments`, { method: 'POST', body: formData });
  }

  // Sprints
  getSprints(params: Record<string, string> = {}) {
    const qs = new URLSearchParams(params).toString();
    return this.request<any[]>(`/sprints?${qs}`);
  }
  createSprint(data: any) { return this.request<any>('/sprints', { method: 'POST', body: JSON.stringify(data) }); }
  updateSprint(id: string, data: any) { return this.request<any>(`/sprints/${id}`, { method: 'PATCH', body: JSON.stringify(data) }); }
  completeSprint(id: string, data: any) { return this.request<any>(`/sprints/${id}/complete`, { method: 'POST', body: JSON.stringify(data) }); }

  // Workflows
  getWorkflows(spaceKey: string) { return this.request<any[]>(`/workflows?spaceKey=${spaceKey}`); }
  getWorkflowStatuses(workflowId: string) { return this.request<any>(`/workflows/${workflowId}/statuses`); }
  addWorkflowStatus(workflowId: string, data: any) { return this.request<any>(`/workflows/${workflowId}/statuses`, { method: 'POST', body: JSON.stringify(data) }); }
  reorderStatuses(workflowId: string, statusIds: string[]) { return this.request<any>(`/workflows/${workflowId}/statuses/reorder`, { method: 'PUT', body: JSON.stringify({ statusIds }) }); }
  updateWorkflowStatus(workflowId: string, statusId: string, data: any) { return this.request<any>(`/workflows/${workflowId}/statuses/${statusId}`, { method: 'PATCH', body: JSON.stringify(data) }); }
  deleteWorkflowStatus(workflowId: string, statusId: string) { return this.request<any>(`/workflows/${workflowId}/statuses/${statusId}`, { method: 'DELETE' }); }
  deleteTransition(workflowId: string, transitionId: string) { return this.request<any>(`/workflows/${workflowId}/transitions/${transitionId}`, { method: 'DELETE' }); }
  createDefaultTransitions(workflowId: string) { return this.request<any>(`/workflows/${workflowId}/transitions/defaults`, { method: 'POST' }); }
  addTransition(workflowId: string, data: any) { return this.request<any>(`/workflows/${workflowId}/transitions`, { method: 'POST', body: JSON.stringify(data) }); }

  // Automation
  getAutomationRules(spaceKey: string) { return this.request<any[]>(`/automation?spaceKey=${spaceKey}`); }
  createAutomationRule(data: any) { return this.request<any>('/automation', { method: 'POST', body: JSON.stringify(data) }); }
  updateAutomationRule(id: string, data: any) { return this.request<any>(`/automation/${id}`, { method: 'PATCH', body: JSON.stringify(data) }); }
  deleteAutomationRule(id: string) { return this.request<any>(`/automation/${id}`, { method: 'DELETE' }); }
  saveFlowRule(spaceKey: string, rule: any) { return this.request<any>(`/automation/flow/${spaceKey}`, { method: 'PUT', body: JSON.stringify(rule) }); }
  getFlowRules(spaceKey: string) { return this.request<any[]>(`/automation?spaceKey=${spaceKey}`); }

  // Labels
  getLabels(spaceKey: string) { return this.request<any[]>(`/labels?spaceKey=${spaceKey}`); }
  createLabel(data: any) { return this.request<any>('/labels', { method: 'POST', body: JSON.stringify(data) }); }

  // Notifications
  getNotifications(unreadOnly = false) {
    return this.request<{ notifications: any[]; unreadCount: number }>(`/notifications?unreadOnly=${unreadOnly}`);
  }
  markRead(id: string) { return this.request<any>(`/notifications/${id}/read`, { method: 'PATCH' }); }
  markAllRead() { return this.request<any>('/notifications/read-all', { method: 'POST' }); }

  // Watch
  getWatch(issueKey: string) { return this.request<{ watching: boolean; count: number }>(`/issues/${issueKey}/watch`); }
  watchIssue(issueKey: string) { return this.request<any>(`/issues/${issueKey}/watch`, { method: 'POST' }); }
  unwatchIssue(issueKey: string) { return this.request<any>(`/issues/${issueKey}/watch`, { method: 'DELETE' }); }

  // Notification preferences
  getNotifPrefs() { return this.request<any>('/notification-preferences'); }
  updateNotifPrefs(data: any) { return this.request<any>('/notification-preferences', { method: 'PATCH', body: JSON.stringify(data) }); }

  // Due date check
  triggerDueDateCheck() { return this.request<any>('/due-date-check', { method: 'POST' }); }
  triggerMonitorAgent() { return this.request<any>('/monitor-agent', { method: 'POST' }); }

  // Reports
  getDashboard(spaceKey?: string) {
    const qs = spaceKey ? `?spaceKey=${spaceKey}` : '';
    return this.request<any>(`/reports/dashboard${qs}`);
  }
  getBurndown(spaceKey: string, dateFrom?: string, dateTo?: string) {
    const p = new URLSearchParams({ spaceKey });
    if (dateFrom) p.set('dateFrom', dateFrom);
    if (dateTo)   p.set('dateTo',   dateTo);
    return this.request<any>(`/reports/burndown?${p}`);
  }
  getVelocity(spaceKey: string, dateFrom?: string, dateTo?: string) {
    const p = new URLSearchParams({ spaceKey });
    if (dateFrom) p.set('dateFrom', dateFrom);
    if (dateTo)   p.set('dateTo',   dateTo);
    return this.request<any[]>(`/reports/velocity?${p}`);
  }
  getUserPerformance(spaceKey?: string, dateFrom?: string, dateTo?: string) {
    const params = new URLSearchParams();
    if (spaceKey)  params.set('spaceKey',  spaceKey);
    if (dateFrom)  params.set('dateFrom',  dateFrom);
    if (dateTo)    params.set('dateTo',    dateTo);
    const qs = params.toString();
    return this.request<any[]>(`/reports/user-performance${qs ? `?${qs}` : ''}`);
  }
  getResolutionSla(params?: { dept?: string; productType?: string; dateFrom?: string; dateTo?: string }) {
    const p = new URLSearchParams();
    if (params?.dept)        p.set('dept',        params.dept);
    if (params?.productType) p.set('productType', params.productType);
    if (params?.dateFrom)    p.set('dateFrom',     params.dateFrom);
    if (params?.dateTo)      p.set('dateTo',       params.dateTo);
    const qs = p.toString();
    return this.request<any>(`/reports/resolution-sla${qs ? `?${qs}` : ''}`);
  }
  getTeamAnalytics(sub: 'overview' | 'aging' | 'time-spent', params?: { dept?: string; dateType?: string; dateFrom?: string; dateTo?: string; productType?: string; q?: string }) {
    const p = new URLSearchParams();
    if (params?.dept)        p.set('dept',        params.dept);
    if (params?.dateType)    p.set('dateType',    params.dateType);
    if (params?.dateFrom)    p.set('dateFrom',     params.dateFrom);
    if (params?.dateTo)      p.set('dateTo',       params.dateTo);
    if (params?.productType) p.set('productType', params.productType);
    if (params?.q)           p.set('q',           params.q);
    const qs = p.toString();
    return this.request<any>(`/reports/team-analytics/${sub}${qs ? `?${qs}` : ''}`);
  }
  getMbrData(department?: string, dateFrom?: string, dateTo?: string, staleDays?: number, exportAll?: boolean) {
    const params = new URLSearchParams();
    if (department) params.set('department', department);
    if (dateFrom)    params.set('dateFrom',   dateFrom);
    if (dateTo)      params.set('dateTo',     dateTo);
    if (staleDays)   params.set('staleDays',  String(staleDays));
    if (exportAll)   params.set('export',     '1');
    const qs = params.toString();
    return this.request<{ departments: any[]; people: any[]; tickets: any[]; totalMatched: number }>(`/reports/mbr${qs ? `?${qs}` : ''}`);
  }
  getMbrTeamData(team: 'eng' | 'qa' | 'infra' | 'ent' | 'smb', dateFrom?: string, dateTo?: string, person?: string, ticketFilter?: 'resolved' | 'rb' | 'stale' | 'missing' | 'overdue' | 'noComment' | 'noScreenshot' | 'noRcaFix' | 'hasResolutionTime', staleDays?: number, segment?: 'internal' | 'external', month?: string, exportAll?: boolean) {
    const params = new URLSearchParams({ team });
    if (dateFrom)     params.set('dateFrom',     dateFrom);
    if (dateTo)       params.set('dateTo',       dateTo);
    if (person)       params.set('person',       person);
    if (ticketFilter) params.set('ticketFilter', ticketFilter);
    if (staleDays)    params.set('staleDays',    String(staleDays));
    if (segment)      params.set('segment',      segment);
    if (month)        params.set('month',        month);
    if (exportAll)    params.set('export',       '1');
    return this.request<{ people: any[]; monthly: any[]; summary: any; tickets: any[]; totalMatched: number }>(`/reports/mbr-team?${params}`);
  }
  // ── KB Articles ──
  getKbTeams() {
    return this.request<KbTeam[]>('/kb/teams');
  }
  getKbMe() {
    return this.request<KbMe>('/kb/me');
  }
  approveKbArticle(id: string) {
    return this.request<KbArticle>(`/kb/articles/${encodeURIComponent(id)}/approve`, { method: 'POST' });
  }
  rejectKbArticle(id: string, note: string) {
    return this.request<KbArticle>(`/kb/articles/${encodeURIComponent(id)}/reject`, { method: 'POST', body: JSON.stringify({ note }) });
  }
  withdrawKbArticle(id: string) {
    return this.request<KbArticle>(`/kb/articles/${encodeURIComponent(id)}/withdraw`, { method: 'POST' });
  }
  qaReviewKbArticle(id: string, decision: 'verified' | 'rejected', note?: string) {
    return this.request<KbArticle>(`/kb/articles/${encodeURIComponent(id)}/qa-review`, { method: 'POST', body: JSON.stringify({ decision, note }) });
  }
  listKbArticles(kind: KbKind, scope: 'all' | 'mine' | 'drafts' | 'approvals' | 'verified' | 'rejected' = 'all', q?: string) {
    const params = new URLSearchParams({ kind, scope });
    if (q) params.set('q', q);
    return this.request<KbArticle[]>(`/kb/articles?${params}`);
  }
  getKbArticle(id: string) {
    return this.request<KbArticle>(`/kb/articles/${encodeURIComponent(id)}`);
  }
  getKbUntagged() {
    return this.request<{ id: string; title: string; status: 'pending' | 'published'; publishedAt: string | null }[]>('/kb/untagged');
  }
  setKbProduct(id: string, product: KbProduct) {
    return this.request<KbArticle>(`/kb/articles/${encodeURIComponent(id)}/product`, { method: 'PATCH', body: JSON.stringify({ product }) });
  }
  createKbArticle(data: { title: string; bodyHtml: string; kind: KbKind; product?: KbProduct | null }) {
    return this.request<KbArticle>('/kb/articles', { method: 'POST', body: JSON.stringify(data) });
  }
  updateKbArticle(id: string, data: { title?: string; bodyHtml?: string; product?: KbProduct | null }) {
    return this.request<KbArticle>(`/kb/articles/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) });
  }
  publishKbArticle(id: string, access: KbAccess) {
    return this.request<KbArticle>(`/kb/articles/${encodeURIComponent(id)}/publish`, { method: 'POST', body: JSON.stringify(access) });
  }
  updateKbAccess(id: string, access: KbAccess) {
    return this.request<KbArticle>(`/kb/articles/${encodeURIComponent(id)}/access`, { method: 'PATCH', body: JSON.stringify(access) });
  }
  deleteKbArticle(id: string) {
    return this.request<{ ok: boolean }>(`/kb/articles/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
  getTestRepoFolders(spaceKey: string) {
    return this.request<TestRepoFolder[]>(`/test-repository/folders?spaceKey=${encodeURIComponent(spaceKey)}`);
  }
  createTestRepoFolder(data: { spaceKey: string; name: string; parentPath: string }) {
    return this.request<TestRepoFolder>('/test-repository/folders', { method: 'POST', body: JSON.stringify(data) });
  }
  deleteTestRepoFolder(id: string) {
    return this.request<{ ok: boolean }>(`/test-repository/folders/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
  listTestCases(spaceKey: string, opts: { folderPath?: string; q?: string; page?: number; limit?: number } = {}) {
    const params = new URLSearchParams({ spaceKey });
    if (opts.folderPath) params.set('folderPath', opts.folderPath);
    if (opts.q) params.set('q', opts.q);
    if (opts.page) params.set('page', String(opts.page));
    if (opts.limit) params.set('limit', String(opts.limit));
    return this.request<{ total: number; page: number; limit: number; tests: TestCaseSummary[] }>(`/test-repository/tests?${params}`);
  }
  getTestCase(id: string) {
    return this.request<TestCase>(`/test-repository/tests/${encodeURIComponent(id)}`);
  }
  createTestCase(data: { spaceKey: string; summary: string; folderPath: string; testType: 'Manual' | 'Automated'; status?: string; description?: string; steps?: TestStep[] }) {
    return this.request<TestCase>('/test-repository/tests', { method: 'POST', body: JSON.stringify(data) });
  }
  updateTestCase(id: string, data: Partial<{ summary: string; description: string; testType: 'Manual' | 'Automated'; status: string; folderPath: string; steps: TestStep[] }>) {
    return this.request<TestCase>(`/test-repository/tests/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(data) });
  }
  deleteTestCase(id: string) {
    return this.request<{ ok: boolean }>(`/test-repository/tests/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
  uploadTestStepAttachment(testCaseId: string, stepNumber: number, file: File) {
    const formData = new FormData();
    formData.append('file', file);
    return this.request<TestCaseAttachment>(`/test-repository/tests/${encodeURIComponent(testCaseId)}/steps/${stepNumber}/attachments`, { method: 'POST', body: formData });
  }
  deleteTestCaseAttachment(attachmentId: string) {
    return this.request<{ ok: boolean }>(`/test-repository/attachments/${encodeURIComponent(attachmentId)}`, { method: 'DELETE' });
  }
  // XHR rather than fetch so the editor can show upload progress.
  uploadKbFile(id: string, file: File, onProgress?: (pct: number) => void): Promise<KbFile> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_URL}/kb/articles/${encodeURIComponent(id)}/files`);
      const token = this.getToken();
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100)); };
      xhr.onload = () => {
        let data: any = {};
        try { data = JSON.parse(xhr.responseText || '{}'); } catch {}
        if (xhr.status >= 200 && xhr.status < 300) resolve(data as KbFile);
        else reject(new Error(data.error || (xhr.status === 413 ? 'File too large (max 50 MB)' : 'Upload failed')));
      };
      xhr.onerror = () => reject(new Error('Upload failed: network error'));
      const fd = new FormData();
      fd.append('file', file, file.name);
      xhr.send(fd);
    });
  }
  // KB documents are access-controlled, so they can't be a plain <a href> /
  // <iframe src> (neither sends the Authorization header). Fetch the bytes
  // with the token and let the page turn them into a blob: URL.
  async fetchKbFileBlob(id: string, fileId: string): Promise<Blob> {
    const token = this.getToken();
    const res = await fetch(`${API_URL}/kb/articles/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      let msg = 'Failed to load document';
      try { msg = (await res.json()).error || msg; } catch {}
      throw new Error(msg);
    }
    return res.blob();
  }
  deleteKbFile(id: string, fileId: string) {
    return this.request<{ ok: boolean }>(`/kb/articles/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
  }
  listKbQuestions(id: string) {
    return this.request<KbQuestion[]>(`/kb/articles/${encodeURIComponent(id)}/questions`);
  }
  askKbQuestion(id: string, question: string, context?: { fileId?: string | null; quote?: string | null }) {
    return this.request<KbQuestion>(`/kb/articles/${encodeURIComponent(id)}/questions`, {
      method: 'POST',
      body: JSON.stringify({ question, fileId: context?.fileId || undefined, quote: context?.quote || undefined }),
    });
  }
  // People who can read the article, for @mention suggestions.
  searchKbPeople(id: string, q: string, signal?: AbortSignal) {
    return this.request<KbPerson[]>(`/kb/articles/${encodeURIComponent(id)}/people?q=${encodeURIComponent(q)}`, { signal });
  }
  answerKbQuestion(id: string, qid: string, answer: string) {
    return this.request<KbQuestion>(`/kb/articles/${encodeURIComponent(id)}/questions/${encodeURIComponent(qid)}/answer`, { method: 'PUT', body: JSON.stringify({ answer }) });
  }
  deleteKbQuestion(id: string, qid: string) {
    return this.request<{ ok: boolean }>(`/kb/articles/${encodeURIComponent(id)}/questions/${encodeURIComponent(qid)}`, { method: 'DELETE' });
  }
  // Custom Fields
  getCustomFields() { return this.request<any[]>('/custom-fields'); }
  createCustomField(data: any) { return this.request<any>('/custom-fields', { method: 'POST', body: JSON.stringify(data) }); }
  updateCustomField(id: string, data: any) { return this.request<any>(`/custom-fields/${id}`, { method: 'PATCH', body: JSON.stringify(data) }); }
  deleteCustomField(id: string) { return this.request<any>(`/custom-fields/${id}`, { method: 'DELETE' }); }
  updateCustomFieldSpaces(id: string, spaceIds: string[], createIssueSpaceIds?: string[]) {
    return this.request<any>(`/custom-fields/${id}/spaces`, { method: 'PUT', body: JSON.stringify({ spaceIds, createIssueSpaceIds }) });
  }
  getCustomFieldValues(issueId: string) { return this.request<any[]>(`/custom-fields/issue/${issueId}/values`); }
  setCustomFieldValue(issueId: string, fieldId: string, value: string) {
    return this.request<any>(`/custom-fields/issue/${issueId}/values/${fieldId}`, { method: 'PUT', body: JSON.stringify({ value }) });
  }

  // SLA Definitions
  getSLAs(spaceKey: string, dept?: string) {
    const qs = dept ? `?dept=${encodeURIComponent(dept)}` : '';
    return this.request<any[]>(`/sla/${spaceKey}${qs}`);
  }
  getSanitySla(spaceKey: string) {
    return this.request<SanitySlaHours>(`/sanity-sla/${spaceKey}`);
  }
  updateSanitySla(spaceKey: string, data: SanitySlaHours) {
    return this.request<SanitySlaHours>(`/sanity-sla/${spaceKey}`, { method: 'PUT', body: JSON.stringify(data) });
  }
  createSLA(spaceKey: string, data: any) { return this.request<any>(`/sla/${spaceKey}`, { method: 'POST', body: JSON.stringify(data) }); }
  updateSLA(spaceKey: string, id: string, data: any) { return this.request<any>(`/sla/${spaceKey}/${id}`, { method: 'PATCH', body: JSON.stringify(data) }); }
  deleteSLA(spaceKey: string, id: string) { return this.request<any>(`/sla/${spaceKey}/${id}`, { method: 'DELETE' }); }

  getRrConfig(spaceKey: string) { return this.request<any>(`/spaces/${spaceKey}/rr-config`); }
  saveRrConfig(spaceKey: string, departments: any[]) { return this.request<any>(`/spaces/${spaceKey}/rr-config`, { method: 'POST', body: JSON.stringify({ departments }) }); }

  // ── Email system ─────────────────────────────────────────────────
  // Registered email addresses for a space
  getEmailAddresses(spaceKey: string) { return this.request<any[]>(`/email-addresses/${spaceKey}`); }
  addEmailAddress(spaceKey: string, data: { address: string; requestType?: string; isReplyTo?: boolean; autoReply?: boolean; autoReplyText?: string }) {
    return this.request<any>(`/email-addresses/${spaceKey}`, { method: 'POST', body: JSON.stringify(data) });
  }
  removeEmailAddress(spaceKey: string, id: string) { return this.request<any>(`/email-addresses/${spaceKey}/${id}`, { method: 'DELETE' }); }
  updateEmailAddress(spaceKey: string, id: string, data: any) { return this.request<any>(`/email-addresses/${spaceKey}/${id}`, { method: 'PATCH', body: JSON.stringify(data) }); }

  // Email logs
  getEmailLogs(spaceKey: string) { return this.request<any[]>(`/email-logs/${spaceKey}`); }

  // THE main webhook — this is what mail services (SendGrid/Mailgun/SES) call
  // In production: configure your mail service to POST to https://yourapp.com/api/email/receive
  receiveEmail(data: { from: string; to: string; subject: string; body?: string; attachments?: any[] }) {
    return this.request<any>('/email/receive', { method: 'POST', body: JSON.stringify(data) });
  }

  // Legacy ingest (used by "Send test email" button)
  ingestEmail(spaceKey: string, data: { from: string; subject: string; body?: string }) {
    return this.request<any>(`/email-ingest/${spaceKey}`, { method: 'POST', body: JSON.stringify(data) });
  }

  // Persist seed (saves all in-memory data to disk so it survives restarts)
  persistSeed() { return this.request<any>('/admin/persist-seed', { method: 'POST' }); }

  // Search
  search(jql: string, page = 1) {
    return this.request<{ issues: any[]; total: number; page: number; totalPages: number }>('/search', {
      method: 'POST', body: JSON.stringify({ jql, page }),
    });
  }

  // Filters
  getFilters() { return this.request<any[]>('/filters'); }
  createFilter(data: { name: string; description?: string; jql?: string; criteria?: Record<string, any> }) {
    return this.request<any>('/filters', { method: 'POST', body: JSON.stringify(data) });
  }
  updateFilter(id: string, data: any) { return this.request<any>(`/filters/${id}`, { method: 'PATCH', body: JSON.stringify(data) }); }
  deleteFilter(id: string) { return this.request<any>(`/filters/${id}`, { method: 'DELETE' }); }
  starFilter(id: string) { return this.request<any>(`/filters/${id}/star`, { method: 'POST' }); }
  unstarFilter(id: string) { return this.request<any>(`/filters/${id}/star`, { method: 'DELETE' }); }
}

// Sanity SLA hours per space (see src/lib/sanity-sla.ts). Migration's
// default is 0.5 = 30 minutes.
export type SanitySlaHours = {
  overallHours: number; qaHours: number;
  bugDevHours: number; bugInfraHours: number; bugMigrationHours: number; bugQaHours: number;
};
export type TestRepoFolder = { id: string; name: string; path: string; parentPath: string; testsCount: number; totalTestsCount?: number };
export type TestStep = { stepNumber: number; action?: string; data?: string; testSteps?: string; result?: string; expectedResult?: string; comment?: string };
export type TestCaseAttachment = { id: string; stepNumber: number; filename: string; url: string; mimeType: string | null; size: number | null; authorName: string | null; createdAt: string };
export type TestCaseSummary = {
  id: string;
  jiraKey: string | null;
  issueId: string | null;
  summary: string;
  testType: 'Manual' | 'Automated';
  status: string;
  folderPath: string;
  source: 'imported' | 'local';
  createdAt: string;
  updatedAt: string;
};
export type TestCase = TestCaseSummary & { description: string | null; steps: TestStep[]; attachments: TestCaseAttachment[] };

export type { KbProduct } from '@/lib/kb-products';
export type KbTeam = { key: string; name: string; memberCount: number };
export type KbAccess = { visibility: 'org' | 'teams'; teams: string[] };
// 'kb' = KB article, 'release' = release note. Same features, separate lists.
export type KbKind = 'kb' | 'release';
export type KbArticle = {
  id: string;
  kind: KbKind;
  title: string;
  product: KbProduct | null; // KB articles only; null = not chosen yet
  bodyHtml?: string;
  excerpt?: string;
  // 'pending' = submitted, waiting for the author's manager to approve.
  status: 'draft' | 'pending' | 'published';
  visibility: 'org' | 'teams';
  teams: { key: string; name: string }[];
  authorId: string;
  authorName: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  fileCount: number;
  questionCount: number;
  openQuestionCount: number;
  files?: KbFile[];
  approverName: string | null; // while pending; null = any admin
  submittedAt: string | null;
  reviewNote: string | null;   // on a draft whose approval was refused
  reviewedByName: string | null;
  // QA verification of a published article (shown to the author, admins and QA).
  qaStatus: 'verified' | 'rejected' | null;
  qaNote: string | null;       // reason given for a rejection
  qaReviewedByName: string | null;
  qaReviewedAt: string | null;
  canManage: boolean;
  canApprove: boolean;
  canVerify?: boolean;         // single-article responses: viewer is QA/admin
};
// How publishing works for the signed-in user.
// `approvers` empty = any admin approves. `verifies` = QA or admin.
export type KbMe = { publishesDirectly: boolean; approvers: { id: string; name: string }[]; reviews: boolean; verifies?: boolean };
export type KbFile = { id: string; filename: string; mime: string | null; size: number; createdAt: string };
export type KbQuestion = {
  id: string;
  question: string;
  fileId: string | null;
  fileName: string | null;
  quote: string | null;
  askerId: string;
  askerName: string | null;
  createdAt: string;
  answer: string | null;
  answeredById: string | null;
  answeredByName: string | null;
  answeredAt: string | null;
  canDelete: boolean;
  /** Viewer may post (or, if answered, edit) the answer. */
  canAnswer: boolean;
};
export type KbPerson = { id: string; name: string; email: string };

export const api = new ApiClient();
