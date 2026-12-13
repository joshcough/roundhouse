// tests/helpers/app-key.mjs — a paired app for a test (bridge/actor.mjs): writes the device's key hash into the bridge's
// state (the same file a real pairing writes) and returns the headers that app sends. The bridge reads the file again
// when it changes, so this works before or after the bridge started.
import path from "node:path";
import {appKeysLoad, appKeysSave, appKeyIssue, APP_KEY_HEADER} from "../../bridge/actor.mjs";

// stateDir: the bridge's state folder (<jobs-dir>/state). → {"x-nr-app", "x-nr-device", "x-nr-app-key"}
export function pairedApp(stateDir, {app = "chat", device = "ipad-1"} = {}) {
  const file = path.join(stateDir, "app-keys.json"), box = appKeysLoad(file);
  const key = appKeyIssue(box, {device, app, name: "test"}, Date.now());
  appKeysSave(file, box);
  return {"x-nr-app": app, "x-nr-device": device, [APP_KEY_HEADER]: key};
}
