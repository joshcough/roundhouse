// bridge/activity.mjs — the Lock Screen's numbers (story #325, docs/plans/2026-12-18-live-activity.md): how many workers
// run, how many cards wait on the person, how many For you to-dos are ready; and, per device, which Live Activity push
// (start, update, end) or widget refresh those numbers call for. Pure: no imports, no clock, no files (a test pins it).
//
// The counts, one rule for the app, the widget and the pushes:
//   working: live worker rows (no task, no parent) in state running or waiting. A paused worker is not running.
//   cards / questions: open, unexpired Allow / Deny cards and question cards; waiting = cards + questions ("needs you").
//   forYou: ready For you to-dos (the badge's half), for the widget only: a backlog, so never in `waiting`, or the Live
//   Activity would never end.
//   detail: the only words with names in them, sent to a device only when its "Show names on the Lock Screen" switch is
//   on (AC4): the first open card's title (never its command), else up to two working workers' labels.

export const ACTIVITY_TICK_MS = 10 * 1000;           // how often the bridge looks at the numbers
export const ACTIVITY_REFRESH_MS = 10 * 60 * 1000;    // an unchanged activity is pushed again this often, to move its stale date
export const ACTIVITY_STALE_MS = 15 * 60 * 1000;      // after this with no push the Lock Screen says it may be out of date
export const ACTIVITY_ROLL_MS = 7.5 * 60 * 60 * 1000; // iOS ends an activity at 8 h: end it and start a new one before that
export const ACTIVITY_RETRY_MS = 60 * 1000;          // after Apple refused a push to a device
export const WIDGET_GAP_MS = 10 * 60 * 1000;          // background pushes for the widget: at most one per device this often
export const DETAIL_MAX = 80;
export const ATTRIBUTES_TYPE = "WorkActivityAttributes"; // the app's ActivityAttributes type (push-to-start names it)

const one = v => String(v == null ? "" : v).replace(/\s+/g, " ").trim();
const clip = (s, max = DETAIL_MAX) => s.length > max ? s.slice(0, max - 1) + "\u2026" : s;
const WORKING = ["running", "waiting"];
export const workingRows = rows => (rows || []).filter(a => a && !a.task && !a.parent && WORKING.includes(a.state));
const openCards = (asks, now) => [...(asks || [])].filter(a => a && a.status === "open" && now < +a.expiresAt);

// The title a card's push carries ("Claude needs your OK", `Worker "x" has a question`): a name, never the command.
export function cardTitle(a) {
  const w = one(a && a.worker).slice(0, 40);
  if (a && a.kind === "question") return w ? `Worker "${w}" has a question` : "Claude has a question";
  return w ? `Worker "${w}" needs your OK` : "Claude needs your OK";
}

// {workers: agents.json rows, asks: the card objects, forYou: ready for-you count, now} → the counts and the detail line.
export function activityNow({workers = [], asks = [], forYou = 0, now}) {
  const open = openCards(asks, now), live = workingRows(workers);
  const cards = open.filter(a => a.kind !== "question").length, questions = open.length - cards;
  let detail = null;
  if (open.length) { // the oldest card, and how many more (UI review: "2 need you" over one name read as one)
    const more = open.length > 1 ? " \u00B7 " + (open.length - 1) + " more" : "";
    detail = clip(cardTitle([...open].sort((x, y) => (+x.createdAt || 0) - (+y.createdAt || 0))[0]), DETAIL_MAX - more.length) + more;
  }
  else {
    const labels = [...live].sort((x, y) => (+y.startedAt || 0) - (+x.startedAt || 0)).map(a => one(a.label)).filter(Boolean).slice(0, 2);
    if (labels.length) detail = clip("Working: " + labels.join(", "));
  }
  return {working: live.length, waiting: open.length, cards, questions, forYou: Math.max(0, +forYou || 0), detail};
}

// The Live Activity's content-state, as the app's WorkActivityAttributes.ContentState decodes it (no Date: epoch seconds).
// `detail` only for a device that turned names on.
export function contentState(s, details, now) {
  const c = {working: s.working, waiting: s.waiting, at: Math.floor(now / 1000)};
  if (details && s.detail) c.detail = s.detail;
  return c;
}
// The widget's payload: every count, and the detail line under the same switch.
export function widgetState(s, details, now) {
  const c = {working: s.working, waiting: s.waiting, cards: s.cards, questions: s.questions, forYou: s.forYou, at: Math.floor(now / 1000)};
  if (details && s.detail) c.detail = s.detail;
  return c;
}
const sigOf = c => [c.working, c.waiting, c.cards ?? "", c.questions ?? "", c.forYou ?? "", c.detail || ""].join("|");

// The Lock Screen line of a push-to-start's alert: numbers only, whatever the switch.
export function countLine(s) {
  const parts = [];
  if (s.working) parts.push(`${s.working} working`);
  if (s.waiting) parts.push(`${s.waiting} need${s.waiting === 1 ? "s" : ""} you`);
  return parts.join(" \u00b7 ") || "Nothing running";
}

// One device's Live Activity push now, or null. `la`: the device's registration ({on, details, start, token});
// `mem`: what was last sent to it ({sig, event, at, token, since, startAt, endedToken, waiting}), {} at first.
// Returns {event: "start"|"update"|"end", token, content, priority}.
// One start per run (plan review 3): after a start, none again until the counts were back at zero (activityRest) or the
// activity was ended by the 8-hour roll; a force-quit app never reports the new activity's token, and a start every few
// minutes would stack activities. The bridge drops an ended token from the device (apns.mjs), so a later rise starts anew.
export function activityPlan(la, s, mem, now) {
  if (!la || !la.on) return null;
  if (mem.failAt && now - mem.failAt < ACTIVITY_RETRY_MS) return null; // Apple refused the last one: not again every tick
  const content = contentState(s, la.details, now), sig = sigOf(content);
  const live = s.working + s.waiting > 0;
  const token = la.token && la.token !== mem.endedToken ? la.token : null; // an activity we ended is gone: start a new one
  if (live) {
    if (token) {
      const born = la.tokenAt || (mem.token === token ? mem.since : 0); // the registration's stamp outlives a bridge restart
      if (born && now - born >= ACTIVITY_ROLL_MS) return {event: "end", token, content, priority: 10, roll: true};
      const same = mem.token === token && mem.sig === sig && mem.event !== "end";
      if (same && now - (mem.at || 0) < ACTIVITY_REFRESH_MS) return null;
      const priority = !same && s.waiting > (mem.token === token ? mem.waiting || 0 : 0) ? 10 : 5; // more waiting on him: at once
      return {event: "update", token, content, priority};
    }
    if (la.start && !mem.startAt) return {event: "start", token: la.start, content, priority: 10};
    return null;
  }
  if (token && !(mem.token === token && mem.event === "end")) return {event: "end", token, content, priority: 10};
  return null;
}

// Both counts at zero: the run is over, so the next rise may start an activity again.
export function activityRest(mem, s) {
  if (s.working + s.waiting > 0 || !mem.startAt) return mem;
  const m = {...mem}; delete m.startAt; return m;
}

// What the plan's push sent: the device's new memory.
export function activitySent(mem, p, s, now) {
  const m = {...mem, at: now, event: p.event, sig: sigOf(p.content), waiting: s.waiting};
  delete m.failAt;
  if (p.event === "start") { m.startAt = now; return m; } // the token is the push-to-start one: the activity's own comes from the app
  if (m.token !== p.token) m.since = now; // the first push to this activity: the 8-hour clock
  m.token = p.token;
  if (p.event === "end") { m.endedToken = p.token; delete m.since; delete m.startAt; }
  return m;
}

// The aps of a Live Activity push (Apple: "Starting and updating Live Activities with ActivityKit push notifications").
export function activityAps(p, now) {
  const t = Math.floor(now / 1000);
  const aps = {timestamp: t, event: p.event, "content-state": p.content};
  if (p.event === "end") aps["dismissal-date"] = t;
  else aps["stale-date"] = t + Math.floor(ACTIVITY_STALE_MS / 1000);
  if (p.event === "start") {
    aps["attributes-type"] = ATTRIBUTES_TYPE;
    aps.attributes = {};
    aps.alert = {title: "Roundhouse", body: countLine(p.content)}; // push-to-start needs an alert; numbers only, no sound
  }
  return aps;
}

// One device's widget refresh (a background push), or null: the counts changed and the last one is WIDGET_GAP_MS old.
// `wmem`: {sig, at}.
export function widgetPlan(la, s, wmem, now) {
  if (!la || !la.widget) return null;
  const payload = widgetState(s, la.details, now), sig = sigOf(payload);
  if (wmem.sig === sig) return null;
  if (wmem.at && now - wmem.at < WIDGET_GAP_MS) return null; // the next tick after the gap sends the numbers then
  return {payload, sig};
}
