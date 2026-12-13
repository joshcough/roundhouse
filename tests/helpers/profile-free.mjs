// tests/helpers/profile-free.mjs — process.env without anything that names a profile or a bridge (tools/bridge-target.mjs
// reads these). A test run from a Claude session inherits that session's CLAUDE_CONFIG_DIR, BRIDGE_URL and NR_HOOK_STATE:
// a tool child left with them resolves to the LIVE profile, and a `--write` with no path edits its real settings.json
// (it did, once, 2026-12-12). Every test that spawns a profile-reading tool starts from this and names its own folders.
export const PROFILE_VARS = ["CLAUDE_CONFIG_DIR", "BRIDGE_URL", "BRIDGE_PORT", "BRIDGE_HOST", "BRIDGE_TOKEN", "NR_HOOK_STATE", "TERM_SEEN", "BRIDGE_TERM_SEEN", "NR_BRIDGE_CHILD", "BRIDGE_USAGE_FILE"];
export function profileFree(over = {}) { const e = {...process.env}; for (const k of PROFILE_VARS) delete e[k]; return {...e, ...over}; }
