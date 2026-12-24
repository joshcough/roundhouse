#!/usr/bin/env node
// tests/helpers/run-bridge-profile.mjs — run-bridge.mjs with extra profile fields from NR_TEST_PROFILE (JSON), for
// tests of a profile setting (board.test.mjs: profile.boardApp, profile.board).
import { main } from "../../bridge/server.mjs";
import { testProfile } from "./test-profile.mjs";
import "./die-with-parent.mjs";

// Most tests and the board's seeds need for-you rows as they were stored before the rule (bare, or with a plain detail);
// tests/todo-for-you.test.mjs sets 0 and holds the rule itself.
process.env.BRIDGE_OLD_FOR_YOU ??= "1";

delete process.env.BRIDGE_MAC_NOTIFY; // an inherited setting never pops a real Mac notification from the suite (tests use --mac-notify)

main(process.argv.slice(2), {...testProfile, ...JSON.parse(process.env.NR_TEST_PROFILE || "{}")});
