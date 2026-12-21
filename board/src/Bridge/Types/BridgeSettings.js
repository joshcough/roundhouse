// Where a setting's value came from, in his words: the shared views/settings.mjs (thin bridge M13; the bridge serves
// only `source`). The path is the one spago's output has (output/<Module>/foreign.js is where this file is copied to and
// bundled from), not this file's own place in src/.
import {sourceText as text} from "../../../views/settings.mjs";

export const sourceText = text;
