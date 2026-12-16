// tests/helpers/test-profile.mjs — a neutral profile for bridge.test.mjs:
// no app-specific prompts, just enough shape for the server to build a
// system prompt and start. Nothing here is a real app's own convention.
export const testProfile = {
  label: "roundhouse-test",
  repo: process.cwd(),
  stateDirName: ".roundhouse-test",
  macNotify: "off", // no Mac notifications from the suite's bridges; tests/notify.test.mjs uses --mac-notify on and a fake
  selfUpdate: "off", // no suite bridge ever runs ~/bin/update-bridges.sh after a merge (bridge/reports.mjs; tests set BRIDGE_SELF_UPDATE)
  awake: "off", // no caffeinate from the suite's bridges; tests/awake.test.mjs turns it on with --awake on and a fake
  sys: {
    common: "You are a test assistant.",
    read: "Read-only test mode.",
    full: "Full test mode.",
    link: "No terminal to link in a test.",
    "doc-chat": "Doc chat test mode.", // the text of the tests' chat add-on (tests/fixtures/addons-chat/doc-chat: ctx.sys)
    route: "ROUTE TEST RULE: never volunteer what a file says.",
  },
};
