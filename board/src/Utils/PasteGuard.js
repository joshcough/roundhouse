// To-do #3114: one paste from a dictation app is one paste. Such an app puts his words on the clipboard, presses Command-V,
// asks macOS whether they landed, and presses again when the page was slow to show them (about 0.15 s apart on his Mac,
// up to 0.54 s seen); after 0.3 s it puts the old clipboard back. So his words landed twice, or an old copy landed after
// them. In every text box of the board, for a second after a paste, while he does nothing himself, another paste into the
// same box is not taken:
//   the same words (line ends and outer spaces aside): the app pressing again;
//   other words, within 0.6 s: the old clipboard, back too soon. (No longer than the presses seen: words he dictates next
//   take longer than that to say, and are never turned away. A press after that brings the old copy in, as before.)
// It is taken after all when the first paste is not in the box, so what he said is not lost to that, and when the first
// words are themselves an old copy this has turned away before (then the second ones are his). A key other than
// Command-V, that key held down, a click or a touch ends the second at once.

export const windowMs = 1000, otherMs = 600;
export const trim = t => String(t == null ? "" : t).replace(/\r\n?/g, "\n").trim();
const flat = t => trim(t).replace(/\s+/g, " "); // a one-line box keeps no line ends

export function createGuard() {
  let last = null, key = 0, before = 0, old = null; // last: {box, text, at, key}; key, before: the last two presses of Command-V
  return {
    person() { last = null; },
    pressed(at) { before = key; key = at; },
    // Is this paste taken? `now` and the key times are one clock (ms); `value` is what the box holds.
    paste(box, words, now, value) {
      const text = trim(words);
      if (text === "") return true; // a picture or a file: not this one's business
      // a page that was busy may get to the second press late: the time between the keys counts as well
      const soon = last && last.box === box && (now - last.at <= windowMs || (last.key > 0 && key > last.key && key - last.key <= windowMs));
      // for other words the time between the keys decides, when they are known: two dictations a stuck page gets to at once are both his
      const between = () => key > last.key ? key - last.key : before > 0 ? key - before : now - last.at;
      if (soon && flat(value).includes(flat(last.text)) && (text === last.text || (last.text !== old && between() <= otherMs))) {
        if (text !== last.text) old = text;
        return false; // `last` stays: a third press is measured from the first
      }
      last = {box, text, at: now, key};
      return true;
    },
  };
}

const boxOf = t => {
  const el = t && t.nodeType === 3 ? t.parentElement : t;
  return el && el.closest ? el.closest("textarea, input, message-box, [contenteditable]") : null;
};
const isPaste = e => (e.metaKey || e.ctrlKey) && !e.repeat && (e.key === "v" || e.key === "V" || e.code === "KeyV");
const MODIFIERS = ["Meta", "Control", "Shift", "Alt", "CapsLock", "Fn"];

export const install = () => {
  if (typeof window === "undefined" || window.nrPasteGuard) return;
  const guard = window.nrPasteGuard = createGuard();
  const on = (type, f) => window.addEventListener(type, f, {capture: true, passive: type !== "paste"});
  on("keydown", e => { if (isPaste(e)) guard.pressed(e.timeStamp); else if (!MODIFIERS.includes(e.key)) guard.person(); });
  for (const t of ["pointerdown", "mousedown", "touchstart", "drop", "cut"]) on(t, () => guard.person());
  on("beforeinput", e => { if (!/^insertFromPaste/.test(e.inputType || "")) guard.person(); }); // typed with no key: autocorrect, the system's dictation
  on("paste", e => {
    try {
      const box = boxOf(e.target), c = e.clipboardData;
      if (!box || !c || box.readOnly || box.disabled) return;
      const value = typeof box.value === "string" ? box.value : box.textContent || "";
      if (guard.paste(box, c.getData("text/plain"), performance.now(), value)) return;
      e.preventDefault(); e.stopImmediatePropagation();
    } catch (_) { /* a clipboard the browser will not show: its own to paste */ }
  });
};
