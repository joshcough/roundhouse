// Settings' Text size: --ts on <html>, which the served board.css multiplies every px text size by. Set through the
// CSSOM (the CSP refuses a style attribute, not this: Utils/Dom.js setVar).
export const setRootImpl = key => scale => () => {
  try {
    const el = document.documentElement;
    el.style.setProperty("--ts", scale);
    el.setAttribute("data-text-size", key);
    el.classList.toggle("ts-big", Number(scale) > 1); // board.css: the few rows that wrap at the larger steps
  } catch (_) { /* no document (a test) */ }
};
