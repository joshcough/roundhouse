// bridge/glab.mjs: the GitLab bridge's sign-in check (to-do #1069). Which GitLab host to ask, found the way glab finds it,
// and why a check failed, in plain words that never carry a token.
//   host: the bridge's own setting (watchers.json changes.gitlabHost, Settings > Code host), else glab's own default
//   (`glab config get host`) when glab is signed in there, else the one host `glab auth status` says is signed in.
//   Several signed in and none chosen: {why: "pick", hosts}. None signed in: glab's default is asked, for its own answer.
// glab itself: on the bridge's PATH, else in Homebrew's folders (a launch agent's PATH may not have them).
// Pure but for the runner handed in (glabRun spawns glab with execFile, never a shell).
import fs from "node:fs";
import path from "node:path";
import {execFile, spawnSync} from "node:child_process";

export const GLAB_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];
// the host name rule of bridge/watchers.mjs (changes.gitlabHost)
export const GITLAB_HOST = /^[A-Za-z0-9]([A-Za-z0-9-]{0,62})(\.[A-Za-z0-9]([A-Za-z0-9-]{0,62}))*(:[0-9]{1,5})?$/;

// PATH with Homebrew's folders after its own (dirs: tests only).
export function pathWithBrew(p, dirs = GLAB_DIRS) {
  return [...new Set([...String(p || "").split(":").filter(Boolean), ...dirs])].join(":");
}

// glab's absolute path: the first executable glab on PATH, then in Homebrew's folders; "" when there is none.
export function findGlab(env = process.env, dirs = GLAB_DIRS, canRun = f => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } }) {
  for (const d of pathWithBrew(env.PATH, dirs).split(":")) {
    if (!path.isAbsolute(d)) continue;
    const f = path.join(d, "glab");
    if (canRun(f)) return f;
  }
  return "";
}

// One line of glab's own words, safe to show: no token (glpat-..., long secrets, "Token: ..."), at most 160 characters.
// To-do #999: glab 1.9x boxes a failure as a bare "ERROR" line over the reason; colour codes and that header are
// skipped, so the line is the reason ("Unauthenticated."), never "ERROR".
export function glabLine(text) {
  const l = String(text || "").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").split("\n").map(x => x.trim()).find(x => x && !/^error[:!.]?$/i.test(x)) || "";
  return l.replace(/\b(token|authorization|private-token)\b\s*[:=]\s*\S+/gi, "$1: (hidden)")
    .replace(/\bgl[a-z]{2,4}-[A-Za-z0-9_-]+/g, "(hidden)")
    .replace(/[A-Za-z0-9_-]{24,}/g, "(hidden)")
    .slice(0, 160);
}

// `glab auth status` (stdout and stderr together) → the hosts it says are signed in, in its order.
export function signedInHosts(text) {
  const out = [];
  for (const m of String(text || "").matchAll(/Logged in to (\S+?) as \S+/g)) if (GITLAB_HOST.test(m[1]) && !out.includes(m[1])) out.push(m[1]);
  return out;
}

// The host to ask → {host, from: "setting" | "default" | "only"} or {why: "pick", hosts}. host "": glab's own default
// (it named none we could read).
export function pickHost(setting, defaultHost, signedIn) {
  if (setting) return {host: setting, from: "setting"};
  const def = GITLAB_HOST.test(defaultHost || "") ? defaultHost : "";
  if (def && signedIn.includes(def)) return {host: def, from: "default"};
  if (signedIn.length === 1) return {host: signedIn[0], from: "only"};
  if (signedIn.length > 1) return {why: "pick", hosts: signedIn.slice(0, 10)};
  return {host: def, from: "default"};
}

const where = host => host || "glab's default host";

// The settings files glab may read in this environment, first first: GLAB_CONFIG_DIR, else XDG_CONFIG_HOME/glab-cli,
// else ~/.config/glab-cli and (macOS builds) ~/Library/Application Support/glab-cli. [] with no HOME.
export function glabConfigFiles(env = process.env) {
  if (env.GLAB_CONFIG_DIR) return [path.join(env.GLAB_CONFIG_DIR, "config.yml")];
  if (env.XDG_CONFIG_HOME) return [path.join(env.XDG_CONFIG_HOME, "glab-cli", "config.yml")];
  return env.HOME ? [path.join(env.HOME, ".config", "glab-cli", "config.yml"), path.join(env.HOME, "Library", "Application Support", "glab-cli", "config.yml")] : [];
}

// Why glab may work in a terminal and not for the bridge (#1070, #1073): the bridge runs as a launch agent, with no
// shell profile. Said only when it applies: no HOME, or no glab settings file where the bridge's glab looks (then
// GLAB_CONFIG_DIR, XDG_CONFIG_HOME or GITLAB_TOKEN may come from the shell profile only). Never a token.
export function glabEnvHints(env = process.env, exists = f => fs.existsSync(f)) {
  if (!env.HOME) return ["The bridge runs with no HOME, so glab cannot find its settings."];
  const files = glabConfigFiles(env);
  if (files.some(f => exists(f))) return [];
  const tilde = f => f.startsWith(env.HOME + "/") ? "~" + f.slice(env.HOME.length) : f;
  return ["glab has no settings file where the bridge looks (" + files.map(tilde).join(" or ") + "). If your shell profile sets GLAB_CONFIG_DIR, XDG_CONFIG_HOME or GITLAB_TOKEN, the bridge does not get it: it never reads your shell profile. Sign in once so glab keeps the sign-in itself, with no token in any file you write: glab auth login --hostname <your GitLab host>."];
}

// UI review 1: the answer leads with the plain cause (error), then the commands that fix it (fix, each one command,
// run in a terminal on the Mac), then glab's own line (said) and any detail, last. signedIn: where glab IS signed in,
// when the host asked is not one of them (a typo in the GitLab host shows at once). hints: glabEnvHints on a sign-in
// failure.
export async function glabSignin(setting, run, {env = process.env, exists} = {}) {
  const st = await run(["auth", "status"], "");
  if (st.missing) return {error: "glab, GitLab's command-line tool, was not found on the Mac", why: "missing", fix: ["brew install glab", "glab auth login"], detail: "The bridge looked on its PATH and in " + GLAB_DIRS.join(" and ") + "."};
  const signed = signedInHosts(st.out + "\n" + st.err);
  const def = setting ? "" : String((await run(["config", "get", "host"], "")).out || "").trim();
  const p = pickHost(setting, def, signed);
  if (p.why) return {error: "glab is signed in to more than one GitLab host: " + p.hosts.join(", "), why: "pick", hosts: p.hosts};
  const u = await run(["api", "user"], p.host);
  const hostPart = p.host ? {host: p.host} : {};
  if (u.missing) return {error: "glab, GitLab's command-line tool, was not found on the Mac", why: "missing", fix: ["brew install glab", "glab auth login"]};
  if (u.code !== 0) {
    const said = glabLine(u.err || u.out) || "no answer";
    const signin = /401|unauthori[sz]ed|unauthenticated|not (logged|signed) in|no token|auth login|token .*(expired|revoked|invalid)|invalid.*token/i.test(said);
    const others = signed.filter(h => h !== p.host);
    const elsewhere = others.length ? {signedIn: others.slice(0, 10)} : {};
    if (!signin) return {error: "glab could not reach " + where(p.host), why: "failed", said, ...hostPart, from: p.from, ...elsewhere};
    return {error: "glab is not signed in to " + where(p.host) + (others.length ? ". It is signed in to " + others.slice(0, 10).join(", ") : ""), why: "signin", said, ...hostPart, from: p.from, ...elsewhere,
      fix: ["glab auth login" + (p.host ? " --hostname " + p.host : "")], hints: glabEnvHints(env, exists)};
  }
  let login = ""; try { login = String(JSON.parse(u.out).username || "").slice(0, 100); } catch { login = ""; }
  if (!login) return {error: "glab answered from " + where(p.host) + " but named no user", why: "failed", ...hostPart, from: p.from};
  return {login, ...hostPart, from: p.from};
}

// A GitLab host as typed or pasted: "https://gitlab.example.com/" → "gitlab.example.com" (scheme, path and spaces off).
export function gitlabHostOf(v) {
  if (typeof v !== "string") return v;
  return v.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/[/?#].*$/, "").replace(/^[^@]*@/, "");
}

// A runner for glabSignin: glab (BRIDGE_WATCHERS_GLAB, tests: a fake; else findGlab) with GITLAB_HOST when a host is
// named, Homebrew's folders on its PATH, at most 10 s.
export function glabRun(env = process.env, dirs = GLAB_DIRS) {
  return (args, host) => new Promise(resolve => {
    const bin = env.BRIDGE_WATCHERS_GLAB || findGlab(env, dirs);
    if (!bin) return resolve({missing: true, out: "", err: "", code: -1});
    const e = {...env, PATH: pathWithBrew(env.PATH, dirs), NO_COLOR: "1", GLAB_NO_PROMPT: "1"};
    delete e.BRIDGE_WATCHERS_GLAB;
    if (host) e.GITLAB_HOST = host;
    execFile(bin, args, {timeout: 10000, encoding: "utf8", env: e}, (err, out, errOut) => {
      if (err && /ENOENT|EACCES/.test(String(err.code || ""))) return resolve({missing: true, out: "", err: "", code: -1});
      resolve({out: String(out || ""), err: String(errOut || (err && err.killed ? "no answer in 10 s" : "")), code: err ? (typeof err.code === "number" ? err.code : 1) : 0});
    });
  });
}

// To-do #999: the host every GitLab watcher asks (the Changes poll, its review comments, CI failures), found by the same
// rule as the sign-in check (glabSignin): the bridge's setting, else GITLAB_HOST in the environment (the bridge hands its
// watchers the host its last good check named), else glab's default when signed in there, else the one signed-in host.
// → {host, from} ("" host: none named; glab's default answers for itself) or {error} (several hosts and none chosen;
// glab missing). run: glabRunSync (tests: a fake).
export function glabHost({setting = "", env = process.env, run = glabRunSync(env)} = {}) {
  if (setting) return {host: setting, from: "setting"};
  if (GITLAB_HOST.test(env.GITLAB_HOST || "")) return {host: env.GITLAB_HOST, from: "env"};
  const st = run(["auth", "status"]);
  if (st.missing) return {error: "glab, GitLab's command-line tool, was not found on the Mac"};
  const signed = signedInHosts(st.out + "\n" + st.err);
  const p = pickHost("", String(run(["config", "get", "host"]).out || "").trim(), signed);
  if (p.why) return {error: "glab is signed in to more than one GitLab host (" + p.hosts.join(", ") + "); choose one under Settings > Code host"};
  return {host: p.host, from: p.from};
}

// glabRun's twin for the watcher scripts, which run one pass and wait: glab (argv: the script's own glab command, else
// findGlab) with Homebrew's folders on PATH, at most 20 s. → {out, err, code} or {missing}.
export function glabRunSync(env = process.env, argv = null, dirs = GLAB_DIRS) {
  return args => {
    const cmd = argv && argv.length ? argv : [findGlab(env, dirs)];
    if (!cmd[0]) return {missing: true, out: "", err: "", code: -1};
    const r = spawnSync(cmd[0], [...cmd.slice(1), ...args], {timeout: 20000, encoding: "utf8", env: {...env, PATH: pathWithBrew(env.PATH, dirs), NO_COLOR: "1", GLAB_NO_PROMPT: "1"}});
    if (r.error && /ENOENT|EACCES/.test(String(r.error.code || ""))) return {missing: true, out: "", err: "", code: -1};
    return {out: String(r.stdout || ""), err: String(r.stderr || ""), code: r.status == null ? 1 : r.status};
  };
}
