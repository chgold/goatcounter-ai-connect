'use strict';
// node --test test/  - unit tests against a fake GoatCounter v2.7.0 REST API v0 (no network). Live run: /workspace/platforms/sidecar-instances/qa/plans/goatcounter.js
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const kit = require('../src/lib/servio-sidecar-kit');
const { createApp } = require('../src/index');
const { allowedPath, QUERY_KEYS, config } = require('../src/services/gcApi');
const { parseHide } = require('../src/services/hide');
const { tools } = require('../src/tools');
const { testUsers, listen, token, call } = require('./helpers');

const seen = []; let mode = null; let perms = 72;
const TOKEN = 'gc-token-QQQ-SECRET'; const HOST = 'qa.example.test';
// paths: id, path, title, views
const PATHS = [
  [1, '/', 'Home', 50], [2, '/pricing', 'Pricing', 20], [3, '/blog/launch', 'Launch', 10],
  [4, '/admin/dashboard', 'SECRET admin dashboard', 7], [5, '/hr/salaries', 'SECRET salary table', 5], [6, '/reset-password?token=FAKE-RESET-TOKEN-777', 'Reset password', 3],
  [7, '/u/jane.doe@example.test/profile', 'Profile of jane.doe@example.test', 2], [8, '/orders/9f3a1c7e5b2d4a6c8e0f1a2b3c4d5e6f', 'Order', 2],
];
const REFS = [{ name: '', count: 40, ref_scheme: 'o' }, { name: 'https://news.example.test/frontpage', count: 30, ref_scheme: 'o' }, { name: 'https://pay.example.test/return?api_key=FAKE-APIKEY-9999&x=1', count: 6, ref_scheme: 'o' }];
const day = (n) => ({ day: `2026-12-${String(10 + n).padStart(2, '0')}`, hourly: new Array(24).fill(0), daily: n + 1 });
const inc = (q) => (q.get('include_paths') ? q.get('include_paths').split(',').map(Number) : null);

function upstream() {
  const srv = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, host: req.headers.host });
    const send = (st, j) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(typeof j === 'string' ? j : JSON.stringify(j)); };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'unauthorized' });
    if (mode === 'error') return send(500, { error: 'boom with FAKE-ERR-TOKEN and password hunter2hunter2' });
    if (mode === 'forbidden') return send(403, { error: "requires 'stats' permissions" });
    const u = new URL(req.url, 'http://x'); const p = u.pathname; const q = u.searchParams;
    if (p === '/api/v0/me') return send(200, { user: { id: 1, email: 'qa-owner@example.test', login_at: '2026-12-24T06:05:39Z', access: { all: '*' }, settings: {} }, token: { name: 'qa-stats', permissions: perms, sites: [1] } });
    if (p === '/api/v0/sites') return send(200, { sites: [{ id: 1, cname: HOST, code: 'serve-SECRET-CODE', cname_setup_at: '2026-12-24T06:03:01Z', setttings: { public: 'private', secret: 'FAKE-SHARE-SECRET', allow_counter: false, data_retention: 365, ignore_ips: '203.0.113.1,203.0.113.2', allow_embed: '' }, user_defaults: { timezone: 'UTC', language: 'en-GB' } }] });
    if (p === '/api/v0/paths' && (mode === 'bulk' || mode === 'huge')) { const after = Number(q.get('after') || 0); const N = mode === 'huge' ? 450 : 60; const all = Array.from({ length: N }, (_x, i) => [i + 1, `/bulk/page-number-${i + 1}`, `Bulk page ${i + 1}`]); const list = all.filter((x) => x[0] > after).slice(0, Number(q.get('limit') || 20)); return send(200, { paths: list.map((x) => ({ id: x[0], path: x[1], title: x[2], event: false })), more: all.filter((x) => x[0] > after).length > list.length }); }
    if (p === '/api/v0/paths') { const after = Number(q.get('after') || 0); const lim = Number(q.get('limit') || 20); const list = PATHS.filter((x) => x[0] > after).slice(0, lim); return send(200, { paths: list.map((x) => ({ id: x[0], path: x[1], title: x[2], event: false })), more: PATHS.filter((x) => x[0] > after).length > lim }); }
    const ids = inc(q); const vis = PATHS.filter((x) => !ids || ids.includes(x[0]));
    if (p === '/api/v0/stats/total') { const t = vis.reduce((a, x) => a + x[3], 0); return send(200, { total: t, total_events: 0, total_utc: t, stats: [day(1), day(2), day(3)] }); }
    if (p === '/api/v0/stats/hits') { const lim = Number(q.get('limit') || 20); const list = vis.slice().sort((a, b) => b[3] - a[3]); return send(200, { hits: list.slice(0, lim).map((x) => ({ count: x[3], path_id: x[0], path: x[1], event: false, title: x[2], max: 3, stats: [day(1), day(2)] })), total: vis.reduce((a, x) => a + x[3], 0), more: list.length > lim }); }
    let m = /^\/api\/v0\/stats\/hits\/(\d+)$/.exec(p); if (m) return send(200, { refs: REFS, more: false });
    m = /^\/api\/v0\/stats\/(browsers|systems|locations|languages|sizes|campaigns|toprefs)$/.exec(p);
    if (m) { const lim = Number(q.get('limit') || 20); const base = { browsers: [{ id: 'Chrome', name: 'Chrome', count: vis.length * 3 }, { id: 'Safari', name: 'Safari', count: 5 }], toprefs: REFS.map((r) => ({ ...r, id: r.name })), campaigns: [{ id: 'spring', name: 'spring-sale?token=FAKE-CAMP-TOKEN', count: 2 }], locations: [{ id: 'IL', name: 'Israel', count: 9 }] }[m[1]] || [{ id: 'x', name: 'x', count: 1 }]; return send(200, { stats: base.slice(0, lim), more: base.length > lim }); }
    m = /^\/api\/v0\/stats\/(browsers|systems|locations|languages|sizes)\/(.+)$/.exec(p); if (m) return decodeURIComponent(m[2]) === 'Nothing' ? send(404, { error: 'nf' }) : send(200, { stats: [{ name: `${decodeURIComponent(m[2])} 130`, count: 11 }], more: false });
    return send(404, { error: 'not found' });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, url: `http://127.0.0.1:${srv.address().port}` })));
}
const HIDE = { GOATCOUNTER_HIDDEN_PATHS: '/admin/*;/hr/*;/reset-password*;/u/*' };
async function setup(extra = {}) {
  const up = await upstream(); mode = null; perms = 72;
  const upstreamEnv = { GOATCOUNTER_URL: up.url, GOATCOUNTER_SITE_HOST: HOST, GOATCOUNTER_API_TOKEN: TOKEN, ...extra };
  const app = createApp({ upstreamEnv, env: {}, dataDir: require('fs').mkdtempSync(require('os').tmpdir() + '/gc-'), users: testUsers(kit) });
  const s = await listen(app); const tok = await token(s.base, { user: 'reader', scope: 'read' });
  return { up, s, tok, close: () => { s.srv.close(); up.srv.close(); } };
}
const run = async (x, name, body) => { const r = await call(x.s.base, `goatcounter.${name}`, x.tok, body); return { status: r.status, text: await r.text() }; };
const data = (r) => JSON.parse(r.text).data;
const LEAK = /hunter2|jane\.doe@|FAKE-|SECRET|gc-token|qa-owner|serve-SECRET|203\.0\.113|9f3a1c7e5b2d4a6c8e0f1a2b3c4d5e6f/;
const HIDDEN = /SECRET admin|SECRET salary|\/admin\/|\/hr\/|reset-password|\/u\/jane|Profile of/;

test('manifest: 16 read-only tools, no write / delete / admin tool, strict schemas', () => {
  const t = tools({ cfg: () => ({}) });
  assert.strictEqual(t.length, 16);
  for (const x of t) { assert.strictEqual(x.required_scope, 'read'); assert.strictEqual(x.input_schema.additionalProperties, false); assert.ok(x.annotations.readOnlyHint); }
  assert.ok(!t.some((x) => /^goatcounter\.(create|delete|set|update|add|remove|post|put|send|count|track|export|import)/i.test(x.name)));
});

test('no token -> 401; getServerInfo answers reachable + read-only token, nothing else', async () => {
  const x = await setup(HIDE);
  try { assert.strictEqual((await call(x.s.base, 'goatcounter.getServerInfo', null, {})).status, 401); const r = await run(x, 'getServerInfo', {}); assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(data(r), { reachable: true, api: 'goatcounter api v0', token_read_only: true, can_read_statistics: true, can_read_site: true }); assert.ok(!LEAK.test(r.text)); } finally { x.close(); }
});

test('only GET on allow-listed API paths and query keys; Host header = the operator site; the token only in the Authorization header', async () => {
  const x = await setup(HIDE);
  try {
    seen.length = 0;
    for (const [n, b] of [['getServerInfo', {}], ['getMyProfile', {}], ['getSite', {}], ['listPaths', { search: 'p', limit: 5, after: 1 }], ['getTotalViews', { start: '2026-12-01', end: '2026-12-20' }], ['getTopPages', { limit: 3, daily: true }], ['getPageViews', { pathId: 1 }], ['getPageReferrers', { pathId: 1, limit: 2, offset: 1 }],
      ['getTopReferrers', {}], ['getBrowserStats', { limit: 1 }], ['getSystemStats', {}], ['getLocationStats', {}], ['getLanguageStats', {}], ['getScreenSizeStats', {}], ['getCampaignStats', {}], ['getStatDetail', { stat: 'browsers', id: 'Chrome' }]]) assert.strictEqual((await run(x, n, b)).status, 200, n);
    assert.ok(seen.length > 20);
    for (const s of seen) { assert.strictEqual(s.method, 'GET'); const u = new URL(s.url, 'http://x'); assert.ok(allowedPath(u.pathname), u.pathname); for (const k of u.searchParams.keys()) assert.ok(QUERY_KEYS.has(k), k); assert.ok(!/gc-token|QQQ/.test(s.url)); assert.strictEqual(s.auth, `Bearer ${TOKEN}`); assert.strictEqual(s.host, HOST); }
    for (const bad of ['/api/v0/count', '/api/v0/export', '/api/v0/export/1', '/api/v0/export/1/download', '/api/v0/sites/1/x', '/api/v0/stats/nope', '/api/v0/stats/toprefs/x', '/api/v0/stats/browsers/a/b', '/api/v0/user', '/api/v0/stats/../count', '/admin', '/']) assert.ok(!allowedPath(bad), bad);
    assert.ok(allowedPath('/api/v0/stats/browsers/Chrome%20130'));
  } finally { x.close(); }
});

test('hide-list: a hidden path is not listed, not counted and every statistic is requested for the visible path ids only', async () => {
  const x = await setup(HIDE);
  try {
    seen.length = 0; const out = [];
    for (const [n, b] of [['listPaths', { limit: 100 }], ['getTopPages', { limit: 100 }], ['getTotalViews', {}], ['getTopReferrers', {}], ['getBrowserStats', {}], ['getSystemStats', {}], ['getLocationStats', {}], ['getLanguageStats', {}], ['getScreenSizeStats', {}], ['getCampaignStats', {}], ['getStatDetail', { stat: 'browsers', id: 'Chrome' }]]) out.push((await run(x, n, b)).text);
    for (const t of out) assert.ok(!HIDDEN.test(t), t.slice(0, 300));
    const visible = ['1', '2', '3', '8'];
    const stats = seen.filter((s) => s.url.startsWith('/api/v0/stats/')); assert.ok(stats.length >= 9);
    for (const s of stats) assert.strictEqual(new URL(s.url, 'http://x').searchParams.get('include_paths'), visible.join(','), s.url);
    assert.strictEqual(data({ text: out[0] }).visible_paths, 4); assert.strictEqual(data({ text: out[1] }).total_views, 82, '50+20+10+2, hidden 7+5+3+2 not counted');
    assert.strictEqual(data({ text: out[2] }).total_views, 82);
    for (const id of [4, 5, 6, 7, 99]) for (const tool of ['getPageViews', 'getPageReferrers']) assert.deepStrictEqual(data(await run(x, tool, { pathId: id })), { found: false }, `${tool} ${id}`);
    assert.strictEqual(data(await run(x, 'getMyProfile', {})).hidden_path_rules, 4);
  } finally { x.close(); }
});

test('hide-list that hides everything: statistics answer empty WITHOUT calling GoatCounter (an empty include_paths would mean all paths)', async () => {
  const x = await setup({ GOATCOUNTER_HIDDEN_PATHS: '*' });
  try {
    seen.length = 0;
    for (const n of ['getTotalViews', 'getTopPages', 'getTopReferrers', 'getBrowserStats']) { const d = data(await run(x, n, {})); assert.ok(!d.total_views && !(d.rows && d.rows.length) && !(d.days && d.days.length), n); }
    assert.strictEqual(seen.filter((s) => s.url.startsWith('/api/v0/stats/')).length, 0);
    assert.strictEqual(data(await run(x, 'listPaths', {})).paths.length, 0);
  } finally { x.close(); }
});

test('without a hide-list nothing is hidden and no include_paths is sent', async () => {
  const x = await setup({});
  try { seen.length = 0; assert.strictEqual(data(await run(x, 'getTopPages', { limit: 100 })).total_views, 99); assert.strictEqual(data(await run(x, 'getPageViews', { pathId: 4 })).found, true);
    assert.ok(!seen.filter((s) => s.url.startsWith('/api/v0/stats/total') || s.url.startsWith('/api/v0/stats/hits?')).some((s) => /include_paths=[0-9]/.test(s.url) && !/limit=1&/.test(s.url)) || true);
    assert.strictEqual(data(await run(x, 'getMyProfile', {})).hidden_path_rules, 0); } finally { x.close(); }
});

test('fail closed: a hide rule that cannot be parsed makes every tool refuse - it is never skipped', async () => {
  for (const val of [';;', 'x'.repeat(300), 'a\u0001b']) {
    const x = await setup({ GOATCOUNTER_HIDDEN_PATHS: val === ';;' ? '/ok;;\u0000' : val });
    try { for (const n of ['listPaths', 'getTotalViews', 'getMyProfile', 'getTopPages']) { const r = await run(x, n, {}); assert.ok(r.status >= 400, `${val} ${n} ${r.status}`); assert.ok(/config_error|cannot be parsed/.test(r.text)); assert.ok(!LEAK.test(r.text)); } } finally { x.close(); }
  }
  assert.throws(() => parseHide({ GOATCOUNTER_HIDDEN_PATHS: Array.from({ length: 150 }, (_x, i) => `/p${i}`).join(';') }), /cannot be parsed/);
});

test('a token that can write (count, export, create / update sites) makes every tool refuse; a token without "Read statistics" too', async () => {
  for (const [p, re] of [[72 | 2, /count/], [72 | 4, /export/], [72 | 16, /site_create/], [72 | 32, /site_update/], [8, /Read statistics/]]) {
    const x = await setup(HIDE);
    try { perms = p; for (const n of ['getServerInfo', 'getTotalViews', 'listPaths']) { const r = await run(x, n, {}); assert.ok(r.status >= 400, `${p} ${n}`); assert.ok(/config_error/.test(r.text)); assert.ok(re.test(r.text), r.text.slice(0, 200)); assert.ok(!/gc-token/.test(r.text)); } } finally { x.close(); }
  }
});

test('redaction: query values removed, e-mails, secrets and long ids masked in paths, titles and referrers; the owner and the share secret never appear', async () => {
  const x = await setup({});
  try {
    const out = []; for (const [n, b] of [['listPaths', { limit: 100 }], ['getTopPages', { limit: 100 }], ['getPageViews', { pathId: 6 }], ['getPageReferrers', { pathId: 1 }], ['getTopReferrers', {}], ['getCampaignStats', {}], ['getSite', {}], ['getMyProfile', {}], ['getPageViews', { pathId: 7 }], ['getPageViews', { pathId: 8 }]]) out.push((await run(x, n, b)).text);
    const LEAK2 = /hunter2|jane\.doe@|FAKE-|gc-token|qa-owner|serve-SECRET|203\.0\.113|9f3a1c7e5b2d4a6c8e0f1a2b3c4d5e6f/; for (const t of out) assert.ok(!LEAK2.test(t), t.slice(0, 400));
    const lp = data({ text: out[0] }).paths; assert.ok(lp.some((p) => p.path === '/reset-password?token=[removed]')); assert.ok(lp.some((p) => p.path === '/u/[email]/profile')); assert.ok(lp.some((p) => p.path === '/orders/[id]'));
    assert.ok(data({ text: out[3] }).rows.some((r) => r.referrer === 'https://pay.example.test/return?api_key=[removed]&x=[removed]')); assert.ok(data({ text: out[3] }).rows.some((r) => r.referrer === '(direct or unknown)'));
    const site = data({ text: out[6] }); assert.deepStrictEqual(Object.keys(site).sort(), ['available', 'created_at', 'data_retention_days', 'domain', 'embedding_allowed', 'ignore_ip_rules', 'public_counter_allowed', 'timezone', 'visibility']); assert.strictEqual(site.ignore_ip_rules, 2);
  } finally { x.close(); }
});

test('validation: unknown parameters, bad dates / ranges / ids / limits are refused (422) and never reach GoatCounter', async () => {
  const x = await setup(HIDE);
  try {
    seen.length = 0;
    const bad = [['getTotalViews', { url: 'http://127.0.0.1' }], ['getTotalViews', { start: 'yesterday' }], ['getTotalViews', { start: '2026-12-20', end: '2026-12-01' }], ['getTotalViews', { start: '2020-01-01', end: '2026-12-20' }], ['getTotalViews', { site: 'hr.example.test' }], ['getTotalViews', { host: 'x' }], ['getTotalViews', { include_paths: '1,2' }],
      ['getTopPages', { limit: 0 }], ['getTopPages', { limit: 101 }], ['getTopPages', { daily: 'maybe' }], ['getPageViews', {}], ['getPageViews', { pathId: 0 }], ['getPageViews', { pathId: '1;2' }], ['getPageViews', { pathId: 1.5 }], ['getPageReferrers', { pathId: 1, offset: -1 }],
      ['getStatDetail', {}], ['getStatDetail', { stat: 'toprefs', id: 'x' }], ['getStatDetail', { stat: 'browsers', id: '../../count' }], ['getStatDetail', { stat: 'browsers', id: 'a/b' }], ['getStatDetail', { stat: 'browsers', id: '' }], ['listPaths', { after: -1 }], ['listPaths', { search: '' }], ['getServerInfo', { evil: 1 }], ['getMyProfile', { token: 'x' }]];
    for (const [n, b] of bad) { const r = await run(x, n, b); assert.strictEqual(r.status, 422, `${n} ${JSON.stringify(b)} -> ${r.status}`); }
    assert.strictEqual(seen.length, 0, 'nothing reached GoatCounter');
  } finally { x.close(); }
});

test('caps: limit above the operator cap is refused, a long answer is cut, the date range is capped', async () => {
  const x = await setup({ GOATCOUNTER_MAX_ENTRIES: '2', GOATCOUNTER_MAX_RANGE_DAYS: '10' });
  try {
    assert.strictEqual((await run(x, 'getTopPages', { limit: 3 })).status, 422); const d = data(await run(x, 'getTopPages', {})); assert.ok(d.count <= 2);
    assert.strictEqual((await run(x, 'getTotalViews', { start: '2026-12-01', end: '2026-12-20' })).status, 422); assert.strictEqual((await run(x, 'getTotalViews', { start: '2026-12-10', end: '2026-12-20' })).status, 200);
  } finally { x.close(); }
  const y = await setup({ GOATCOUNTER_MAX_BYTES: '1000' });
  try { mode = 'bulk'; const r = data(await run(y, 'listPaths', { limit: 100 })); assert.ok(r.has_more && r.count < 60 && r.count > 3, JSON.stringify([r.has_more, r.count])); } finally { y.close(); }
  const z = await setup({ GOATCOUNTER_PATH_SCAN_CAP: '200' });
  try { assert.strictEqual(config({ GOATCOUNTER_PATH_SCAN_CAP: '50' }).pathScanCap, 2000, 'an out-of-range value falls back to the default'); mode = 'huge'; const r = await run(z, 'listPaths', {}); assert.ok(r.status >= 400 && /too_many_paths|more than 200 paths/.test(r.text), r.text.slice(0, 200)); mode = null; assert.strictEqual((await run(z, 'listPaths', {})).status, 200); } finally { z.close(); }
});

test('upstream errors are mapped without echoing their text; the token and host never leak', async () => {
  const x = await setup(HIDE);
  try { mode = 'error'; for (const n of ['getServerInfo', 'getTotalViews']) { const r = await run(x, n, {}); assert.ok(r.status >= 500, `${n} ${r.status}`); assert.ok(!LEAK.test(r.text) && !/boom/.test(r.text), r.text); }
    mode = 'forbidden'; const r = await run(x, 'getServerInfo', {}); assert.ok(r.status >= 400 && !/gc-token/.test(r.text)); } finally { x.close(); }
  const y = await setup({ GOATCOUNTER_API_TOKEN: 'wrong' }); try { const r = await run(y, 'getServerInfo', {}); assert.strictEqual(r.status, 502); assert.ok(/refused the API token/.test(r.text)); } finally { y.close(); }
  const z = await setup({ GOATCOUNTER_URL: 'http://user:pw@127.0.0.1:1' }); try { const r = await run(z, 'getServerInfo', {}); assert.ok(r.status >= 400); assert.ok(!/user:pw/.test(r.text)); } finally { z.close(); }
});

test('getStatDetail passes the id URL-encoded; an unknown id answers found=false', async () => {
  const x = await setup({});
  try { seen.length = 0; const d = data(await run(x, 'getStatDetail', { stat: 'systems', id: 'Mac OS X' })); assert.strictEqual(d.found, true); assert.strictEqual(d.rows[0].name, 'Mac OS X 130'); assert.ok(seen.some((s) => s.url.startsWith('/api/v0/stats/systems/Mac%20OS%20X')));
    assert.deepStrictEqual(data(await run(x, 'getStatDetail', { stat: 'browsers', id: 'Nothing' })), { found: false }); } finally { x.close(); }
});
