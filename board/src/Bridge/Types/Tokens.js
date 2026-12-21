// The token report's words are the shared views/tokens.mjs (the CLI tools/token-report.mjs uses the same file; thin
// bridge M11). The path is the one spago's output has (output/<Module>/foreign.js is where this file is copied to and
// bundled from), not this file's own place in src/.
import {itemLabel as item, partLabel as part, partHelp as help, METHOD} from "../../../views/tokens.mjs";

export const itemLabel = item;
export const partLabel = part;
export const partHelp = help;
export const methodMeasured = METHOD.measured;
export const methodEstimated = METHOD.estimated;
