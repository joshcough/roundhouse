// To-do #2244 ("Chat is almost unusable when the keyboard comes up. I get two rows of text"): on a phone, while he types
// in the message box, the board gives the room to the messages and the box. The page gets a class, `phone-typing`, and
// board.css hides the header, the lane bar with the Project row, All / Starred and the hands-free button while it is on;
// they come back when the box lets go. The page is sized to the visual viewport (what the keyboard leaves), measured
// here and handed to the CSS as --vvh / --vvt (the CSSOM: the board's CSP refuses a style attribute, not this).
// When the keyboard goes down and the box still has the focus (the keyboard's ✓ on an iPhone), the box lets go, so
// one tap on it brings the keyboard back; and a tap on Send leaves the focus (and the keyboard) in the box.

export const phoneMax = 500; // px wide: the board's phone layout
export const keyboardMin = 120; // px the visible height drops by: a keyboard (a browser's own bars are less)

// What the page should do now, from what it measured (`m`: the window's width, the visible height, whether the message
// box has the focus, whether this is a touch screen) and the last answer (`prev`, or null). `base` is the tallest
// visible height seen at this width (the keyboard down); a new width (a turn of the phone) starts again.
export function step(prev, m) {
  const same = !!prev && prev.width === m.width;
  const base = same ? Math.max(prev.base, m.height) : m.height;
  const phone = !!m.touch && m.width <= phoneMax;
  const keyboard = phone && base - m.height >= keyboardMin;
  const letGo = phone && !!m.focused && same && prev.keyboard && !keyboard;
  // UI review: typing holds while the keyboard is up, focus or not: a tap on a note's Reply or star moved the focus,
  // the bars came back between the touch and the click, and the click missed
  return {width: m.width, base, keyboard, typing: phone && (!!m.focused || keyboard) && !letGo, letGo};
}

const BOX = "composer";
const SEND = ".compose-row .send";

export function install() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const root = document.documentElement, vv = window.visualViewport || null;
  const touch = () => typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches;
  const box = () => document.getElementById(BOX);
  let st = null;
  const update = () => {
    const height = vv ? vv.height : window.innerHeight;
    const a = document.activeElement;
    const was = st;
    st = step(st, {width: window.innerWidth, height, focused: !!a && a.id === BOX, touch: touch()});
    root.style.setProperty("--vvh", Math.round(height) + "px");
    root.style.setProperty("--vvt", Math.round(vv ? vv.offsetTop : 0) + "px");
    root.classList.toggle("phone-typing", st.typing);
    if (st.letGo) { const b = box(); if (b) b.blur(); }
    // an iPhone can leave the page pushed up after its keyboard goes: put it back
    if (was && was.keyboard && !st.keyboard && (window.scrollY || window.scrollX)) window.scrollTo(0, 0);
  };
  const soon = () => setTimeout(update, 0); // focusout: the focus has not moved yet
  document.addEventListener("focusin", update, true);
  document.addEventListener("focusout", soon, true);
  window.addEventListener("resize", update);
  if (vv) { vv.addEventListener("resize", update); vv.addEventListener("scroll", update); }
  // Send keeps the box (and a phone's keyboard): he types on after a send. The button's mousedown already keeps the
  // focus with a mouse; a touch screen can still move it, so a tap that began in the box gives it back.
  let hadBox = false;
  const onSend = e => !!(e.target && e.target.closest && e.target.closest(SEND));
  document.addEventListener("pointerdown", e => { if (onSend(e)) { const a = document.activeElement; hadBox = !!a && a.id === BOX; } }, true);
  document.addEventListener("click", e => {
    if (!onSend(e) || !hadBox) return;
    hadBox = false;
    const b = box();
    if (b && document.activeElement !== b) b.focus({preventScroll: true});
  });
  update();
}
