// views/settings.mjs: where a bridge setting's value came from, in his words (thin bridge, audit M13). The bridge serves
// each setting's `source` (bridge/settings.mjs settingsView); the board (Bridge/Types/BridgeSettings.js, by FFI) words it
// here. The Swift app has the same words (BridgeAdminView.Setting.fromText). A `from` an older bridge serves still wins.
const FROM_TEXT = {flag: "set by a flag when the bridge starts (change it there)", file: "saved from the board or the app", env: "from the launch agent's setup"};
export const sourceText = source => Object.prototype.hasOwnProperty.call(FROM_TEXT, source) ? FROM_TEXT[source] : "the default";
