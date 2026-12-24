'use strict';
/**
 * GoatCounter upstream client (GoatCounter v2.7.0, REST API v0). READ ONLY by construction: GET only, an allow-list of API paths (me, sites, paths, stats/*), query strings built here from validated values.
 * Never called: /api/v0/count (writes pageviews), /api/v0/export* (full data dumps), PUT / POST / PATCH on /sites. Redirects are never followed; answers are capped in bytes.
 *
 * GoatCounter facts (verified live against 2.7.0):
 *   - the SITE is chosen by the HTTP Host header (multi-site installs); GOATCOUNTER_SITE_HOST pins it, an agent can never pick another site;
 *   - an API token has permissions (count, stats, export, site_read, site_create, site_update) and a list of sites; reading statistics needs "stats" (and "site_read" for /sites);
 *   - include_paths= (empty) means ALL paths, so an empty visible set is answered here, never sent;
 *   - /me and /sites return the owner's e-mail, login times and the public-share "secret": only an allow-list of fields is ever returned.
 *
 * ENV (operator only, never taken from a tool call):
 *   GOATCOUNTER_URL        base URL, e.g. http://127.0.0.1:3950 (http or https, no credentials in the URL)
 *   GOATCOUNTER_SITE_HOST  the site's vhost, sent as the Host header (e.g. stats.example.com); omit for a single-site install reached by its own name
 *   GOATCOUNTER_API_TOKEN  an API token with ONLY "Read statistics" (+ "Read sites"). A token that can write (count, export, create / update sites) makes every tool refuse (fail closed).
 *   GOATCOUNTER_HIDDEN_PATHS  see hide.js - GOATCOUNTER_MAX_ENTRIES (100) - GOATCOUNTER_MAX_TEXT_CHARS (300) - GOATCOUNTER_MAX_BYTES (400000) - GOATCOUNTER_MAX_RANGE_DAYS (366)
 *   GOATCOUNTER_PATH_SCAN_CAP (2000 paths looked at to know which are visible; more -> refuse) - GOATCOUNTER_TIMEOUT_SECONDS (20)
 *   GOATCOUNTER_REDACT_EMAILS (1) - GOATCOUNTER_REDACT_PATTERNS (JSON array of regular expressions)
 */
const fetch = require('node-fetch');
const { makeRedactor } = require('./redact');
const { parseHide } = require('./hide');

const MAX_BYTES = 12 * 1024 * 1024;
const fail = (message, code, statusCode) => Object.assign(new Error(message), { code, statusCode });
const bad = (m) => fail(m, 'validation_error', 422);
const arr = (x) => (Array.isArray(x) ? x : []);
const clip = (s, n) => { const t = String(s === undefined || s === null ? '' : s); return t.length > n ? t.slice(0, n) + '...' : t; };
const num = (x, def, min, max) => { const n = Number(x); return Number.isFinite(n) && n >= min && n <= max ? n : def; };
const flag = (x, def) => (x === undefined || x === '' ? def : !/^(0|false|no|off)$/i.test(String(x)));

const PERMS = { 2: 'count', 4: 'export', 8: 'site_read', 16: 'site_create', 32: 'site_update', 64: 'stats' };
const WRITE_BITS = 2 | 4 | 16 | 32;
const STAT_PAGES = ['browsers', 'systems', 'locations', 'languages', 'sizes', 'campaigns', 'toprefs'];
const DAY = 86400000;

const v = {
  int(val, k, min, max) { const n = typeof val === 'string' && /^-?\d{1,15}$/.test(val) ? Number(val) : val; if (!Number.isInteger(n) || n < min || n > max) throw bad(`${k} must be an integer ${min}..${max}`); return n; },
  text(val, k, min, max) { if (typeof val !== 'string' || val.length < min || val.length > max || /[\x00-\x1f\x7f]/.test(val)) throw bad(`${k} must be a string of ${min} to ${max} characters`); return val; }, // eslint-disable-line no-control-regex
  oneOf(val, k, list) { if (!list.includes(val)) throw bad(`${k} must be one of: ${list.join(', ')}`); return val; },
  bool(val, k) { if (typeof val === 'boolean') return val; if (val === 'true') return true; if (val === 'false') return false; throw bad(`${k} must be true or false`); },
  /** an ISO 8601 date (2026-12-01) or date-time; returns a Date */
  date(val, k) {
    if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(val)) throw bad(`${k} must be an ISO 8601 date such as 2026-12-31`);
    const d = new Date(/T/.test(val) && !/(Z|[+-]\d{2}:\d{2})$/.test(val) ? `${val}Z` : val); if (Number.isNaN(d.getTime())) throw bad(`${k} is not a valid date`); return d;
  },
  /** statistic key of /stats/{page}/{id}: the id GoatCounter printed (a browser, system, country code ...) */
  statId(val, k) { if (typeof val !== 'string' || !/^[\p{L}\p{N} ._()+:-]{1,80}$/u.test(val)) throw bad(`${k} must be the id of a row of the statistic (letters, digits, space and . _ ( ) + : -, up to 80 characters)`); return val; },
};

function config(env) {
  let patterns = []; try { const p = JSON.parse(env.GOATCOUNTER_REDACT_PATTERNS || '[]'); if (Array.isArray(p)) patterns = p.slice(0, 20); } catch (_e) { patterns = []; }
  const emails = flag(env.GOATCOUNTER_REDACT_EMAILS, true);
  const text = makeRedactor({ emails, ips: true, patterns });
  const hide = parseHide(env); // throws config_error on a bad rule: the tool call fails closed
  const c = {
    base: String(env.GOATCOUNTER_URL || '').replace(/\/+$/, ''), siteHost: String(env.GOATCOUNTER_SITE_HOST || ''), token: String(env.GOATCOUNTER_API_TOKEN || ''), hide,
    maxEntries: num(env.GOATCOUNTER_MAX_ENTRIES, 100, 1, 200), maxTextChars: num(env.GOATCOUNTER_MAX_TEXT_CHARS, 300, 50, 2000), maxBytes: num(env.GOATCOUNTER_MAX_BYTES, 400000, 1000, 2000000),
    maxRangeDays: num(env.GOATCOUNTER_MAX_RANGE_DAYS, 366, 1, 3660), pathScanCap: num(env.GOATCOUNTER_PATH_SCAN_CAP, 2000, 200, 20000), timeoutSec: num(env.GOATCOUNTER_TIMEOUT_SECONDS, 20, 1, 60),
    redactor: text, redact: text.redact,
  };
  c.text = (s, n) => clip(text.redact(s), n || c.maxTextChars);
  /** a path or a referrer URL: query VALUES are removed (keys kept), long id-like path segments masked, then the text redactor (e-mails, secrets, cards, IPs) */
  c.url = (s, n) => {
    let t = text.redact(String(s === undefined || s === null ? '' : s)); const q = t.indexOf('?'); // redact FIRST (secrets, e-mails, cards, IPs), then drop what is left of the query values
    if (q >= 0) { const tail = t.slice(q + 1).split('#')[0]; const keys = tail.split('&').filter(Boolean).map((p) => `${p.split('=')[0].slice(0, 40)}=[removed]`).slice(0, 12); t = t.slice(0, q) + (keys.length ? `?${keys.join('&')}` : ''); }
    t = t.replace(/\/[A-Za-z0-9_-]{24,}(?=\/|$)/g, '/[id]');
    return clip(t, n || c.maxTextChars);
  };
  return c;
}

const ALLOWED = [/^\/api\/v0\/me$/, /^\/api\/v0\/sites$/, /^\/api\/v0\/sites\/\d{1,10}$/, /^\/api\/v0\/paths$/, /^\/api\/v0\/stats\/total$/, /^\/api\/v0\/stats\/hits$/, /^\/api\/v0\/stats\/hits\/\d{1,10}$/,
  new RegExp(`^/api/v0/stats/(?:${STAT_PAGES.join('|')})$`), new RegExp(`^/api/v0/stats/(?:browsers|systems|locations|languages|sizes)/[^/]{1,120}$`)];
const allowedPath = (p) => ALLOWED.some((re) => re.test(p));
const QUERY_KEYS = new Set(['start', 'end', 'limit', 'offset', 'after', 'daily', 'include_paths']);

function createClient(env = process.env) {
  const cfg = () => config(env);

  async function get(apiPath, query = []) {
    if (!allowedPath(apiPath)) throw fail('internal: path is not on the allow-list', 'internal_error', 500);
    for (const [k] of query) if (!QUERY_KEYS.has(k)) throw fail('internal: query key is not on the allow-list', 'internal_error', 500);
    const c = cfg();
    if (!c.base) throw fail('GOATCOUNTER_URL is not configured', 'config_error', 500);
    if (!c.token) throw fail('GOATCOUNTER_API_TOKEN is not configured', 'config_error', 500);
    if (c.siteHost && !/^[A-Za-z0-9.-]{1,253}(?::\d{1,5})?$/.test(c.siteHost)) throw fail('GOATCOUNTER_SITE_HOST is not a host name', 'config_error', 500);
    let baseUrl; try { baseUrl = new URL(c.base); } catch (_e) { throw fail('GOATCOUNTER_URL is not a valid URL', 'config_error', 500); }
    if (!/^https?:$/.test(baseUrl.protocol) || baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) throw fail('GOATCOUNTER_URL must be a plain http(s) URL without credentials', 'config_error', 500);
    const qs = query.map(([k, val]) => `${encodeURIComponent(k)}=${encodeURIComponent(val)}`).join('&');
    const parsed = new URL(`${c.base}${apiPath}${qs ? `?${qs}` : ''}`);
    if (parsed.pathname !== baseUrl.pathname.replace(/\/+$/, '') + apiPath || parsed.origin !== baseUrl.origin) throw bad('refused: the request path would leave the intended API endpoint');
    const headers = { Accept: 'application/json', Authorization: `Bearer ${c.token}` }; if (c.siteHost) headers.Host = c.siteHost;
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), c.timeoutSec * 1000);
    let res;
    try { res = await fetch(parsed.toString(), { method: 'GET', redirect: 'manual', signal: ctl.signal, headers }); } catch (e) { clearTimeout(timer); throw fail(`GoatCounter is not reachable: ${e.name === 'AbortError' ? 'timeout' : 'connection failed'}`, 'upstream_unreachable', 502); }
    try {
      if ([301, 302, 303, 307, 308].includes(res.status)) throw fail(`GoatCounter answered a redirect (${res.status})`, 'goatcounter_error', 502);
      const chunks = []; let n = 0; let over = false;
      await new Promise((resolve, reject) => {
        res.body.on('data', (d) => { if (over) return; if (n + d.length > MAX_BYTES) { over = true; res.body.destroy(); reject(fail(`GoatCounter answer is larger than ${MAX_BYTES} bytes: ask for less`, 'too_large', 413)); return; } n += d.length; chunks.push(d); });
        res.body.on('end', resolve); res.body.on('close', resolve); res.body.on('error', (e) => (over ? resolve() : reject(e)));
      });
      const text = Buffer.concat(chunks).toString('utf8');
      if (res.status === 401) throw fail('GoatCounter refused the API token (401): it is wrong, revoked or not valid for this site', 'upstream_auth_error', 502);
      if (res.status === 403) throw fail('GoatCounter refused the request (403): the API token lacks the permission', 'upstream_auth_error', 502);
      if (res.status === 404) return { notFound: true };
      if (res.status === 400 || res.status === 422) throw bad('GoatCounter refused the request (bad parameters)'); // its message is not echoed: it can quote the request
      if (res.status === 429) throw fail('GoatCounter is rate limiting this client (429)', 'upstream_rate_limited', 429);
      if (res.status !== 200) throw fail(`GoatCounter answered HTTP ${res.status}`, 'goatcounter_error', 502);
      let json; try { json = JSON.parse(text); } catch (_e) { json = null; }
      if (json === null || typeof json !== 'object') throw fail('GoatCounter answered with a non-JSON body', 'goatcounter_error', 502);
      return json;
    } catch (e) { if (e.code) throw e; throw fail('GoatCounter answer could not be read', 'goatcounter_error', 502); } finally { clearTimeout(timer); }
  }

  /** the token's own permissions; a token that can write refuses everything (the sidecar is read-only: it must never hold more than it needs) */
  let meCache = null;
  async function me() {
    if (meCache && Date.now() - meCache.at < 30000) return meCache.v;
    const j = await get('/api/v0/me'); const t = j.token || {}; const bits = Number(t.permissions) || 0;
    const names = Object.entries(PERMS).filter(([b]) => bits & Number(b)).map(([, n]) => n);
    const out = { token_name: clip(t.name, 80), permissions: names, writes: (bits & WRITE_BITS) !== 0, all_sites: arr(t.sites).includes(-1), site_count: arr(t.sites).length, can_stats: (bits & 64) !== 0, can_sites: (bits & 8) !== 0 };
    meCache = { at: Date.now(), v: out }; return out;
  }
  async function guard() {
    const m = await me();
    if (m.writes) throw fail(`the GoatCounter API token has permissions beyond reading (${m.permissions.filter((p) => ['count', 'export', 'site_create', 'site_update'].includes(p)).join(', ')}): create a token with only "Read statistics" and "Read sites"`, 'config_error', 500);
    if (!m.can_stats) throw fail('the GoatCounter API token lacks "Read statistics"', 'config_error', 500);
    return m;
  }

  /** every path of the site that is NOT hidden: [{id, path, title, event}]. Refuses (fail closed) when there are more paths than the scan cap. */
  async function visiblePaths() {
    const c = cfg(); await guard(); const out = []; let after = null; let scanned = 0;
    for (let i = 0; i < 200; i++) {
      const j = await get('/api/v0/paths', [['limit', '200'], ...(after ? [['after', String(after)]] : [])]);
      const list = arr(j.paths); scanned += list.length;
      for (const p of list) if (p && Number.isInteger(p.id) && typeof p.path === 'string' && !c.hide.pathHidden(p.path)) out.push({ id: p.id, path: p.path, title: typeof p.title === 'string' ? p.title : '', event: !!p.event });
      if (!j.more || !list.length) break; after = list[list.length - 1].id;
      if (scanned >= c.pathScanCap) throw fail(`the site has more than ${c.pathScanCap} paths: GoatCounter statistics cannot be filtered by the hide-list; raise GOATCOUNTER_PATH_SCAN_CAP or narrow the site`, 'too_many_paths', 422);
    }
    return out;
  }

  /** the include_paths query pair for a statistic: null = no hide rules (everything visible), 'empty' = nothing visible (answer empty, do not call), else the pair */
  async function scope() {
    const c = cfg(); await guard();
    if (!c.hide.count) return { pair: null, ids: null, empty: false };
    const vis = await visiblePaths(); if (!vis.length) return { pair: null, ids: [], empty: true };
    return { pair: ['include_paths', vis.map((p) => p.id).join(',')], ids: vis.map((p) => p.id), empty: false, visible: vis };
  }

  return { cfg, get, me, guard, visiblePaths, scope };
}

module.exports = { createClient, v, fail, bad, clip, arr, num, config, allowedPath, ALLOWED, QUERY_KEYS, STAT_PAGES, PERMS, DAY };
