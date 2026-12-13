// #2019: this page's own build. The marker's 16 underscores are replaced by the SOURCE hash when the board is built
// (board/tools/stamp.mjs embedBuild); unbuilt (the specs), it reads as "" and the reload bar never shows. One literal
// only: the build refuses a bundle with more or fewer markers.
export const buildStamp = (m => /^[0-9a-f]{16}$/.test(m) ? m : "")("nr-board-build:________________".slice(15));
