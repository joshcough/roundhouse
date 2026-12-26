// views/watchers.mjs: how the watchers are grouped, ordered and worded (thin bridge, audit M8). Pure functions of what
// the bridge serves, so the board (Bridge/Types/Watcher.js, by FFI) and the bridge's own checks use the same table.
// The bridge serves the facts (bridge/watchers.mjs watchersViewAll: each watcher's group id, in table order; the card's
// settings, watcherSettingsView); the headings, the order and the card's words are made here.

// Story #298: the Work tab's watcher groups, in the order they are drawn. "outside" holds the jobs outside the bridge
// that beat (POST /v1/watchers); the bridge's own name theirs in its WATCHER_TABLE (checked there at load).
export const WATCHER_GROUPS = [
  {id: "source", label: "Source control"},
  {id: "roundhouse", label: "Roundhouse"},
  {id: "computer", label: "This computer"},
  {id: "own", label: "Your own"}, // story #432: the watchers you added (Settings > Watchers > Add a watcher)
  {id: "outside", label: "Outside jobs"},
];
export const WATCHER_OUTSIDE_GROUP = "outside";
/** A group's heading; one this file does not know (a newer bridge's) is named by its id. */
export const watcherGroupLabel = gid => (WATCHER_GROUPS.find(g => g.id === gid) || {label: gid}).label;
/** A group's place; one it does not know goes with the outside jobs (last), "" (an older bridge, no groups) first. */
export const watcherGroupRank = gid => { const i = WATCHER_GROUPS.findIndex(g => g.id === gid); return i >= 0 ? i : gid === "" ? -1 : WATCHER_GROUPS.length - 1; };
/** The list as drawn: each group once, in WATCHER_GROUPS order; within a group, the order served (the table's). */
export const sortWatchers = ws => ws.map((w, i) => [w, i]).sort((a, b) => watcherGroupRank(a[0].group) - watcherGroupRank(b[0].group) || a[1] - b[1]).map(([w]) => w);

// What a watcher watches (one line) and what its next pass will look at, in words, from its settings as served
// (bridge/watchers.mjs watcherSettingsView: no secrets; the issues sources are counts of the bridge's code host only).
// A job outside the bridge: its own words when it is one Roundhouse ships, else a plain line.
const BEAT_ABOUT = {
  "live-merge": ["Lands what is in live: merges each PR whose tests passed here once GitHub's checks pass, then rebuilds live", "every branch recorded in live: its PR's state and checks"],
  "swift-nightly": ["Runs the Swift package's tests each night and files a to-do when they are red", "swift test in this checkout's swift/ folder"],
};
const plural = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);
const names = (list, max = 4) => list.length <= max ? list.join(", ") : list.slice(0, max).join(", ") + " and " + (list.length - max) + " more";
/** {about, next} for watcher id; settings: its served settings (none: an outside job, or none served). */
export function watcherAbout(id, settings) {
  const c = settings && typeof settings === "object" ? settings : {};
  if (c.own === true || /^own-/.test(String(id))) { // story #432: your own watcher: its command, its time limit
    const lim = Number(c.timeoutSec) || 60;
    return {about: "Your own watcher: runs your command and adds the to-dos it lists", next: (c.command ? c.command : "its command") + " · time limit " + (lim < 60 ? plural(lim, "second") : plural(Math.round(lim / 60), "minute"))};
  }
  switch (id) {
    case "ci": {
      const parts = [];
      if ((c.owners || []).length) parts.push("the repos of " + names(c.owners));
      if ((c.repos || []).length) parts.push(names(c.repos));
      const what = parts.length ? parts.join(" and ") : "no repos yet (Settings > Watchers)";
      return {about: "GitHub Actions runs that fail become For Claude to-dos; each ticks itself when its workflow is green again",
        next: what + (c.branches === "default" ? ", default branch only" : ", every branch") + ((c.exclude || []).length ? ", less " + plural(c.exclude.length, "excluded repo") : "") + ": the runs of repos pushed in the last day, with a red run, or not read for an hour"};
    }
    case "issues": {
      const src = c.sources || {}, s = [];
      if (src.github) s.push(plural(src.github, "GitHub repo"));
      if (src.gitlab) s.push(plural(src.gitlab, "GitLab project"));
      if (src.plans) s.push(plural(src.plans, "plans folder"));
      if (src.jira) s.push("Jira");
      return {about: "Open issues and unticked plan lines become to-dos; each ticks itself when its issue closes or its line is ticked", next: s.length ? s.join(", ") : "no sources yet"};
    }
    case "changes": {
      const s = ["your open " + (c.forge === "gitlab" ? "merge requests on GitLab" : "pull requests on GitHub")];
      if (c.review !== false) s.push("the ones waiting on your review");
      if (c.recentDays) s.push("yours merged or closed in the last " + plural(c.recentDays, "day"));
      if ((c.watch || []).length) s.push("every open one in " + names(c.watch));
      return {about: "Fills the Changes panel with pull and merge requests", next: s.join("; ")};
    }
    case "stories": return {about: "Reads the stories (issues labelled story) and their order for the plan; a question you write in a story's comments comes to chat, and Claude's answer is posted under it",
      next: (c.repos || []).length ? "the stories of " + names(c.repos) + (c.order ? "; the order issue in " + c.order : "; no order repo yet") : "no repos yet (its repos and its order repo)"};
    case "minutes": { const o = c.watched || []; return {about: "GitHub Actions minutes used this month; a For You row at " + (c.threshold || 80) + "%", next: o.length ? "the Actions minutes of " + names(o) : "no owners yet (its own, or the CI watcher's)"}; }
    case "relay": return {about: "The phone relay's free requests today; a For You row at " + (c.threshold || 80) + "%", next: "the relay's own count for today"};
    case "disk": return {about: "Free space on this Mac's disk; a For You row under " + (c.minFreePct || 10) + "% and " + (c.minFreeGB || 20) + " GB free. Claude gets one line when it falls under 60 GB", next: "the free space of the disk the bridge runs on"};
    case "worktrees": return {about: c.dryRun ? "Finds git worktrees whose work is merged (dry run: it reports, removes nothing)" : "Removes clean git worktrees whose work is merged; a row for one kept too long",
      next: "the worktrees of the live merger's repos" + ((c.repos || []).length ? ", " + plural(c.repos.length, "repo") : "") + ((c.roots || []).length ? ", " + plural(c.roots.length, "folder") : "") + "; idle at least " + plural(c.minIdleHours == null ? 2 : c.minIdleHours, "hour")};
    case "processes": return {about: c.dryRun ? "Finds tests, builds and simulators that a finished job left running (dry run: it reports, stops nothing)" : "Stops tests, builds and simulators that a finished job left running, 5 minutes after it finished. A running job's test is never stopped; one that is quiet for 15 minutes is reported", next: "what our scripts started and is still running"};
    case "work": return {about: "Judges every row in Now: a dead process, a wait on a job that already ended, an agent that has not moved. A stuck row says why, and Claude gets one line about it", next: "every row in Now"};
    case "plan": return {about: "How much of the Claude plan is used, for the chip at the top: asks Claude Code for its own usage figures, with no AI turn and no tokens" + (c.claudeOff ? ". This bridge runs without Claude, so it is off until you switch it on; it then asks only for the usage figures and never runs a model" : ""), next: "Claude Code's usage figures, unless they were read in the last 5 minutes"};
    default: {
      const b = BEAT_ABOUT[id];
      return b ? {about: b[0], next: b[1]} : {about: "A job outside the bridge that reports each of its passes here", next: "what its own settings name"};
    }
  }
}
