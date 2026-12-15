// board/tools/text-scale.mjs: Settings' Text size (to-do #760). board.css is written in plain px; the build (stamp.mjs)
// passes it through scaleText, which multiplies every px text size by the page's --ts (set on <html> by
// board/src/Utils/TextSize, 1 when nothing is chosen), so a new rule grows with the setting without anyone
// remembering to. What it rewrites, in every rule: `font-size: 12px`, `line-height: 18px` and the size (and px line
// height) inside a `font:` shorthand. What it leaves: sizes that are not plain px (`max(16px, 1em)`, em, unitless line
// heights) and the graph's SVG text (`.graph … text`): its boxes are laid out in px by Graph.Layout, so board.css
// zooms the whole drawing instead.
const VAR = "var(--ts, 1)";
const scaled = px => `calc(${px}px * ${VAR})`;
const NUM = "(\\d*\\.?\\d+)";

// The SVG text of a graph: the drawing is scaled as a whole.
export const fixedSelector = sel => /\.graph\b[^,{]*\btext\b/.test(sel);

export function scaleDeclarations(body) {
  return body
    .replace(new RegExp(`(^|[;{\\s])(font-size|line-height):\\s*${NUM}px(?=\\s*(?:!important\\s*)?(?:;|$))`, "g"), (_, lead, prop, n) => `${lead}${prop}: ${scaled(n)}`)
    .replace(/(^|[;{\s])font:\s*([^;]+)/g, (all, lead, value) => {
      const m = new RegExp(`(^|\\s)${NUM}px(?:/${NUM}px)?(?=[\\s/])`).exec(value);
      if (!m) return all; // inherit, or a size that is not px
      const size = scaled(m[2]) + (m[3] ? "/" + scaled(m[3]) : "");
      return `${lead}font: ${value.slice(0, m.index)}${m[1]}${size}${value.slice(m.index + m[0].length)}`;
    });
}

// Every innermost `selector { declarations }` block (a rule inside @media is one too).
export function scaleText(css) {
  return css.replace(/([^{}]*)\{([^{}]*)\}/g, (all, sel, body) => fixedSelector(sel) ? all : `${sel}{${scaleDeclarations(body)}}`);
}

// The px text sizes scaleText would still leave unscaled outside the graph's SVG text (a test's net: none in board.css).
export function unscaled(css) {
  const out = [];
  css.replace(/([^{}]*)\{([^{}]*)\}/g, (all, sel, body) => {
    if (fixedSelector(sel)) return all;
    for (const m of body.matchAll(/(?:^|[;{\s])(font-size|line-height|font):\s*([^;]+)/g)) {
      if (m[1] === "font" ? /(^|\s)\d*\.?\d+px/.test(m[2]) : /^\d*\.?\d+px/.test(m[2].trim())) out.push(`${sel.trim().split("\n").pop()} { ${m[1]}: ${m[2].trim()} }`);
    }
    return all;
  });
  return out;
}
