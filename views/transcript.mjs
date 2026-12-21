// views/transcript.mjs: the Save transcript file (story #152), made from rows (thin bridge, audit M6). Pure: rows in, Markdown
// out. The board makes the file from the rows GET /v1/board/transcript?rows=1 serves (Utils/Transcript.js loads this file by
// FFI); the bridge uses the same function only to answer an older board that asks for the Markdown itself.
// rows: {kind, id, t (ms), who, text, pics?} oldest first.

const pad = n => String(n).padStart(2, "0");
const at = (t, tz) => { const d = new Date(t + tz * 60000); return {day: d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()), time: pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes())}; };

// A message's single line breaks kept in a Markdown viewer (a line ending in two spaces), outside ``` fences and blank
// lines; a chat message is typed line by line, not as paragraphs.
export function hardBreaks(text) {
  const lines = String(text).split("\n");
  let fence = false;
  return lines.map((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; return l; }
    const next = lines[i + 1];
    return fence || i === lines.length - 1 || !l.trim() || next == null || !next.trim() || /^\s*(```|~~~)/.test(next) || / {2}$/.test(l) ? l : l + "  ";
  }).join("\n");
}

// The file: a title, one line of what it holds, a heading for each day, and each message under its writer and time.
// rows: transcriptRows's, after the cursor and within the caps. → string
export function transcriptMarkdown(rows, {tz = 0, now = Date.now(), continued = false} = {}) {
  const saved = at(now, tz), n = rows.length;
  const zone = "UTC" + (tz < 0 ? "-" : "+") + pad(Math.floor(Math.abs(tz) / 60)) + ":" + pad(Math.abs(tz) % 60);
  const head = [continued ? "# Chat transcript (continued)" : "# Chat transcript", "", "Saved " + saved.day + " " + saved.time + " (times are " + zone + "). " + n + (n === 1 ? " message" : " messages") +
    (n ? ", " + at(rows[0].t, tz).day + " " + at(rows[0].t, tz).time + " to " + at(rows[n - 1].t, tz).day + " " + at(rows[n - 1].t, tz).time : "") +
    (continued ? ". Goes on from this device's last save." : "."), ""];
  const out = [head.join("\n")];
  let day = "";
  for (const r of rows) {
    const w = at(r.t, tz);
    if (w.day !== day) { day = w.day; out.push("## " + day + "\n"); }
    const pics = r.pics ? "\n\n_(" + r.pics + (r.pics === 1 ? " picture" : " pictures") + " not included)_" : "";
    out.push("**" + r.who + "** · " + w.time + "\n\n" + hardBreaks(r.text) + pics + "\n");
  }
  return out.join("\n");
}
