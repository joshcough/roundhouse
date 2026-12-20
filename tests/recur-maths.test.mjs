// tests/recur-maths.test.mjs — the schedule grammar and next-time maths of a recurring to-do (story #324 AC6,
// bridge/recur.mjs). The wall-time maths depends on the process's time zone, so each case runs in a child node with TZ
// set (America/New_York for the daylight-saving changes of 2027-03-14 and 2027-11-07, and UTC), and prints JSON.
import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import path from "node:path";
import {parseEvery, nextDue, everyText, EVERY_MIN_MS} from "../bridge/recur.mjs";

const RECUR = pathToFileURL(path.join(import.meta.dirname, "..", "bridge", "recur.mjs")).href;
// Runs `body` (an expression over parseEvery, nextDue, and L(y, mo, d, h, mi) = local epoch ms, S(ms) = "YYYY-MM-DD HH:MM"
// local) in a child with TZ=tz and answers its value.
function inZone(tz, body) {
  const code = `import {parseEvery, nextDue} from ${JSON.stringify(RECUR)};
const L = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const p = n => String(n).padStart(2, "0");
const S = ms => { const x = new Date(ms); return x.getFullYear() + "-" + p(x.getMonth() + 1) + "-" + p(x.getDate()) + " " + p(x.getHours()) + ":" + p(x.getMinutes()); };
process.stdout.write(JSON.stringify(${body}));`;
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], {env: {...process.env, TZ: tz}, encoding: "utf8"}));
}
const NY = "America/New_York";

test("parseEvery: spans, daily, a weekday list, weekdays and weekends; text is rebuilt from the numbers", () => {
  assert.deepEqual(parseEvery("24h"), {kind: "span", ms: 24 * 3600e3, text: "24h"});
  assert.deepEqual(parseEvery(" 30M "), {kind: "span", ms: 30 * 60e3, text: "30m"});
  assert.deepEqual(parseEvery("90min"), {kind: "span", ms: 90 * 60e3, text: "90m"});
  assert.equal(parseEvery("1d").text, "24h");
  assert.equal(parseEvery("2d").text, "2d");
  assert.deepEqual(parseEvery("1w"), {kind: "span", ms: 7 * 86400e3, text: "1w"});
  assert.deepEqual(parseEvery("daily 07:00"), {kind: "at", min: 420, text: "daily 07:00"});
  assert.deepEqual(parseEvery("Daily 7:05"), {kind: "at", min: 425, text: "daily 07:05"});
  assert.deepEqual(parseEvery("mon 09:00"), {kind: "at", min: 540, days: [1], text: "mon 09:00"});
  assert.deepEqual(parseEvery("fri,mon,wed 09:00"), {kind: "at", min: 540, days: [1, 3, 5], text: "mon,wed,fri 09:00"});
  assert.deepEqual(parseEvery("sun,sat 10:00"), {kind: "at", min: 600, days: [0, 6], text: "weekends 10:00"});
  assert.deepEqual(parseEvery("weekdays 09:30"), {kind: "at", min: 570, days: [1, 2, 3, 4, 5], text: "weekdays 09:30"});
  assert.deepEqual(parseEvery("mon,tue,wed,thu,fri,sat,sun 08:00"), {kind: "at", min: 480, text: "daily 08:00"});
  assert.equal(everyText(parseEvery("weekends 10:00")), "weekends 10:00");
});

test("parseEvery refuses anything else with a 400: too often, bad times, unknown days, no time, shell text, a non-string", () => {
  for (const bad of ["5m", "14m", "400d", "daily 25:00", "daily 07:60", "fooday 09:00", "daily", "07:00", "every day", "",
    "daily 07:00; rm -rf x", "check:ls", "$(x)", "mon 09:00 && x", "1h\n2h"]) assert.throws(() => parseEvery(bad), e => e.code === 400, JSON.stringify(bad));
  for (const bad of [null, undefined, 24, {kind: "span", ms: 3600e3}, ["daily 07:00"]]) assert.throws(() => parseEvery(bad), e => e.code === 400, String(bad));
  assert.equal(parseEvery("15m").ms, EVERY_MIN_MS, "15 minutes is the floor");
});

test("a span is exact milliseconds from the clock, across both daylight-saving changes", () => {
  const r = inZone(NY, `[nextDue(parseEvery("24h"), L(2027, 3, 13, 7)), L(2027, 3, 13, 7), nextDue(parseEvery("24h"), L(2027, 11, 6, 7)), L(2027, 11, 6, 7), S(nextDue(parseEvery("24h"), L(2027, 3, 13, 7)))]`);
  assert.equal(r[0] - r[1], 24 * 3600e3);
  assert.equal(r[2] - r[3], 24 * 3600e3);
  assert.equal(r[4], "2027-03-14 08:00", "a 24h row moves an hour on the wall clock in spring");
});

test("daily keeps its wall time across daylight saving: 23 h in spring, 25 h in autumn", () => {
  const r = inZone(NY, `(() => { const e = parseEvery("daily 07:00");
    const a = nextDue(e, L(2027, 3, 13, 7)), b = nextDue(e, L(2027, 11, 6, 7));
    return {spring: S(a), springGap: a - L(2027, 3, 13, 7), autumn: S(b), autumnGap: b - L(2027, 11, 6, 7),
      sameDay: S(nextDue(e, L(2027, 3, 14, 6, 59))), justAfter: S(nextDue(e, L(2027, 3, 14, 7)))}; })()`);
  assert.equal(r.spring, "2027-03-14 07:00");
  assert.equal(r.springGap, 23 * 3600e3);
  assert.equal(r.autumn, "2027-11-07 07:00");
  assert.equal(r.autumnGap, 25 * 3600e3);
  assert.equal(r.sameDay, "2027-03-14 07:00", "later the same day");
  assert.equal(r.justAfter, "2027-03-15 07:00", "strictly after: the slot it is at is not the next one");
});

test("a time that does not exist (spring forward) fires once, an hour later, and is back the next day", () => {
  const r = inZone(NY, `(() => { const e = parseEvery("daily 02:30"); const a = nextDue(e, L(2027, 3, 14, 0)); return [S(a), S(nextDue(e, a))]; })()`);
  assert.deepEqual(r, ["2027-03-14 03:30", "2027-03-15 02:30"]);
});

test("a time that happens twice (fall back) fires once, at the first; from between the two the next is the next day", () => {
  const r = inZone(NY, `(() => { const e = parseEvery("daily 01:30"); const a = nextDue(e, L(2027, 11, 7, 0));
    return {first: a, firstText: S(a), second: S(nextDue(e, a)), between: S(nextDue(e, a + 3600e3)), offset: new Date(a).getTimezoneOffset()}; })()`);
  assert.equal(r.firstText, "2027-11-07 01:30");
  assert.equal(r.offset, 240, "the first 01:30 is daylight time (UTC-4)");
  assert.equal(r.second, "2027-11-08 01:30");
  assert.equal(r.between, "2027-11-08 01:30", "the repeated 01:30 is never a second slot");
});

test("weekday lists, weekdays, weekends, week wrap, month and year ends", () => {
  for (const tz of [NY, "UTC"]) {
    // 2027-12-31 is a Friday
    const r = inZone(tz, `({
      mon: S(nextDue(parseEvery("mon 09:00"), L(2027, 12, 31, 10))),
      monSame: S(nextDue(parseEvery("mon 09:00"), L(2028, 1, 3, 8))),
      monPast: S(nextDue(parseEvery("mon 09:00"), L(2028, 1, 3, 9))),
      mwf: S(nextDue(parseEvery("mon,wed,fri 09:00"), L(2027, 12, 31, 9))),
      weekdays: S(nextDue(parseEvery("weekdays 09:00"), L(2027, 12, 31, 12))),
      weekends: S(nextDue(parseEvery("weekends 10:00"), L(2027, 12, 31, 12))),
      month: S(nextDue(parseEvery("daily 07:00"), L(2027, 2, 28, 8))),
      year: S(nextDue(parseEvery("daily 00:00"), L(2027, 12, 31, 23, 59)))})`);
    assert.deepEqual(r, {mon: "2028-01-03 09:00", monSame: "2028-01-03 09:00", monPast: "2028-01-10 09:00", mwf: "2028-01-03 09:00",
      weekdays: "2028-01-03 09:00", weekends: "2028-01-01 10:00", month: "2027-03-01 07:00", year: "2028-01-01 00:00"}, tz);
  }
});

test("a weekly row in New York across the spring change keeps 09:00 on the next Monday", () => {
  const r = inZone(NY, `S(nextDue(parseEvery("mon 09:00"), L(2027, 3, 8, 9)))`);
  assert.equal(r, "2027-03-15 09:00");
});
