'use strict';
/**
 * GoatCounter AI Connect - Servio sidecar for GoatCounter (privacy-friendly web analytics), over the GoatCounter REST API v0 with a read-only API token.
 *
 * 2.0.0 replaces 1.0.0 (Deep Research v1, 2026-12-24). 1.0.0 had no tests, no inbound auth, a countPageview tool that WROTE pageviews, and returned raw paths, referrers and the owner's account data; 2.0.0:
 *   - inbound: OAuth 2 + PKCE, scope check, per-user rate limit, 127.0.0.1 bind (servio-sidecar-kit 1.2.0, vendored in src/lib);
 *   - upstream: src/services/gcApi.js - GET only, an allow-list of API paths (me, sites, paths, stats/*), the site fixed by the operator (Host header), a token that can write makes every tool refuse, an operator hide-list of paths
 *     (every statistic is requested for the visible paths only), redaction of paths / titles / referrers, caps;
 *   - core = 16 READ tools (src/tools.js). GoatCounter's write API (count, export, sites) is not exposed; a Pro package is not planned.
 * Run: GOATCOUNTER_URL=http://127.0.0.1:3950 GOATCOUNTER_SITE_HOST=stats.example.com GOATCOUNTER_API_TOKEN=... [GOATCOUNTER_HIDDEN_PATHS='/admin/*;/hr/*']
 *      SERVIO_PUBLIC_URL=https://... SERVIO_USERS_FILE=... node src/index.js   (listens on 127.0.0.1:${PORT:-3495})
 */
const express = require('express');
const { createServio, listen } = require('./lib/servio-sidecar-kit');
const { createClient } = require('./services/gcApi');
const { tools } = require('./tools');

const PORT = 3495;

function createApp(opts = {}) {
  const api = opts.api || createClient(opts.upstreamEnv || process.env);
  const servio = createServio({
    slug: 'goatcounter-ai-connect',
    name: 'GoatCounter AI Connect',
    version: require('../package.json').version,
    description: 'GoatCounter web analytics (totals, top pages, one page over time, referrers, browsers, systems, countries, languages, screen sizes, campaigns) as read-only Servio tools; an operator hide-list decides which paths exist and paths, titles and referrers are redacted',
    tools: tools(api),
    port: PORT,
    env: opts.env,
    dataDir: opts.dataDir,
    users: opts.users,
    clients: opts.clients,
    execute: async (tool, params) => tool.handler(params || {}),
  });
  return servio.mount(express(), express);
}

if (require.main === module) {
  listen(createApp(), { port: Number(process.env.PORT || PORT), label: 'GoatCounter AI Connect' });
}

module.exports = { createApp };
