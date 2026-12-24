'use strict';
/**
 * GoatCounter AI Connect - core (free) tools. READ ONLY: every tool has required_scope 'read'. The sidecar never records a pageview, never exports and never creates or changes a site (those GoatCounter API calls are not on its allow-list;
 * a token that could do them makes every tool refuse). No tool takes a URL, a host, a site, a token or a tenant: the site is fixed by the operator (Host header).
 * Built against GoatCounter v2.7.0 REST API v0 - Deep Research round for goatcounter-ai-connect; every endpoint was called live.
 * ISOLATION: GoatCounter has no per-path permissions, so the OPERATOR HIDE-LIST (GOATCOUNTER_HIDDEN_PATHS, see services/hide.js) decides what exists for the agent: hidden paths are never listed or counted, and EVERY statistic
 * (totals, browsers, referrers, locations ...) is requested for the visible path ids only. A bad rule makes every tool refuse.
 * PRIVACY: paths, titles and referrer URLs pass cfg.url / cfg.text (query values removed, long ids masked, e-mails, secrets, cards, IPs redacted). The owner's e-mail, login times and the public-share secret of the site are never returned.
 * COST: at most GOATCOUNTER_MAX_ENTRIES rows per call, answers capped in bytes, date range capped.
 */
const { v, bad, clip, arr, DAY } = require('./services/gcApi');

function tools(api) {
  const T = [];
  const add = (name, description, properties, required, handler) => T.push({
    name: `goatcounter.${name}`, description, required_scope: 'read',
    input_schema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false },
    handler: async (params) => {
      const p = params || {};
      for (const k of Object.keys(p)) if (!Object.prototype.hasOwnProperty.call(properties, k) && k !== 'confirmation_id') throw bad(`unknown parameter: ${k}`);
      return handler(p);
    },
  });
  const DATE = (what) => ({ type: 'string', maxLength: 40, description: `${what} as an ISO 8601 date or date-time (2026-12-01 or 2026-12-01T08:00:00Z)` });
  const RANGE = { start: DATE('first day'), end: DATE('last day') };
  const LIM = { type: 'integer', minimum: 1, maximum: 200 }; const OFF = { type: 'integer', minimum: 0, maximum: 100000 };
  const PID = { type: 'integer', minimum: 1, maximum: 2147483647, description: 'path id from listPaths / getTopPages' };
  const limitOf = (p, c, def = 20) => (p.limit === undefined || p.limit === null || p.limit === '' ? Math.min(def, c.maxEntries) : v.int(p.limit, 'limit', 1, c.maxEntries));
  const offsetOf = (p) => (p.offset === undefined || p.offset === null || p.offset === '' ? 0 : v.int(p.offset, 'offset', 0, 100000));
  const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const range = (p, c) => {
    const end = p.end === undefined || p.end === null || p.end === '' ? new Date() : v.date(p.end, 'end');
    const start = p.start === undefined || p.start === null || p.start === '' ? new Date(end.getTime() - 7 * DAY) : v.date(p.start, 'start');
    if (start > end) throw bad('start must not be after end');
    if ((end - start) / DAY > c.maxRangeDays) throw bad(`the range may not exceed ${c.maxRangeDays} days (operator limit)`);
    return { start, end, q: [['start', iso(start)], ['end', iso(end)]], out: { start: iso(start), end: iso(end) } };
  };
  const bytesCap = (c, list) => { let b = 0; const out = []; let cut = false; for (const x of list) { b += JSON.stringify(x).length; if (b > c.maxBytes) { cut = true; break; } out.push(x); } return { out, cut }; };
  const days = (a) => arr(a).filter((d) => d && typeof d.day === 'string').slice(0, 800).map((d) => ({ day: clip(d.day, 10), views: Number(d.daily) || 0 }));
  const emptyScope = (extra) => ({ ...extra, count: 0, has_more: false, rows: [] });

  add('getServerInfo', 'Check that GoatCounter answers and that the API token is a read-only one (it may read statistics but cannot record pageviews, export or change sites). Version, configuration, host and storage are not returned.', {}, [], async () => {
    const m = await api.guard(); return { reachable: true, api: 'goatcounter api v0', token_read_only: !m.writes, can_read_statistics: m.can_stats, can_read_site: m.can_sites };
  });

  add('getMyProfile', 'How the sidecar reaches GoatCounter and what the operator allows: the permissions of its API token (names only, never the token), whether it is limited to one site, how many hide rules are set, the answer limits and what is redacted. GoatCounter has no per-path permissions: the hide-list of the operator decides which paths an agent can see.', {}, [], async () => {
    const c = api.cfg(); const m = await api.me();
    return { auth: 'api token (bearer)', token: { name: m.token_name, permissions: m.permissions, read_only: !m.writes, limited_to_sites: m.all_sites ? 'all sites of the instance' : `${m.site_count} site(s)` },
      note: 'GoatCounter statistics have no per-path permissions; a path that matches a hide rule is never listed, counted or summed into any total, referrer or browser statistic. Fail-closed: an unparsable hide rule makes every tool refuse.',
      hidden_path_rules: c.hide.count,
      redaction: { path_and_referrer_urls: 'query values removed (keys kept), long id-like segments masked', secrets: 'always redacted', emails: c.redactor.emails, ips: c.redactor.ips, custom_patterns: c.redactor.extra },
      never_returned: ['owner e-mail and login times', 'the public-share secret of the site', 'API tokens', 'the ignore-IP list', 'exports', 'raw per-visitor data (GoatCounter does not keep it)'],
      limits: { max_entries: c.maxEntries, max_text_chars: c.maxTextChars, max_bytes: c.maxBytes, max_range_days: c.maxRangeDays, path_scan_cap: c.pathScanCap, timeout_seconds: c.timeoutSec } };
  });

  add('getSite', 'The site this sidecar reads: its domain, visibility (private / public), data retention in days, whether the public counter is allowed and the time zone. The public-share secret, the site code, the ignore-IP list and the owner are not returned.', {}, [], async () => {
    const m = await api.guard(); if (!m.can_sites) return { available: false, reason: 'the API token does not have "Read sites"' };
    const c = api.cfg(); const j = await api.get('/api/v0/sites'); const list = arr(j.sites).filter((s) => s && typeof s === 'object');
    const s = (c.siteHost && list.find((x) => x.cname === c.siteHost)) || list[0]; if (!s) return { available: false, reason: 'no site is visible to the token' };
    const st = s.setttings || s.settings || {}; const ud = s.user_defaults || {};
    return { available: true, domain: clip(s.cname, 253), visibility: clip(st.public, 20), data_retention_days: Number(st.data_retention) || 0, public_counter_allowed: !!st.allow_counter, embedding_allowed: !!st.allow_embed, timezone: clip(ud.timezone, 60), created_at: clip(s.created_at || s.cname_setup_at, 30), ignore_ip_rules: String(st.ignore_ips || '').split(',').filter(Boolean).length };
  });

  add('listPaths', 'The paths (pages) of the site that the operator allows, with their ids, titles and whether they are events - no statistics (use getTopPages for those). Hidden paths are not listed. Filter by a text in the path or title; page through with the id of the last row (after).',
    { search: { type: 'string', minLength: 1, maxLength: 100 }, limit: LIM, after: { type: 'integer', minimum: 0, maximum: 2147483647, description: 'path id of the last row of the previous page' } }, [], async (p) => {
      const c = api.cfg(); const n = limitOf(p, c); const after = p.after === undefined ? 0 : v.int(p.after, 'after', 0, 2147483647); const q = p.search === undefined ? '' : v.text(p.search, 'search', 1, 100).toLowerCase();
      const vis = await api.visiblePaths(); const all = vis.filter((x) => !q || x.path.toLowerCase().includes(q) || x.title.toLowerCase().includes(q)).sort((a, b) => a.id - b.id);
      const rest = all.filter((x) => x.id > after); const page = rest.slice(0, n).map((x) => ({ path_id: x.id, path: c.url(x.path, 300), title: c.text(x.title, 200), event: x.event }));
      const { out, cut } = bytesCap(c, page);
      return { visible_paths: vis.length, matching: all.length, count: out.length, has_more: cut || rest.length > out.length, next_after: out.length ? out[out.length - 1].path_id : null, paths: out };
    });

  add('getTotalViews', 'Total pageviews of the site over a date range (default the last 7 days) with the daily numbers. Counts only the paths the operator allows.', RANGE, [], async (p) => {
    const c = api.cfg(); const r = range(p, c); const sc = await api.scope();
    if (sc.empty) return { ...r.out, total_views: 0, total_events: 0, days: [] };
    const j = await api.get('/api/v0/stats/total', [...r.q, ...(sc.pair ? [sc.pair] : [])]);
    return { ...r.out, total_views: Number(j.total) || 0, total_events: Number(j.total_events) || 0, days: days(j.stats) };
  });

  add('getTopPages', 'The most viewed pages of a date range (default the last 7 days), most viewed first: path, title, views and, optionally, the daily numbers. Hidden paths are neither listed nor counted.',
    { ...RANGE, limit: LIM, daily: { type: 'boolean', description: 'include the views per day of every page' } }, [], async (p) => {
      const c = api.cfg(); const r = range(p, c); const n = limitOf(p, c); const withDaily = p.daily === undefined ? false : v.bool(p.daily, 'daily'); const sc = await api.scope();
      if (sc.empty) return emptyScope({ ...r.out, total_views: 0 });
      const j = await api.get('/api/v0/stats/hits', [...r.q, ['limit', String(n)], ...(sc.pair ? [sc.pair] : [])]);
      const rows = arr(j.hits).slice(0, n).map((h) => ({ path_id: Number(h.path_id) || 0, path: c.url(h.path, 300), title: c.text(h.title, 200), views: Number(h.count) || 0, event: !!h.event, ...(withDaily ? { daily: days(h.stats) } : {}) }));
      const { out, cut } = bytesCap(c, rows);
      return { ...r.out, total_views: Number(j.total) || 0, count: out.length, has_more: cut || !!j.more, rows: out };
    });

  add('getPageViews', 'The views of ONE page over a date range (default the last 7 days), per day. An unknown or hidden path id answers found=false (the same answer for both).', { ...RANGE, pathId: PID }, ['pathId'], async (p) => {
    const c = api.cfg(); const id = v.int(p.pathId, 'pathId', 1, 2147483647); const r = range(p, c); const vis = await api.visiblePaths(); const hit = vis.find((x) => x.id === id); if (!hit) return { found: false };
    const j = await api.get('/api/v0/stats/hits', [...r.q, ['limit', '1'], ['daily', 'true'], ['include_paths', String(id)]]); const h = arr(j.hits).find((x) => Number(x.path_id) === id);
    return { found: true, path_id: id, path: c.url(hit.path, 300), title: c.text(hit.title, 200), ...r.out, views: h ? Number(h.count) || 0 : 0, days: h ? days(h.stats) : [] };
  });

  add('getPageReferrers', 'Where the visitors of ONE page came from over a date range (default the last 7 days): referrer, views, most first. Referrer URLs have their query values removed. An unknown or hidden path id answers found=false.', { ...RANGE, pathId: PID, limit: LIM, offset: OFF }, ['pathId'], async (p) => {
    const c = api.cfg(); const id = v.int(p.pathId, 'pathId', 1, 2147483647); const r = range(p, c); const n = limitOf(p, c); const off = offsetOf(p); const vis = await api.visiblePaths(); if (!vis.find((x) => x.id === id)) return { found: false };
    const j = await api.get(`/api/v0/stats/hits/${id}`, [...r.q, ['limit', String(n)], ['offset', String(off)]]);
    const rows = arr(j.refs).slice(0, n).map((x) => ({ referrer: x.name ? c.url(x.name, 300) : '(direct or unknown)', views: Number(x.count) || 0 }));
    const { out, cut } = bytesCap(c, rows); return { found: true, path_id: id, ...r.out, count: out.length, has_more: cut || !!j.more, rows: out };
  });

  const statTool = (name, page, what, extra = '') => add(name, `${what} over a date range (default the last 7 days), most first, for the paths the operator allows. ${extra}`.trim(), { ...RANGE, limit: LIM, offset: OFF }, [], async (p) => {
    const c = api.cfg(); const r = range(p, c); const n = limitOf(p, c); const off = offsetOf(p); const sc = await api.scope();
    if (sc.empty) return emptyScope({ ...r.out });
    const j = await api.get(`/api/v0/stats/${page}`, [...r.q, ['limit', String(n)], ['offset', String(off)], ...(sc.pair ? [sc.pair] : [])]);
    const rows = arr(j.stats).slice(0, n).map((x) => {
      const label = page === 'toprefs' || page === 'campaigns' ? (x.name ? c.url(x.name, 300) : '(direct or unknown)') : c.text(x.name || x.id || '(unknown)', 120);
      return { ...(page === 'toprefs' || page === 'campaigns' || x.id === undefined ? {} : { id: c.text(x.id, 80) }), name: label, views: Number(x.count) || 0 };
    });
    const { out, cut } = bytesCap(c, rows); return { ...r.out, count: out.length, has_more: cut || !!j.more, rows: out };
  });
  statTool('getTopReferrers', 'toprefs', 'The top referrers (where visitors came from)', 'Referrer URLs have their query values removed; an empty referrer is shown as direct or unknown.');
  statTool('getBrowserStats', 'browsers', 'Views by browser');
  statTool('getSystemStats', 'systems', 'Views by operating system');
  statTool('getLocationStats', 'locations', 'Views by country');
  statTool('getLanguageStats', 'languages', 'Views by browser language');
  statTool('getScreenSizeStats', 'sizes', 'Views by screen size class (phone, tablet, desktop, large desktop)');
  statTool('getCampaignStats', 'campaigns', 'Views by campaign (utm_campaign)');

  add('getStatDetail', 'The detail of one row of a statistic, for example the versions of one browser ("Chrome") or one operating system, or the regions of one country (use the id printed by getBrowserStats / getSystemStats / getLocationStats / getLanguageStats / getScreenSizeStats).',
    { ...RANGE, stat: { type: 'string', enum: ['browsers', 'systems', 'locations', 'languages', 'sizes'] }, id: { type: 'string', minLength: 1, maxLength: 80 }, limit: LIM, offset: OFF }, ['stat', 'id'], async (p) => {
      const c = api.cfg(); const stat = v.oneOf(p.stat, 'stat', ['browsers', 'systems', 'locations', 'languages', 'sizes']); const id = v.statId(p.id, 'id'); const r = range(p, c); const n = limitOf(p, c); const off = offsetOf(p); const sc = await api.scope();
      if (sc.empty) return emptyScope({ ...r.out, stat, id: c.text(id, 80) });
      const j = await api.get(`/api/v0/stats/${stat}/${encodeURIComponent(id)}`, [...r.q, ['limit', String(n)], ['offset', String(off)], ...(sc.pair ? [sc.pair] : [])]);
      if (j.notFound) return { found: false };
      const rows = arr(j.stats).slice(0, n).map((x) => ({ name: c.text(x.name || x.id || '(unknown)', 120), views: Number(x.count) || 0 }));
      const { out, cut } = bytesCap(c, rows); return { found: true, stat, id: c.text(id, 80), ...r.out, count: out.length, has_more: cut || !!j.more, rows: out };
    });
  return T;
}

module.exports = { tools };
