// android/tools/www.mjs <www/index.html>: the board's page as the Android app loads it. One change: the app's script
// (android/web/shell.js) goes in before the board's own, so globalThis.nrStandalone is set when board.js starts
// (board/src/Bridge/Link.js reads it). Fails when the page no longer looks as expected, never half-done.
import {readFileSync, writeFileSync} from "node:fs";

export function withShell(html) {
  if (html.includes('src="shell.js"')) return html;
  const at = html.indexOf('<script type="module" src="notify.js"></script>');
  if (at < 0) throw new Error("www.mjs: the board's index.html has no notify.js script tag to put shell.js before");
  return html.slice(0, at) + '<script src="shell.js"></script>\n' + html.slice(at);
}

if (process.argv[2]) {
  const file = process.argv[2];
  writeFileSync(file, withShell(readFileSync(file, "utf8")));
}
