// The watchers' groups, their order and a card's words are the shared views/watchers.mjs (thin bridge M8: the bridge
// serves each watcher's group id and the card's settings). The path is the one spago's output has
// (output/<Module>/foreign.js is where this file is copied to and bundled from), not this file's own place in src/.
import {sortWatchers as sort, watcherGroupLabel as label, watcherAbout as about} from "../../../views/watchers.mjs";

export const sortWatchers = sort;
export const watcherGroupLabel = label;
// settings: the card's served settings Json (null: none served)
export const watcherAboutOf = id => settings => about(id, settings);
