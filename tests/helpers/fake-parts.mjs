// tests/helpers/fake-parts.mjs — stands in for bridge/py/nr_parts.py when the bridge runs with BRIDGE_PARTS_PY=node
// BRIDGE_PARTS_SCRIPT=<this file>: same flags, same stdout protocol ({"stage":"load"}, {"stage":"write",…} per note,
// {"take":k,"file":"take-k.json"} per take, {"done":true}), same take files, no Python and no model. Behaviour is
// picked by the request's name:
//   fail*  → two stderr lines, exit 2          hang* → spawns a grandchild, prints one progress line, then sleeps
//   junk*  → non-object / non-JSON stdout lines first, then the normal run
//   anything else → bars × 2 notes per take in ~0.1 s a bar, take-k.json per take (notes at each bar start)
// The bridge passes "-I" (python's isolated mode) first; it is ignored here.
import fs from "node:fs";
import path from "node:path";
import {spawn} from "node:child_process";

const argv = process.argv.slice(2).filter(a => a !== "-I");
const flag = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const out = flag("--out"), reqFile = flag("--request");
const say = o => process.stdout.write(JSON.stringify(o) + "\n");
const sleep = ms => new Promise(r => setTimeout(r, ms));
if (!out || !reqFile || !fs.existsSync(reqFile)) { process.stderr.write("fake-parts: bad args\n"); process.exit(3); }
const req = JSON.parse(fs.readFileSync(reqFile, "utf8"));
fs.writeFileSync(path.join(out, "env.json"), JSON.stringify({NR_PARTS_REPO: process.env.NR_PARTS_REPO, NR_PARTS_WEIGHTS: process.env.NR_PARTS_WEIGHTS, OMP_NUM_THREADS: process.env.OMP_NUM_THREADS, HF_HUB_OFFLINE: process.env.HF_HUB_OFFLINE, NR_BRIDGE_CHILD: process.env.NR_BRIDGE_CHILD || null, BRIDGE_TOKEN: process.env.BRIDGE_TOKEN || null}));
const name = req.name || "";
if (/^fail/.test(name)) { process.stderr.write("Traceback (most recent call last):\n  RuntimeError: the fake was told to fail\n"); process.exit(2); }
if (/^hang/.test(name)) {
  const kid = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {stdio: "ignore"});
  fs.writeFileSync(path.join(out, "grandchild.pid"), String(kid.pid));
  say({stage: "load"});
  say({stage: "write", take: 1, takes: req.takes, bar: 1, bars: req.span.bars, notes: 1, pct: 0.05});
  setInterval(() => {}, 1000);
} else {
  (async () => {
    if (/^junk/.test(name)) for (const l of ["null", "42", "\"s\"", "[1]", "not json", "{\"stage\":null}"]) process.stdout.write(l + "\n");
    say({stage: "load"});
    process.stderr.write("  0%|          | 0/800 [00:00<?, ?it/s] 50%|█████     | 400/800 [00:02<00:01, 263.68it/s]\n"); // tqdm noise
    const bars = req.span.bars || 4, step = (req.span.end - req.span.start) / bars;
    for (let k = 1; k <= req.takes; k++) {
      const notes = [];
      for (let b = 1; b <= bars; b++) {
        for (const off of [0, step / 2]) { notes.push([+(req.span.start + (b - 1) * step + off).toFixed(3), +(step / 2).toFixed(3), req.target.lo + b]); say({stage: "write", take: k, takes: req.takes, bar: b, bars, notes: notes.length, pct: +((k - 1 + b / bars) / req.takes).toFixed(3)}); }
        await sleep(/^slow/.test(name) ? 150 : 20);
      }
      fs.writeFileSync(path.join(out, `take-${k}.json`), JSON.stringify({n: k, seed: (req.seed || 5) + k, secs: 0.1, notes}));
      say({take: k, file: `take-${k}.json`, notes: notes.length});
    }
    say({done: true});
  })();
}
