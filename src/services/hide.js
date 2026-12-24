'use strict';
/**
 * Operator hide-list for GoatCounter paths. GoatCounter has no per-path permissions: a token that can read statistics reads EVERY path of its site. What an agent may see is decided HERE, by the operator.
 *   GOATCOUNTER_HIDDEN_PATHS   ";" separated glob patterns ("*" wildcard), matched against the path as GoatCounter stores it AND against the path without its query string / fragment,
 *                              e.g.  /admin/*;/hr/*;/account/*;/reset-password*
 * A hidden path is never listed, counted, summed into a total, or named in a referrer / browser / location view: every statistic is requested with include_paths = the visible path ids only.
 * FAIL CLOSED: a rule that cannot be parsed (empty, control characters, too long, too many rules) makes every tool refuse - it is never skipped.
 */
const MAX_RULES = 100; const MAX_PATTERN = 200;
const fail = (message, code, statusCode) => Object.assign(new Error(message), { code, statusCode });
const bad = () => fail('GOATCOUNTER_HIDDEN_PATHS has a rule that cannot be parsed: every tool refuses until it is fixed', 'config_error', 500);
const globRe = (pat) => {
  if (typeof pat !== 'string' || !pat.length || pat.length > MAX_PATTERN || /[\x00-\x1f\x7f]/.test(pat)) throw bad(); // eslint-disable-line no-control-regex
  return new RegExp(`^${pat.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's');
};

function parseHide(env) {
  const rules = String(env.GOATCOUNTER_HIDDEN_PATHS || '').split(';').map((x) => x.trim()).filter((x) => x.length > 0).map(globRe);
  if (rules.length > MAX_RULES) throw bad();
  const pathHidden = (p) => {
    const s = String(p === undefined || p === null ? '' : p); const bare = s.split(/[?#]/)[0];
    return rules.some((re) => re.test(s) || re.test(bare));
  };
  return { count: rules.length, pathHidden };
}

module.exports = { parseHide, globRe };
