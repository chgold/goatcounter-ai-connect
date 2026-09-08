const express = require('express');
const fetch = require('node-fetch');

/**
 * GoatCounter sidecar over its REST API. Verified gotchas from
 * goatcounter.com/api.json + source:
 *  - AUTH: Authorization: Bearer <token> (token from Settings). Base path /api/v0/.
 *  - PER-SITE base URL: each site has its own host (https://CODE.goatcounter.com or
 *    a self-hosted vhost); a token only works against its own site's base URL.
 *  - Token PERMISSIONS are bitflags: count(2), export(4), site-read(8), stats(64).
 *    A count-only token gets 403 on stats endpoints, and vice-versa. /me works with
 *    any valid token.
 *  - Referrers endpoint is /stats/toprefs (NOT /stats/referrers).
 *  - count ingest: hits without no_sessions:true AND without user_agent+ip or
 *    session are rejected 400 — we default no_sessions:true for safety.
 *  - start/end are ISO 8601 / RFC 3339 strings (no relative strings).
 *
 * Env:
 *   GOATCOUNTER_BASE_URL   e.g. https://mycode.goatcounter.com
 *   GOATCOUNTER_TOKEN
 */
function baseUrl() {
  const u = process.env.GOATCOUNTER_BASE_URL;
  if (!u) throw new Error('GOATCOUNTER_BASE_URL not set');
  return u.replace(/\/$/, '');
}
function authHeader() {
  const t = process.env.GOATCOUNTER_TOKEN;
  if (!t) throw new Error('GOATCOUNTER_TOKEN not set');
  return `Bearer ${t}`;
}

async function gc(path, { method = 'GET', body, query } = {}) {
  const headers = { Accept: 'application/json', Authorization: authHeader() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const qs = query ? '?' + new URLSearchParams(
    Object.entries(query).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])
  ).toString() : '';
  const res = await fetch(`${baseUrl()}/api/v0${path}${qs}`, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(text ? text.slice(0, 300) : `GoatCounter ${res.status}`);
    err.statusCode = res.status; err.code = 'goatcounter_error';
    throw err;
  }
  if (!text) return { ok: true };
  try { return JSON.parse(text); } catch (_e) { return { raw: text }; }
}

const tools = [
  {
    name: 'goatcounter.getMe',
    description: 'Get the current token + user info (works with any valid token).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: () => gc('/me'),
  },
  {
    name: 'goatcounter.listSites',
    description: 'List the current site + its sub-sites (needs a site-read token).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: () => gc('/sites'),
  },
  {
    name: 'goatcounter.getSite',
    description: 'Get one site by id (needs a site-read token).',
    input_schema: { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } },
    required_scope: 'read',
    handler: (p) => gc(`/sites/${encodeURIComponent(p.id)}`),
  },
  {
    name: 'goatcounter.countPageview',
    description: 'Record pageviews. hits is an array of {path,title,event,ref,...}; path is required. no_sessions defaults true.',
    input_schema: { type: 'object', required: ['hits'], properties: { hits: { type: 'array' }, no_sessions: { type: 'boolean' }, filter: { type: 'array' } } },
    required_scope: 'write',
    handler: (p) => gc('/count', { method: 'POST', body: { no_sessions: p.no_sessions !== false, filter: p.filter, hits: p.hits } }),
  },
  {
    name: 'goatcounter.listPaths',
    description: 'List tracked paths (registry, no stats). Pagination via after (path id) + limit.',
    input_schema: { type: 'object', properties: { limit: { type: 'integer' }, after: { type: 'integer' } } },
    required_scope: 'read',
    handler: (p) => gc('/paths', { query: { limit: p.limit, after: p.after } }),
  },
  {
    name: 'goatcounter.getHits',
    description: 'Get per-path hit stats. Optional start/end (ISO), limit (1-100), group (hour|day|week|month).',
    input_schema: { type: 'object', properties: { start: { type: 'string' }, end: { type: 'string' }, limit: { type: 'integer' }, group: { type: 'string' } } },
    required_scope: 'read',
    handler: (p) => gc('/stats/hits', { query: { start: p.start, end: p.end, limit: p.limit, group: p.group } }),
  },
  {
    name: 'goatcounter.getPathRefs',
    description: 'Get referrers for a specific path id. Optional start/end/limit/offset.',
    input_schema: { type: 'object', required: ['path_id'], properties: { path_id: { type: 'integer' }, start: { type: 'string' }, end: { type: 'string' }, limit: { type: 'integer' }, offset: { type: 'integer' } } },
    required_scope: 'read',
    handler: (p) => gc(`/stats/hits/${encodeURIComponent(p.path_id)}`, { query: { start: p.start, end: p.end, limit: p.limit, offset: p.offset } }),
  },
  {
    name: 'goatcounter.getTotal',
    description: 'Get total pageview counts. Optional start/end (ISO).',
    input_schema: { type: 'object', properties: { start: { type: 'string' }, end: { type: 'string' } } },
    required_scope: 'read',
    handler: (p) => gc('/stats/total', { query: { start: p.start, end: p.end } }),
  },
  {
    name: 'goatcounter.getBrowserStats',
    description: 'Get browser breakdown. Optional start/end/limit/offset.',
    input_schema: { type: 'object', properties: { start: { type: 'string' }, end: { type: 'string' }, limit: { type: 'integer' }, offset: { type: 'integer' } } },
    required_scope: 'read',
    handler: (p) => gc('/stats/browsers', { query: { start: p.start, end: p.end, limit: p.limit, offset: p.offset } }),
  },
  {
    name: 'goatcounter.getSystemStats',
    description: 'Get operating-system breakdown. Optional start/end/limit/offset.',
    input_schema: { type: 'object', properties: { start: { type: 'string' }, end: { type: 'string' }, limit: { type: 'integer' }, offset: { type: 'integer' } } },
    required_scope: 'read',
    handler: (p) => gc('/stats/systems', { query: { start: p.start, end: p.end, limit: p.limit, offset: p.offset } }),
  },
  {
    name: 'goatcounter.getLocationStats',
    description: 'Get location (country) breakdown. Optional start/end/limit/offset.',
    input_schema: { type: 'object', properties: { start: { type: 'string' }, end: { type: 'string' }, limit: { type: 'integer' }, offset: { type: 'integer' } } },
    required_scope: 'read',
    handler: (p) => gc('/stats/locations', { query: { start: p.start, end: p.end, limit: p.limit, offset: p.offset } }),
  },
  {
    name: 'goatcounter.getTopRefs',
    description: 'Get top referrers (the endpoint is /stats/toprefs). Optional start/end/limit/offset.',
    input_schema: { type: 'object', properties: { start: { type: 'string' }, end: { type: 'string' }, limit: { type: 'integer' }, offset: { type: 'integer' } } },
    required_scope: 'read',
    handler: (p) => gc('/stats/toprefs', { query: { start: p.start, end: p.end, limit: p.limit, offset: p.offset } }),
  },
];

function loadPro() {
  try {
    const Pro = require('goatcounter-ai-connect-pro');
    return typeof Pro === 'function' ? Pro({ gc }) : (Array.isArray(Pro) ? Pro : []);
  } catch (_e) { return []; }
}

function buildManifest(all) {
  return {
    protocol: 'servio/1.0',
    plugin: { slug: 'goatcounter-ai-connect', name: 'GoatCounter AI Connect', version: require('../package.json').version },
    tools: all.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema, required_scope: t.required_scope })),
  };
}

function createApp() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  const all = [...tools, ...loadPro()];
  const byName = Object.fromEntries(all.map((t) => [t.name, t]));
  app.get('/api/aiconnect-manifest', (req, res) => res.json(buildManifest(all)));
  app.post('/api/aiconnect-tools/:name', async (req, res) => {
    const t = byName[req.params.name];
    if (!t) return res.status(404).json({ success: false, code: 'not_found', error: 'Tool not found' });
    try { res.json({ success: true, data: await t.handler(req.body || {}) }); }
    catch (err) { res.status(err.statusCode || 500).json({ success: false, code: err.code || 'error', error: err.message }); }
  });
  app.get('/health', (req, res) => res.json({ ok: true, tools: all.length }));
  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3253);
  createApp().listen(port, '0.0.0.0', () => console.log(`GoatCounter AI Connect on ${port}`));
}

module.exports = { createApp, gc, tools };
