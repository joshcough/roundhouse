// bridge/redact.mjs — secrets out of text before the bridge stores or sends it (story #197: a watcher's output, live on
// its sheet and kept with its past runs). Pure: no imports.
// What goes, each replaced by REDACTED: private key blocks; Authorization, Proxy-Authorization, Cookie and Set-Cookie
// values; Bearer and Basic credentials; the user and password part of a URL (https://user:pass@host); tokens with a
// known shape (GitHub, GitLab, Slack, AWS key ids, Anthropic, OpenAI, Google API keys, npm, JSON web tokens); the value
// of a key=value or "key": "value" whose key names a secret (token, secret, password, api key, access key, private
// key, client secret, credential); and any exact value handed in (the bridge's own token, the secret values of a
// watcher's environment: secretValues).
export const REDACTED = "[redacted]";

const KNOWN = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bgl(?:pat|oas|dt|rt|cbt|ptt|ft|imt|agent|soat|ffct|wt)-[A-Za-z0-9_-]{10,}/g, // GitLab tokens
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, // Slack
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, // AWS access key ids
  /\bsk-ant-[A-Za-z0-9_-]{16,}/g, // Anthropic
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}/g, // OpenAI, Stripe-like
  /\bAIza[0-9A-Za-z_-]{35}\b/g, // Google API keys
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JSON web tokens
];
// a key that names a secret: api_key, GITHUB_TOKEN, PRIVATE-TOKEN, client_secret, password, x-api-key, ...
const SECRET_KEY = "[A-Za-z0-9_.-]*(?:token|secret|passw(?:or)?d|passwd|pwd|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential)s?[A-Za-z0-9_.-]*";
const KEY_VALUE = new RegExp(`(\\b${SECRET_KEY}["']?\\s*[:=]\\s*["']?)(?!${escape(REDACTED)})([^\\s"'&,;}<>]{4,})`, "gi");
const HEADER = /(\b(?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|token|bot|digest|negotiate)\s+)?(?!\[redacted\])[^\s"',;}]+/gi;
const COOKIE = /(\b(?:set-)?cookie\s*:\s*)[^\n]+/gi;
const BEARER = /\b(bearer|basic)(\s+)(?!\[redacted\])[A-Za-z0-9._~+/=-]{8,}/gi;
const URL_USER = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi;
const PEM = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;

function escape(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// The text with its secrets replaced. extra: exact values to remove too (each at least 6 characters; shorter ones are
// left, so a short value never blanks common words).
export function redactSecrets(text, extra = []) {
  let s = String(text == null ? "" : text);
  if (!s) return s;
  const vals = [...new Set((extra || []).filter(v => typeof v === "string" && v.length >= 6))].sort((a, b) => b.length - a.length);
  for (const v of vals) s = s.split(v).join(REDACTED);
  s = s.replace(PEM, "[private key redacted]");
  s = s.replace(COOKIE, "$1" + REDACTED);
  s = s.replace(HEADER, "$1" + REDACTED);
  s = s.replace(BEARER, "$1$2" + REDACTED);
  s = s.replace(URL_USER, "$1" + REDACTED + "@");
  for (const rx of KNOWN) s = s.replace(rx, REDACTED);
  s = s.replace(KEY_VALUE, "$1" + REDACTED);
  return s;
}

// The values of an environment that are secrets (their name says so), for redactSecrets' extra.
const SECRET_NAME = /(token|secret|passw(or)?d|api_?key|access_?key|private_?key|credential|_pat$|^pat$|auth)/i;
export function secretValues(env) {
  const out = [];
  for (const [k, v] of Object.entries(env || {})) if (SECRET_NAME.test(k) && typeof v === "string" && v.length >= 6) out.push(v);
  return out;
}

// The tail of a growing text, at most max characters, cut at a line start so no secret is left half-cut (a cut one
// could be too short to be found). Answers {text, cut}.
export function tailLines(text, max) {
  const s = String(text || "");
  if (s.length <= max) return {text: s, cut: false};
  const t = s.slice(-max), nl = t.indexOf("\n");
  return {text: nl >= 0 ? t.slice(nl + 1) : "", cut: true};
}
