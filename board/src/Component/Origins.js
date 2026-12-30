// The words of an app and a device are the shared views/origin.mjs, which Claude's line uses too (tools/ear-core.mjs).
// The path is the one spago's output has (output/<Module>/foreign.js), as Bridge/Types/Thread.js explains.
import {deviceKey, deviceNames} from "../../../views/origin.mjs";

const keys = new Map(); // a name's key, worked out once: the chat's rows are looked at on every draw
export const deviceKeyOf = name => {
  let k = keys.get(name);
  if (k === undefined) { if (keys.size > 500) keys.clear(); keys.set(name, k = deviceKey(name)); }
  return k;
};
// [{key, name}] and {key: the name he gave} → {key: words}
export const deviceNamesImpl = devices => names => deviceNames(devices, names);
