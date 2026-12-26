// #527 (docs/plans/2026-12-24-message-box.md): the message box that shows formatting as you type. A custom element that
// answers to what the board and its scripts ask of a text box (value, readOnly, selection, input events), so drafts,
// dictation, replies and the send keys are the same code for both. What it holds is always plain Markdown; the rules
// (Utils/MessageText.js, handed in) say how it looks and what each key does to it.
//
// The browser does the typing: letters, autocorrect, accents and dictation land in the page and are read back; nothing is
// redrawn while text is being composed, and after that only a line whose look changed. What crosses a line or a hidden
// mark (Return, a paste, a cut, undo) is an edit of the text, drawn again. If anything here throws, the box says
// "box-broken" and the board shows the plain text box with the same words (Board BoxBroken).

const TAG = "message-box";
const isText = n => n.nodeType === 3;
const touch = () => navigator.maxTouchPoints > 0;

export const installImpl = R => () => {
  if (typeof customElements === "undefined" || typeof document === "undefined" || customElements.get(TAG)) return;

  class MessageBox extends HTMLElement {
    constructor() {
      super();
      this.m = {text: "", a: 0, b: 0, plain: new Set()};
      this.p = R.parse("");
      this.rows = []; // {el, shape, view} for each line
      this.hist = touch() ? R.createHistory(300, Infinity) : R.createHistory(); this.hist.reset(this.m); // touch: see step
      this.locked = false; this.shift = false; this.pressing = false; this.composing = null; this.mine = false; this.dragged = null;
      this.pasted = null; this.offering = false; this.spare = null; this.kind = "type"; this.failed = false; this.owed = 0; this.tapped = false;
      const on = (type, f) => this.addEventListener(type, this.guard(f));
      on("beforeinput", e => this.before(e)); on("input", e => this.typed(e)); on("keydown", e => this.key(e));
      on("compositionstart", () => { this.composing = {text: this.m.text, plain: this.m.plain, p: this.p}; this.hist.caret(this.m.a, this.m.b); });
      on("compositionend", () => this.composed());
      on("paste", e => this.paste(e)); on("copy", e => this.copy(e, false)); on("cut", e => this.copy(e, true));
      on("dragstart", e => { this.dragged = R.widen(this.p, this.m.a, this.m.b); e.dataTransfer.setData("text/plain", this.m.text.slice(...this.dragged)); });
      on("dragend", () => { this.dragged = null; }); on("drop", e => this.dropped(e));
      on("pointerdown", e => { this.pressing = true; this.tapped = e.pointerType === "touch"; });
      on("focus", () => { if (!this.pressing) this.select_(this.m.a, this.m.b); });
      on("blur", () => { this.tapped = false; this.hist.stop(); this.reveal(); });
      this.moved = this.guard(() => this.selected());
      this.released = this.guard(() => { if (this.pressing) { this.pressing = false; this.selected(); this.reveal(); } });
    }

    connectedCallback() {
      for (const [k, v] of [["role", "textbox"], ["aria-multiline", "true"], ["tabindex", "0"], ["autocapitalize", "sentences"], ["spellcheck", "true"]]) if (!this.hasAttribute(k)) this.setAttribute(k, v);
      this.editable();
      document.addEventListener("selectionchange", this.moved);
      for (const t of ["pointerup", "touchend", "touchcancel"]) document.addEventListener(t, this.released, true);
      this.guard(() => this.draw())();
    }

    disconnectedCallback() {
      document.removeEventListener("selectionchange", this.moved);
      for (const t of ["pointerup", "touchend", "touchcancel"]) document.removeEventListener(t, this.released, true);
      this.pressing = false; this.composing = null;
    }

    // ---- as a text box

    get value() { return this.m.text; }
    set value(v) {
      const text = R.normal(v);
      if (text === this.m.text) return;
      this.m = {text, a: text.length, b: text.length, plain: new Set()};
      this.composing = null;
      this.hist.reset(this.m); this.owed = 0;
      this.offer(null);
      this.guard(() => {
        this.draw();
        if (this.focused()) { this.select_(text.length, text.length); this.renew(); }
        if (this.locked) this.scrollTop = this.scrollHeight; // dictation writes the box: its newest words stay in view
      })();
    }
    // Touch: words changed by the page, not by a key (a send empties the box). The keyboard goes on from the old ones: no
    // capital, and nothing corrected in the first word. A box newly entered starts it afresh, so the focus goes to
    // another one and back, at once: the keyboard stays up and no key is lost. (A plain text box has this from WebKit.)
    renew() {
      if (!touch()) return;
      setTimeout(this.guard(() => {
        if (!this.focused() || this.locked || this.composing) return;
        const other = document.createElement("textarea");
        other.tabIndex = -1; other.setAttribute("aria-hidden", "true");
        other.style.cssText = "position: fixed; top: 0; left: 0; width: 1px; height: 1px; opacity: 0; font-size: 16px"; // 16: iOS zooms in on less
        document.body.append(other);
        other.focus({preventScroll: true});
        this.focus({preventScroll: true});
        other.remove();
      }), 0);
    }

    get readOnly() { return this.locked; }
    set readOnly(v) { if (this.locked !== !!v) { this.locked = !!v; if (this.isConnected) this.editable(); } }
    get selectionStart() { return this.m.a; }
    get selectionEnd() { return this.m.b; }
    setSelectionRange(a, b) {
      const n = this.m.text.length;
      this.m = {...this.m, a: Math.min(a, b, n), b: Math.min(Math.max(a, b), n)};
      if (this.focused()) { this.select_(this.m.a, this.m.b); this.show(); }
    }
    select() { this.focus(); this.setSelectionRange(0, this.m.text.length); }

    editable() {
      if (this.locked) { this.setAttribute("contenteditable", "false"); this.setAttribute("aria-readonly", "true"); return; }
      this.removeAttribute("aria-readonly");
      this.setAttribute("contenteditable", "plaintext-only");
      if (this.contentEditable !== "plaintext-only") this.setAttribute("contenteditable", "true");
    }

    focused() { return document.activeElement === this; }

    guard(f) {
      return e => {
        if (this.failed) return undefined;
        try { return f(e); } catch (err) {
          this.failed = true;
          console.error("message-box", err);
          try { if (this.rows.length) this.m = {...this.m, text: this.read().join("\n")}; } catch (_) { /* the last text it knew */ }
          this.tell();
          queueMicrotask(() => this.dispatchEvent(new CustomEvent("box-broken", {bubbles: true})));
          return undefined;
        }
      };
    }

    tell() { this.mine = true; try { this.dispatchEvent(new InputEvent("input", {bubbles: true})); } finally { this.mine = false; } }

    // ---- drawing

    draw() {
      const p = this.p = R.parse(this.m.text, this.m.plain), n = p.lines.length;
      const want = p.lines.map((_, i) => { const view = R.view(p, i); return {view, shape: R.shape(view)}; });
      const old = this.rows, same = (r, w) => r.shape === w.shape;
      // the page may hold more or less than the lines drawn last (an edit of the browser's own): then all of them again
      const whole = this.childNodes.length === old.length && old.every((r, i) => this.childNodes[i] === r.el);
      if (!whole) { for (const r of old) r.shape = null; }
      let head = 0, tail = 0;
      const most = Math.min(old.length, n);
      while (head < most && same(old[head], want[head])) head++;
      while (tail < most - head && same(old[old.length - 1 - tail], want[n - 1 - tail])) tail++;
      let drawn = !whole;
      const rows = want.map((w, i) => {
        const was = i < head ? old[i] : i >= n - tail ? old[old.length - (n - i)] : i < old.length - tail ? old[i] : null;
        const el = was ? was.el : document.createElement("div");
        if (!was || was.shape !== w.shape) {
          if (!was || shapeOf(el) !== w.shape) { build(el, w.view); drawn = true; }
        }
        return {el, ...w};
      });
      if (!whole || n !== old.length) {
        const keep = new Set(rows.map(r => r.el));
        for (const c of [...this.childNodes]) if (!keep.has(c)) c.remove();
        rows.forEach((r, i) => { if (this.childNodes[i] !== r.el) this.insertBefore(r.el, this.childNodes[i] || null); });
        drawn = true;
      }
      this.rows = rows;
      this.classList.toggle("blank", this.m.text === "");
      return drawn;
    }

    // The lines as the page has them now, after the browser typed.
    read() {
      const kids = this.childNodes;
      const known = kids.length === this.rows.length && this.rows.every((r, i) => kids[i] === r.el);
      if (known) return this.rows.map(r => lineText(r.el));
      const out = []; let loose = null;
      for (const k of kids) {
        if (k.nodeType === 1 && k.localName === "div") { if (loose !== null) out.push(loose); loose = null; out.push(lineText(k)); }
        else loose = (loose || "") + (isText(k) ? k.data : k.localName === "br" ? "\n" : lineText(k));
      }
      if (loose !== null) out.push(loose.replace(/\n$/, ""));
      return out.length ? out : [""];
    }

    // ---- where he is

    // The place (node, off) in the text; `texts` are the lines on the page.
    offset(node, off, texts) {
      const kids = [...this.childNodes];
      let i, inner = 0;
      if (node === this) { i = off; if (i >= kids.length) return texts.join("\n").length; }
      else {
        let top = node;
        while (top.parentNode !== this) top = top.parentNode;
        i = kids.indexOf(top);
        const w = document.createTreeWalker(top, 4);
        const edge = isText(node) ? null : node.childNodes[off] || null;
        for (let t = isText(top) ? top : w.nextNode(); t; t = w.nextNode()) {
          if (t === node) { inner += off; break; }
          if (!isText(node) && (edge ? edge === t || edge.contains(t) || edge.compareDocumentPosition(t) & 4 : !node.contains(t) && node.compareDocumentPosition(t) & 4)) break;
          inner += t.data.length;
        }
      }
      let at = 0;
      for (let k = 0; k < i && k < texts.length; k++) at += texts[k].length + 1;
      return at + Math.min(inner, (texts[i] || "").length);
    }

    selection(texts) {
      const s = document.getSelection();
      if (!s || !s.rangeCount || !this.contains(s.anchorNode) || !this.contains(s.focusNode)) return null;
      const x = this.offset(s.anchorNode, s.anchorOffset, texts), y = s.isCollapsed ? x : this.offset(s.focusNode, s.focusOffset, texts);
      return {a: Math.min(x, y), b: Math.max(x, y)};
    }

    // The place on the page for an offset: a letter he can see beside it, or the line itself when it has none.
    place(at) {
      const i = R.lineAt(this.p, at), el = this.rows[i].el, w = document.createTreeWalker(el, 4);
      let left = at - this.p.lines[i].at;
      for (let t = w.nextNode(); t; t = w.nextNode()) {
        if (left <= t.data.length && !hidden(t)) return [t, left];
        left -= t.data.length;
        if (left < 0) left = 0;
      }
      const br = el.querySelector("br");
      return br ? [br.parentNode, [...br.parentNode.childNodes].indexOf(br)] : [el, el.childNodes.length];
    }

    select_(a, b) {
      this.reveal();
      const s = document.getSelection(), [n1, o1] = this.place(a), [n2, o2] = a === b ? [n1, o1] : this.place(b);
      if (s.anchorNode === n1 && s.anchorOffset === o1 && s.focusNode === n2 && s.focusOffset === o2) return;
      s.setBaseAndExtent(n1, o1, n2, o2);
    }

    selected() {
      if (this.composing || !this.focused() || this.locked) return;
      const at = this.selection(this.p.lines.map(l => l.src));
      if (!at) return;
      if (at.a === at.b) at.a = at.b = R.seen(this.p, at.a);
      const end = !this.pressing && !this.tapped && at.a === at.b && at.a !== this.m.a + 1 ? (this.past(at.a) || {}).end : null; // (one step on: an arrow, inside the mark first)
      if (end != null) at.a = at.b = end;
      if (at.a === this.m.a && at.b === this.m.b) return;
      if (this.spare === this.m.text && at.a > 0 && !this.pressing) { // the line an arrow made over a block, left empty: gone again
        this.spare = null;
        this.back({...this.hist.undo(), a: at.a - 1, b: at.b - 1});
        return;
      }
      this.m = {...this.m, ...at};
      this.hist.stop();
      if (end != null) this.select_(end, end); else this.reveal();
    }

    // A line that ends in a bold word: the page has one place for the caret at its end, before the hidden closing mark. He
    // means the line's end, so what he writes there comes after the mark. Null: anywhere else, or the mark shows.
    past(at) {
      const i = R.lineAt(this.p, at), l = this.p.lines[i], look = this.rows[i].el.lastElementChild;
      let inner = l.end, n = l.kind === "code" ? null : l.nodes[l.nodes.length - 1];
      while (n && n.k !== "text" && n.b === inner) { inner -= n.m; n = n.kids[n.kids.length - 1]; }
      return inner < l.end && at >= inner && look && !look.classList.contains("on") ? {inner, end: l.end} : null;
    }
    goPast() {
      const to = this.m.a === this.m.b ? this.past(this.m.a) : null;
      if (to) this.m = {...this.m, a: to.end, b: to.end};
      return !!to;
    }

    // The marks he is beside are shown, so the caret is always next to a letter that is there; the rest are hidden. While
    // a finger or the mouse is down nothing moves under it, nor after a tap until a key is pressed: iOS puts the caret at a
    // word's edge, so in a narrow box every tap on a bold word would move the lines he is aiming at.
    reveal() {
      if (this.pressing || this.composing || this.tapped) return;
      const {a, b} = this.m, on = new Set();
      if (this.focused()) {
        for (let i = R.lineAt(this.p, a), z = R.lineAt(this.p, b); i <= z && i < this.rows.length; i++) {
          const {el, view} = this.rows[i], spans = el.querySelectorAll(".fmt");
          if (/ fence/.test(view.cls)) { if (a === b) on.add(el); continue; }
          let k = 0;
          const walk = kids => { for (const v of kids) if (v.cls && v.cls.startsWith("fmt")) { const s = spans[k++]; if (s && v.a <= b && v.b >= a) on.add(s); walk(v.kids); } };
          walk(view.kids);
        }
      }
      for (const el of this.querySelectorAll(".on")) if (!on.has(el)) el.classList.remove("on");
      for (const el of on) el.classList.add("on");
    }

    show() { // the caret in view, inside the box
      if (this.scrollHeight <= this.clientHeight) return;
      const r = this.caretBox(), v = this.getBoundingClientRect();
      if (r.bottom > v.bottom - 8) this.scrollTop += r.bottom - v.bottom + 8;
      else if (r.top < v.top + 8) this.scrollTop -= v.top + 8 - r.top;
    }

    caretBox() {
      const [node, off] = this.place(this.m.b), r = document.createRange();
      r.setStart(node, off); r.collapse(true);
      const box = r.getClientRects()[0];
      return box || this.rows[R.lineAt(this.p, this.m.b)].el.getBoundingClientRect();
    }

    // ---- changes

    // The text after an edit, whoever made it: `kind` "type" and "delete" run together in the history, others are a step.
    change(e, a, b, kind, from = this) {
      const was = R.looks(from.p), mapped = R.mapSet(from.m ? from.m.plain : from.plain, e);
      const text = R.applyEdit(from.p.text, e);
      this.spare = null; // an arrow's own line (key) that he has written on since is his
      if (this.pasted) this.offer(kind === "paste" ? null : this.mapPasted(e));
      this.m = {text, a, b, plain: mapped};
      const drawn = this.draw();
      if (kind === "type") {
        const known = new Set(was.map(x => R.mapAt(x, e)));
        const fresh = R.looks(this.p).filter(x => !known.has(x));
        if (fresh.length) { // a look appeared: the plain characters are a step of their own, for undo to come back to
          this.hist.push({...this.m, plain: new Set([...mapped, ...fresh])}, "type", Date.now());
          this.hist.push(this.m);
          this.owed++;
          this.step();
          return drawn;
        }
      }
      if (this.owed) this.step(); // still typing: later
      this.fresh = this.hist.push(this.m, kind === "type" || kind === "delete" ? (touch() ? "type" : kind) : null, Date.now());
      return drawn;
    }

    edit(e, kind) {
      if (e.del === 0 && e.ins === "") { this.m = {...this.m, a: e.caret, b: e.caret}; this.select_(e.caret, e.caret); this.show(); return; }
      this.hist.caret(this.m.a, this.m.b);
      this.change(e, e.caret, e.caret, kind);
      this.select_(e.caret, e.caret);
      this.show();
      this.tell();
      if (this.fresh) this.owed++;
      this.step();
    }

    // Touch: the system's own Undo (the bar over an iPad's keyboard, a shake, three fingers) takes back a step the browser
    // made, and is dead with none left. `before` answers each with a step of ours, so there must be as many of the
    // browser's: a typing run is one in both (hist), and for a step the box made itself (a Return, a paste, a look) the
    // browser makes one here, a space it types, drawn over at once. In a pause, so the keyboard is not in a word.
    step(ms = 300) {
      if (!touch()) return; // on a computer Undo is a key (key), which asks nobody
      clearTimeout(this.waiting);
      this.waiting = setTimeout(this.guard(() => {
        if (!this.owed || this.composing || this.locked || !this.focused()) return;
        const {a, b} = this.m;
        this.select_(a > 0 ? a - 1 : a + 1, b); this.select_(a, b); // ends the browser's typing run: else the space joins it
        this.browser(() => document.execCommand("insertText", false, " "));
        this.draw();
        this.select_(a, b);
        if (--this.owed) this.step(100); // each in a turn of its own, or the system takes them back together
      }), ms);
    }

    // An edit of the browser's own, none of the text's: drawn over at once by the caller.
    browser(f) {
      this.mine = true;
      try { f(); } finally { this.mine = false; }
      for (const r of this.rows) r.shape = null;
    }

    back(state) {
      if (!state) return;
      this.m = state;
      this.offer(null);
      this.draw();
      this.select_(state.a, state.b);
      this.show();
      this.tell();
      this.owed = 0;
    }

    before(e) {
      if (this.mine) return;
      const tapped = this.tapped, type = e.inputType || "";
      if (this.locked) { e.preventDefault(); return; }
      if (type === "historyUndo" || type === "historyRedo") { e.preventDefault(); this.back(type === "historyUndo" ? this.hist.undo() : this.hist.redo()); return; }
      if (type.startsWith("format")) { e.preventDefault(); return; }
      this.kind = type.startsWith("delete") ? "delete" : "type";
      if (this.composing || e.isComposing || !e.cancelable) { this.tapped = false; return; }
      this.selected();
      this.tapped = false;
      const out = tapped && !type.startsWith("delete") && this.goPast();
      this.hist.caret(this.m.a, this.m.b);
      const {a, b} = this.m, p = this.p, last = tapped && a === b && type === "deleteContentBackward" ? this.past(a) : null;
      if (last) { // he sees the word's last letter there, not the mark
        e.preventDefault(); this.edit(R.replace(p, last.inner - R.lastLetter(p.text, last.inner), last.inner), "delete");
        return;
      }
      if (type === "insertParagraph" || type === "insertLineBreak") {
        e.preventDefault();
        if (a !== b) this.edit(R.replace(p, a, b, "\n"), "return");
        else this.edit(R.newline(p, a, this.shift), "return");
        return;
      }
      const range = e.getTargetRanges ? e.getTargetRanges()[0] : null;
      if (type.startsWith("delete")) {
        const special = a !== b ? null : type.endsWith("Forward") ? R.deleteForward(p, a) : R.backspace(p, a);
        if (special) { e.preventDefault(); this.edit(special, "cut"); return; }
        const l = p.lines[R.lineAt(p, a)], forward = type.endsWith("Forward");
        if (a === b && a === (forward ? l.end : l.at)) { // two lines become one: ours, or the browser writes a style on the joined words
          e.preventDefault();
          if (forward ? a < p.text.length : a > 0) this.edit(R.replace(p, forward ? a : a - 1, forward ? a + 1 : a), "delete");
          return;
        }
        if (a === b && type === "deleteContentForward") { e.preventDefault(); this.edit({at: a, del: R.nextLetter(p.text, a), ins: "", caret: a}, "delete"); return; }
        if (a === b && type === "deleteContentBackward" && !(range && within(range))) { // beside a hidden mark, or no word from the browser: it would take the mark too
          const n = R.lastLetter(p.text, a);
          e.preventDefault(); this.edit({at: a - n, del: n, ins: "", caret: a - n}, "delete");
          return;
        }
        if (a === b && (!range || within(range))) return;
        const texts = p.lines.map(l => l.src);
        const [x, y] = a !== b ? [a, b] : R.sparing(p, this.offset(range.startContainer, range.startOffset, texts), this.offset(range.endContainer, range.endOffset, texts));
        e.preventDefault();
        if (y > x) this.edit(R.replace(p, x, y), a !== b ? "cut" : "delete");
        return;
      }
      if (type === "insertText" || type === "insertReplacementText") {
        const data = e.data != null ? e.data : e.dataTransfer ? e.dataTransfer.getData("text/plain") : null;
        const l = p.lines[R.lineAt(p, a)];
        if (l.kind === "code") {
          // code stays as typed: no autocorrect (the keyboard has the word selected and would type its space over it), no
          // curly quotes or long dash for his own
          if (type === "insertReplacementText") { e.preventDefault(); this.m = {...this.m, a: b, b}; this.select_(b, b); return; }
          const as = data == null ? data : R.straight(data);
          if (as !== data) { e.preventDefault(); this.edit(a === b ? {at: a, del: 0, ins: as, caret: a + as.length} : R.replace(p, a, b, as), "type"); return; }
        }
        if (type === "insertReplacementText" && range && a !== b && range.startContainer === range.endContainer && isText(range.startContainer) && range.startContainer.parentElement.classList.contains("ln")) return; // a corrected word, alone on its line too
        const listStart = (l.kind === "bullet" || l.kind === "number") && l.body === l.end;
        if (data == null || (a === b && !listStart && !out) || (range && within(range) && a !== b && !hidden(range.startContainer))) return; // the browser's
        e.preventDefault();
        if (a === b) this.edit({at: a, del: 0, ins: data, caret: a + data.length}, "type");
        else this.edit(R.replace(p, a, b, R.normal(data)), "over");
      }
    }

    // The browser changed the page: read it back.
    typed(e) {
      if (this.mine) { if (e.isTrusted) e.stopImmediatePropagation(); return; } // the browser's word of a step made here (step): no change
      if (this.locked) return;
      const texts = this.read(), text = R.normal(texts.join("\n"));
      if (text === this.m.text && !e.isTrusted) return;
      const at = this.selection(texts) || {a: Math.min(this.m.a, text.length), b: Math.min(this.m.b, text.length)};
      if (this.composing) { this.m = {...this.m, text, ...at}; this.classList.toggle("blank", text === ""); return; } // read, never redrawn
      this.settle(text, at, this);
    }

    composed() {
      const from = this.composing;
      this.composing = null;
      if (!from) return;
      const texts = this.read(), text = R.normal(texts.join("\n"));
      const at = this.selection(texts) || {a: text.length, b: text.length};
      this.kind = "type";
      const told = this.m.text;
      if (text !== from.text) this.settle(text, at, from);
      else { this.m = {...this.m, text, ...at, plain: from.plain}; this.draw(); this.reveal(); }
      if (told !== text) this.tell();
    }

    settle(text, at, from) {
      const was = from.p.text;
      const e = R.diff(was, text, at.a);
      const drawn = text === was ? (this.m = {...this.m, ...at}, this.draw()) : this.change(e, at.a, at.b, this.kind, from);
      if (drawn) this.select_(at.a, at.b); else this.reveal();
    }

    key(e) {
      this.shift = e.shiftKey; if (/^(Arrow|Home|End)/.test(e.key)) this.tapped = false;
      if (this.locked || e.isComposing || e.keyCode === 229) return;
      const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
      if (mod && !e.altKey && (k === "z" || (k === "y" && e.ctrlKey))) {
        e.preventDefault(); e.stopPropagation();
        this.back(k === "y" || e.shiftKey ? this.hist.redo() : this.hist.undo());
        return;
      }
      if (mod || e.altKey) return;
      this.selected();
      const {a, b} = this.m;
      if (e.key === "Tab" && !e.shiftKey && a === b && this.p.lines[R.lineAt(this.p, a)].kind === "code") { // in code Tab is an indent, not a step to Send; Shift-Tab and Escape still leave
        e.preventDefault(); e.stopPropagation();
        this.edit({at: a, del: 0, ins: "  ", caret: a + 2}, "type");
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && R.takesReturn(this.p, a)) { e.stopImmediatePropagation(); return; } // a line, not a send (Board ComposerKey never hears it)
      if (a !== b || e.shiftKey || !/^Arrow/.test(e.key)) return;
      const down = e.key === "ArrowDown" || e.key === "ArrowRight", l = this.p.lines[R.lineAt(this.p, a)];
      const edge = e.key === "ArrowRight" ? a === l.end : e.key === "ArrowLeft" ? a === l.at : this.outerLine(l, down);
      const go = edge ? R.leaveCode(this.p, a, down) : null;
      if (go) { e.preventDefault(); this.edit(go, "leave"); this.spare = down ? null : this.m.text; }
    }

    outerLine(l, down) { // is the caret on the last (first) line of a wrapped line of code?
      const c = this.caretBox(), r = this.rows[this.p.lines.indexOf(l)].el.getBoundingClientRect(), h = c.height || 16;
      return down ? c.bottom > r.bottom - h : c.top < r.top + h;
    }

    // ---- the clipboard: always the plain Markdown

    paste(e) {
      if (this.locked) { e.preventDefault(); return; }
      const c = e.clipboardData, types = c ? [...c.types] : [];
      let t = types.includes("text/plain") ? c.getData("text/plain") : "";
      if (t === "" && types.includes("text/html")) t = new DOMParser().parseFromString(c.getData("text/html"), "text/html").body.textContent || "";
      if (t === "") return; // files alone are the board's (Board ComposerPaste); a clipboard it will not show is the browser's
      e.preventDefault();
      this.composing = null;
      this.selected();
      if (this.tapped) { this.tapped = false; this.goPast(); }
      this.put(R.normal(t), this.m.a, this.m.b);
    }

    put(t, a, b) {
      const code = this.p.lines[R.lineAt(this.p, a)].kind === "code";
      const e = R.replace(this.p, a, b, t);
      this.edit(e, "paste");
      if (!code && R.codeLike(t)) this.offer([e.at, e.at + t.length]);
    }

    copy(e, cut) {
      this.selected();
      const {a, b} = this.m;
      if (a === b || !e.clipboardData) return;
      const [x, y] = R.widen(this.p, a, b);
      e.preventDefault();
      e.clipboardData.setData("text/plain", this.m.text.slice(x, y));
      if (cut && !this.locked) this.edit(R.replace(this.p, a, b), "cut");
    }

    dropped(e) {
      const d = e.dataTransfer;
      if (!d || [...d.types].includes("Files") || this.locked) return;
      const t = R.normal(d.getData("text/plain"));
      const at = document.caretPositionFromPoint ? (p => p && [p.offsetNode, p.offset])(document.caretPositionFromPoint(e.clientX, e.clientY)) : (r => r && [r.startContainer, r.startOffset])(document.caretRangeFromPoint(e.clientX, e.clientY));
      e.preventDefault();
      if (t === "" || !at || !this.contains(at[0])) return;
      const to = this.offset(at[0], at[1], this.p.lines.map(l => l.src));
      const from = this.dragged;
      this.dragged = null; this.pressing = false;
      if (from && !e.altKey) {
        const go = R.move(this.p, from[0], from[1], to);
        this.focus();
        if (go) this.edit(go, "move");
        return;
      }
      this.focus();
      this.put(t, to, to);
    }

    // ---- "Make it a code block", for the text just pasted, while it is still as pasted

    mapPasted(e) {
      const [x, y] = this.pasted;
      if (e.at > x && e.at < y || e.at + e.del > x && e.at < y) return null; // changed inside: his own text now
      return e.at + e.del <= x ? [x - e.del + e.ins.length, y - e.del + e.ins.length] : [x, y];
    }
    offer(range) {
      this.pasted = range;
      if (!!range === this.offering) return;
      this.offering = !!range;
      queueMicrotask(() => this.dispatchEvent(new CustomEvent("box-offer")));
    }
    makeCode() {
      if (!this.pasted || this.locked) return;
      const [a, b] = this.pasted;
      this.offer(null);
      this.focus({preventScroll: true});
      this.edit(R.wrapCode(this.m.text, a, b), "wrap");
      this.renew();
    }
  }

  // The shape of a line as the page has it, to compare with the one it should have (Utils/MessageText.js shape): `on` is
  // not part of it, and neighbouring text nodes are one.
  const shapeOf = el => el.className.replace(/ on$/, "") + "|" + (el.dataset.nest || 0) + "|" + (el.dataset.info || "") + "|" + kidsOf(el);
  const kidsOf = el => [...el.childNodes].map(k => isText(k) ? k.data : k.localName === "br" ? (el.textContent === "" || k === el.lastChild && hiddenOnly(el) ? "" : "\n") : k.localName === "span" ? "\u0001" + k.className.replace(/ on$/, "") + "\u0002" + kidsOf(k) + "\u0003" : "?" + kidsOf(k)).join("");
  const hiddenOnly = el => [...el.childNodes].every(k => k.localName === "br" || (k.classList && k.classList.contains("hid")));
  const build = (el, view) => {
    el.className = view.cls;
    if (/ code/.test(view.cls)) el.setAttribute("spellcheck", "false"); else el.removeAttribute("spellcheck"); // no red lines under code
    if (view.nest) el.dataset.nest = view.nest; else delete el.dataset.nest;
    if (view.info) el.dataset.info = view.info; else delete el.dataset.info;
    const make = k => {
      if (typeof k === "string") return document.createTextNode(k);
      const s = document.createElement("span");
      s.className = k.cls; s.append(...k.kids.filter(x => x !== "").map(make));
      return s;
    };
    const kids = view.kids.map(make);
    if (!kids.some(k => !(k.classList && k.classList.contains("hid")))) kids.push(document.createElement("br")); // a line needs something to stand on
    el.replaceChildren(...kids);
  };
  const lineText = el => {
    if (!el.querySelector("br, div")) return el.textContent;
    let out = "";
    const walk = n => { for (const k of n.childNodes) if (isText(k)) out += k.data; else if (k.localName === "br") out += "\n"; else { if (k.localName === "div" && out !== "") out += "\n"; walk(k); } };
    walk(el);
    return out.replace(/\n$/, ""); // the browser's own last <br> only holds the line open
  };
  const hidden = t => { const mk = t.parentElement && t.parentElement.closest(".mk"); return !!mk && (mk.classList.contains("hid") || !mk.parentElement.classList.contains("on")); };
  const within = r => r.startContainer === r.endContainer && isText(r.startContainer) && r.endOffset - r.startOffset < r.startContainer.data.length;

  customElements.define(TAG, MessageBox);
};

// Can this page run it at all? (No: the plain text box, as if the setting were off.)
export const available = () => typeof customElements !== "undefined" && !!customElements.get(TAG) && typeof InputEvent !== "undefined" && "getTargetRanges" in InputEvent.prototype;
export const offering = () => { const el = document.getElementById("composer"); return !!(el && el.offering); };
export const closeOffer = () => { const el = document.getElementById("composer"); if (el && el.offer) el.offer(null); };
export const makeCode = () => { const el = document.getElementById("composer"); if (el && el.makeCode) el.makeCode(); };
// The box that takes the place of the other keeps the caret when he was in it (the setting, or a box that broke).
export const refocus = () => requestAnimationFrame(() => { const el = document.getElementById("composer"); if (el) el.focus({preventScroll: true}); });
