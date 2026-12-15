# Roundhouse: notes for a Claude working in this repo

- Built files are made on main only. Change the sources (`board/`, `swift/`, `tests/fixtures`, `tests/contract`) and
  never commit `bridge/board/` or `app/vendor/Board`, `app/vendor/BridgeChat`, `app/vendor/tests`. You can still run
  `cd board && npm run build` (or `app/tools/bridgechat-sync.sh --ensure`) to try a change, but before committing run
  `node tools/built-files.mjs --restore`. After the merge, CI rebuilds them on main, and `tools/live.sh --build`
  rebuilds them in `live`. `node tools/built-files.mjs --guard` (in the suite, and CI on every PR) fails when a branch
  changes one. Do not merge main in again just to rebuild them.
- Changelog: add `changelog.d/<branch>.md` (`app/changelog.d/<branch>.md` for the app) with `- ` lines. Never add a
  line under "Unreleased" in CHANGELOG.md.
- Whole suite: `nice -n 15 tools/test-clean-home.sh`. See docs/setup.md, "The live branch" and "Generated files and the
  changelog".
