#!/usr/bin/env python3
"""note_model.py — the note model (Write part, optional) (Anticipatory Music Transformer, stock "music-medium-800k") writes ONE part over a
span of bars, given the other parts. Run by addon.mjs (beside this file) with `python -I`, one process per job (docs/parts.md).

    note_model.py --request DIR/request.json --out DIR [--json] [--future|--no-future]
    note_model.py --selftest --out DIR      # a built-in two-part toy (nobody's song), one take; exit 1 unless notes came
    note_model.py --check                   # python / torch / transformers versions, MPS, weights + clone present

Env: NR_PARTS_REPO = the anticipation clone (the folder holding the `anticipation` package), NR_PARTS_WEIGHTS = the
weights folder. -I drops PYTHONPATH, so the clone goes on sys.path here.

Stdout is one JSON object per line: {"stage": "load"}, then per written note {"stage": "write", "take": k, "takes": n,
"bar": b, "bars": B, "notes": c, "pct": p}, then per take {"take": k, "file": "take-k.json", "notes": c}, last
{"done": true}. take-k.json = {n, seed, secs, notes: [[t, d, p], …]} in seconds from the window start. tqdm and
anything else go to stderr.

The recipe is a measured infill (docs/parts.md "The note model"), kept where it found traps:
- eager attention: the SDPA path gives wrong output for this checkpoint.
- the kept parts are CONTROLS only; the history holds only the part being written (mixing them into the history made
  the model emit a chain of one-second rests).
- the stock instrument filter is replaced by a mask that allows only the target's instrument, and (here) only the
  target's pitch range.
The request carries notes in seconds only: no ticks, tempo, meter, key or names beyond track labels. This file writes
notes and counts, nothing else.
"""
import argparse
import json
import os
import random
import statistics
import sys
import time

# GM programs. The model tells parts apart only by program, so every non-drum track gets a distinct one; this is a
# stand-in for telling parts apart, not a claim about the song (a "where to look" table, never per piece).
CHIP_PROGRAMS = {
    "nes": {"pulse": [80, 81], "triangle": [38]},
    "gb": {"pulse": [80, 81], "wave": [38]},
}
DRUM_CHIPS = {"nes": {"noise", "dpcm"}, "gb": {"noise"}}
VOICE_PROGRAMS = {  # the sampled-voice ids an app may send as a track's voice -> their General MIDI program
    "sf-piano": 0, "sf-rhodes": 4, "sf-harpsichord": 6, "sf-celesta": 8, "sf-musicbox": 10, "sf-vibes": 11,
    "sf-marimba": 12, "sf-glock": 9, "sf-guitar": 24, "sf-steel": 25, "sf-eguitar": 27, "sf-banjo": 105,
    "sf-abass": 32, "sf-ebass": 33, "sf-violin": 40, "sf-viola": 41, "sf-cello": 42, "sf-contrabass": 43,
    "sf-strings": 48, "sf-pizz": 45, "sf-harp": 46, "sf-flute": 73, "sf-piccolo": 72, "sf-clarinet": 71,
    "sf-oboe": 68, "sf-altosax": 65, "sf-tenorsax": 66, "sf-trumpet": 56, "sf-trombone": 57, "sf-horn": 60,
    "sf-tuba": 58, "sf-brass": 61, "sf-organ": 19, "sf-organ2": 16, "sf-accordion": 21, "sf-choir": 52,
}
SPARE = [80, 81, 73, 48, 0, 24, 60, 11, 68, 19]
DRUMS = 128
TOP_P = 0.98


def say(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def programs_for(req):
    """One instrument number per track (index-aligned); 128 = drums."""
    system = req.get("system") or "other"
    tracks = req["tracks"]
    out, used = [None] * len(tracks), set()

    def take(want):
        for p in [want] + SPARE + list(range(128)):
            if p is not None and p not in used:
                used.add(p)
                return p

    chip_count = {}
    for i, tr in enumerate(tracks):  # drums first, then chips, then voices, then register: a fixed, generic order
        chip = (tr.get("chip") or "").lower()
        if tr.get("drums") or chip in DRUM_CHIPS.get(system, set()):
            out[i] = DRUMS
    for i, tr in enumerate(tracks):
        if out[i] is not None:
            continue
        chip = (tr.get("chip") or "").lower()
        table = CHIP_PROGRAMS.get(system, {})
        if chip in table:
            k = chip_count.get(chip, 0)
            chip_count[chip] = k + 1
            want = table[chip][k] if k < len(table[chip]) else None
            out[i] = take(want)
    for i, tr in enumerate(tracks):
        if out[i] is None and tr.get("voice") in VOICE_PROGRAMS:
            out[i] = take(VOICE_PROGRAMS[tr["voice"]])
    for i, tr in enumerate(tracks):
        if out[i] is not None:
            continue
        ps = [n[2] for n in tr.get("notes") or []]
        out[i] = take(33 if ps and statistics.median(ps) < 48 else None)
    return out


def setup_paths():
    repo = os.environ.get("NR_PARTS_REPO", "")
    weights = os.environ.get("NR_PARTS_WEIGHTS", "")
    if repo and repo not in sys.path:
        sys.path.insert(0, repo)
    return repo, weights


def check():
    repo, weights = setup_paths()
    ok = True
    print("python", sys.version.split()[0], sys.executable)
    try:
        import torch
        import transformers
        print("torch", torch.__version__, "| mps", "yes" if torch.backends.mps.is_available() else "no")
        print("transformers", transformers.__version__)
    except Exception as e:  # noqa: BLE001
        print("PROBLEM torch/transformers:", e)
        ok = False
    if not (repo and os.path.isdir(os.path.join(repo, "anticipation"))):
        print("PROBLEM no anticipation clone at NR_PARTS_REPO=" + repo)
        ok = False
    else:
        print("clone", repo)
    if not (weights and os.path.isfile(os.path.join(weights, "config.json"))):
        print("PROBLEM no weights at NR_PARTS_WEIGHTS=" + weights)
        ok = False
    else:
        print("weights", weights)
    return 0 if ok else 1


def notes_of(events, CONTROL_OFFSET, NOTE_OFFSET, TIME_OFFSET, DUR_OFFSET, MAX_PITCH, MAX_INSTR, TIME_RESOLUTION):
    """events (plain or control tokens) -> sorted (time_s, dur_s, instr, pitch). Copied from stage 0."""
    res = []
    for t, d, n in zip(events[0::3], events[1::3], events[2::3]):
        if n >= CONTROL_OFFSET:
            t, d, n = t - CONTROL_OFFSET, d - CONTROL_OFFSET, n - CONTROL_OFFSET
        n -= NOTE_OFFSET
        if n < 0 or n >= MAX_PITCH * MAX_INSTR:
            continue
        res.append(((t - TIME_OFFSET) / TIME_RESOLUTION, (d - DUR_OFFSET) / TIME_RESOLUTION, n // 128, n % 128))
    return sorted(res)


def run(req, out_dir, future=True):
    setup_paths()
    say({"stage": "load"})
    import torch
    from transformers import AutoModelForCausalLM
    from anticipation import ops
    import anticipation.sample as sample
    from anticipation.config import TIME_RESOLUTION, MAX_TIME, MAX_DUR
    from anticipation.vocab import NOTE_OFFSET, CONTROL_OFFSET, TIME_OFFSET, DUR_OFFSET, MAX_PITCH, MAX_INSTR
    from anticipation.tokenize import extract_instruments

    weights = os.environ.get("NR_PARTS_WEIGHTS", "")
    dev = "mps" if torch.backends.mps.is_available() else "cpu"
    t0 = time.time()
    model = AutoModelForCausalLM.from_pretrained(weights, attn_implementation="eager").to(dev)
    model.eval()
    log(f"loaded on {dev} in {time.time() - t0:.1f}s")

    span = req["span"]
    start, end = float(span["start"]), float(span["end"])
    bars = int(span.get("bars") or 0) or None
    bar_starts = [float(b) for b in req.get("barStarts") or [] if isinstance(b, (int, float))]
    span_bar_starts = [b for b in bar_starts if start - 1e-6 <= b < end - 1e-6]
    target = req["target"]
    ti = int(target["index"])
    lo, hi = int(target.get("lo", 0)), int(target.get("hi", 127))
    takes = max(1, min(3, int(req.get("takes") or 1)))
    seed = int(req.get("seed") or 0) or random.randrange(1, 2 ** 31)
    instrs = programs_for(req)
    tinstr = instrs[ti]

    # events: the same triples midi_to_events makes, straight from the notes (no MIDI file in between)
    events = []
    for i, tr in enumerate(req["tracks"]):
        for t, d, p in tr.get("notes") or []:
            if i == ti and start - 1e-6 <= t < end - 1e-6:
                continue  # a rewrite: the target's own notes in the span are not shown to the model
            if i == ti and t >= end - 1e-6 and not future:
                continue
            tt = int(round(t * TIME_RESOLUTION))
            if tt >= MAX_TIME:
                continue
            events.extend([TIME_OFFSET + tt, DUR_OFFSET + min(int(round(d * TIME_RESOLUTION)), MAX_DUR - 1),
                           NOTE_OFFSET + instrs[i] * MAX_PITCH + int(p)])
    events = ops.sort(events)
    present = sorted({(n - NOTE_OFFSET) // MAX_PITCH for n in events[2::3]})
    part_events, controls = extract_instruments(events, [i for i in present if i != tinstr])
    # history = the target's own notes: before the span always; after it (future=True) too, which sample.generate turns
    # into anticipated controls (its notes in the span were left out above)
    history = part_events if future else ops.clip(part_events, 0, start, clip_duration=False)
    controls = ops.clip(controls, 0, end, clip_duration=False)

    state = {"k": 1, "notes": 0, "end_tok": TIME_OFFSET + int(TIME_RESOLUTION * end)}
    base = NOTE_OFFSET + tinstr * MAX_PITCH
    # A runaway guard: more notes than this in one take is a stuck sampler (measured: with the REST token masked on an
    # empty part it stacked 120+ notes on one instant), not a part. The take ends there and reports nothing.
    runaway = max(64, 24 * (bars or max(1, len(span_bar_starts))))

    class Runaway(Exception):
        pass

    def mask(logits, full_history):  # replaces sample.instr_logits (the note step): only the target, only its range
        keep = logits[base + lo:base + hi + 1].clone()
        logits[NOTE_OFFSET:NOTE_OFFSET + MAX_PITCH * MAX_INSTR] = -float("inf")
        logits[base + lo:base + hi + 1] = keep
        return logits

    orig_instr, orig_add = sample.instr_logits, sample.add_token

    def add_token(model_, z, tokens, top_p, current_time, debug=False):
        tok = orig_add(model_, z, tokens, top_p, current_time, debug)
        if tok[0] < state["end_tok"] and base + lo <= tok[2] <= base + hi:
            state["notes"] += 1
            if state["notes"] > runaway:
                raise Runaway()
            t = (tok[0] - TIME_OFFSET) / TIME_RESOLUTION
            bar = sum(1 for b in span_bar_starts if b <= t + 1e-6) or 1
            frac = min(1.0, max(0.0, (t - start) / max(1e-6, end - start)))
            say({"stage": "write", "take": state["k"], "takes": takes, "bar": bar, "bars": bars or len(span_bar_starts) or None,
                 "notes": state["notes"], "pct": round((state["k"] - 1 + frac) / takes, 3)})
        return tok

    sample.instr_logits, sample.add_token = mask, add_token
    try:
        for k in range(1, takes + 1):
            state["k"] = k
            got, secs = [], 0.0
            # An empty take gets ONE retry at top_p 1.0, then reports no notes (the app says "nothing usable came back").
            # No invented seed notes. Measured 2026-12-04: a part with no notes before the span comes back empty both
            # times (the model continues the pad RESTs) — see docs/parts.md "empty history".
            for top_p in (TOP_P, 1.0):
                state["notes"] = 0
                torch.manual_seed(seed + k)
                t1 = time.time()
                try:
                    out = sample.generate(model, start, end, inputs=history, controls=controls, top_p=top_p)
                except Runaway:
                    out = []
                    log(f"take {k}: runaway (more than {runaway} notes) at top_p {top_p}")
                secs += time.time() - t1
                got = [(round(a, 3), round(d, 3), p) for a, d, i, p in
                       notes_of(out, CONTROL_OFFSET, NOTE_OFFSET, TIME_OFFSET, DUR_OFFSET, MAX_PITCH, MAX_INSTR, TIME_RESOLUTION)
                       if i == tinstr and start - 1e-9 <= a < end]
                if got:
                    break
                log(f"take {k}: empty at top_p {top_p}")
            name = f"take-{k}.json"
            with open(os.path.join(out_dir, name + ".tmp"), "w") as f:
                json.dump({"n": k, "seed": seed + k, "secs": round(secs, 1), "notes": [list(n) for n in got]}, f)
            os.replace(os.path.join(out_dir, name + ".tmp"), os.path.join(out_dir, name))
            say({"take": k, "file": name, "notes": len(got), "secs": round(secs, 1)})
    finally:
        sample.instr_logits, sample.add_token = orig_instr, orig_add
    say({"done": True})
    return 0


def toy_request():
    """8 bars at 2 s a bar: a pulse line throughout and a triangle bass in bars 1-2; the triangle is written in bars 3-6."""
    pulse, tri = [], []
    for bar in range(8):
        for beat in range(4):
            t = bar * 2 + beat * 0.5
            pulse.append([t, 0.45, [72, 76, 79, 76][beat] + (2 if bar % 2 else 0)])
    for bar in range(2):
        for beat in range(4):
            tri.append([bar * 2 + beat * 0.5, 0.45, [48, 55, 52, 55][beat]])
    return {"writer": "amt", "takes": 1, "seed": 7, "name": "selftest", "system": "nes",
            "span": {"start": 4.0, "end": 12.0, "bars": 4}, "barStarts": [b * 2.0 for b in range(9)],
            "target": {"index": 1, "lo": 21, "hi": 96},
            "tracks": [{"name": "pulse1", "chip": "pulse", "voice": "square", "drums": False, "notes": pulse},
                       {"name": "triangle", "chip": "triangle", "voice": "triangle", "drums": False, "notes": tri}]}


def main(argv):
    p = argparse.ArgumentParser()
    p.add_argument("--request")
    p.add_argument("--out")
    p.add_argument("--json", action="store_true")  # always on; kept so the flag list matches the bridge
    p.add_argument("--selftest", action="store_true")
    p.add_argument("--check", action="store_true")
    p.add_argument("--future", dest="future", action="store_true", default=True)
    p.add_argument("--no-future", dest="future", action="store_false")
    a = p.parse_args(argv)
    if a.check:
        return check()
    if not a.out:
        log("--out is required")
        return 2
    os.makedirs(a.out, exist_ok=True)
    if a.selftest:
        rc = run(toy_request(), a.out, a.future)
        try:
            with open(os.path.join(a.out, "take-1.json")) as f:
                n = len(json.load(f)["notes"])
        except (OSError, ValueError, KeyError):
            n = 0
        log(f"selftest: {n} notes in the span")
        if rc or n < 1:
            log("selftest FAILED: no notes came out")
            return 1
        return 0
    if not a.request:
        log("--request is required")
        return 2
    with open(a.request) as f:
        req = json.load(f)
    return run(req, a.out, a.future)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
