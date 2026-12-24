# GoatCounter AI Connect (2.0.0)

Servio sidecar that lets an AI agent (goldnat, Claude, ChatGPT ...) **read** the statistics of a self-hosted [GoatCounter](https://www.goatcounter.com/) (v2.7) through its REST API v0.
Free core = **16 read-only tools** (`goatcounter.*`): server info, my profile, site, paths, total views, top pages, one page over time, page referrers, top referrers, browsers, systems, countries, languages, screen sizes, campaigns, statistic detail (versions / regions).
There is no write path: the sidecar never records a pageview, never exports and never creates or changes a site. A Pro package is not planned.

## Security
- Inbound: OAuth 2 + PKCE and a scope check (servio-sidecar-kit 1.2.0), per-user rate limit, binds `127.0.0.1` (put a TLS reverse proxy in front).
- **GoatCounter has no per-path permissions** (verified live): a token with "Read statistics" reads every path of its site, `/me` and `/sites` return the owner's e-mail, login times, the site code and the public-share secret, and paths and referrer URLs keep their query strings and e-mails. So the isolation is done here.
- **The site is fixed by the operator.** GoatCounter picks the site by the `Host` header and a token belongs to one site; the sidecar sends `GOATCOUNTER_SITE_HOST` and no tool takes a host, site, URL or token. A token that can write (`count`, `export`, `site_create`, `site_update`) or that lacks "Read statistics" makes **every tool refuse** (fail closed): create the token with only "Read statistics" and "Read sites" (the command-line tool cannot grant "Read statistics": use Settings, API).
- Upstream: GET only, an **allow-list of 9 API paths** (`/api/v0/me`, `sites`, `sites/{id}`, `paths`, `stats/total`, `stats/hits`, `stats/hits/{id}`, `stats/{page}`, `stats/{page}/{id}`) and 7 query keys. Never called: `/count`, `/export*`, PUT / POST / PATCH. Redirects are not followed; answers are capped in bytes.
- **Operator hide-list**: `GOATCOUNTER_HIDDEN_PATHS='/admin/*;/hr/*;/account/*;/reset-password*'` (glob, matched against the stored path and against it without its query string). A hidden path is never listed, never counted and never part of any total, referrer, browser or country statistic: every statistic is requested with `include_paths` = the visible path ids only (an empty `include_paths` means ALL paths in GoatCounter, so when nothing is visible the sidecar answers empty without calling it). An unknown id and a hidden id answer the same `found=false`. **Fail closed:** a rule that cannot be parsed makes every tool refuse; more paths than `GOATCOUNTER_PATH_SCAN_CAP` (2000) also refuses, because the filter could not be complete.
- **Redaction**: in paths and referrer URLs the query values are removed (keys kept), long id-like segments become `[id]`, then the text redactor removes Bearer / Basic tokens, JWTs, AWS / GitHub / GitLab / Slack / Stripe / Google keys, passwords in URLs, Luhn-checked card numbers, e-mails and IPs. Titles are free text: only those patterns are removed, so keep secrets out of page titles and use the hide-list for sensitive pages. Never returned: the owner, login times, the share secret, the site code, the ignore-IP list, API tokens, exports.
- **Caps** (operator tunable): 100 rows (`GOATCOUNTER_MAX_ENTRIES`), 300 characters per value (`GOATCOUNTER_MAX_TEXT_CHARS`), 400 KB per answer (`GOATCOUNTER_MAX_BYTES`), 366 days per range (`GOATCOUNTER_MAX_RANGE_DAYS`), 20 s timeout (`GOATCOUNTER_TIMEOUT_SECONDS`).

## Run
```
GOATCOUNTER_URL=http://127.0.0.1:8080 GOATCOUNTER_SITE_HOST=stats.example.com GOATCOUNTER_API_TOKEN=... [GOATCOUNTER_HIDDEN_PATHS='/admin/*;/hr/*'] SERVIO_PUBLIC_URL=https://your-host/sidecars/goatcounter-ai-connect SERVIO_USERS_FILE=users.json node src/index.js
```
Listens on `127.0.0.1:3495` (`PORT` overrides). `npm test` runs the unit tests against a fake GoatCounter.
