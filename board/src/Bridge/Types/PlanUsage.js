// The plan window's label and order are the shared views/plan-usage.mjs (the bridge's pace words and the status line
// tool use the same file). The path is the one spago's output has (output/<Module>/foreign.js is where this file is
// copied to and bundled from), not this file's own place in src/.
import {windowLabel as label, windowRank as rank, restartWords as words, paceTone as tone, paceSays as says, dayClock as day} from "../../../views/plan-usage.mjs";

export const windowLabel = key => period => label(key, period);
export const windowRank = rank;
export const paceTone = used => gone => tone({used, gone});
export const paceSays = says;
export const dayClock = tz => now => ms => day({ms, now, tz});
export const restartWords = tz => now => usedNow => r => words({restartedAt: r.at, endsAt: r.endsAt, usedNow, now, tz});
