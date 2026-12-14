#!/usr/bin/env node
// tests/helpers/run-bridge.mjs — spawnable CLI entry for bridge.test.mjs:
// the library's own main() with the neutral test profile. Mirrors what a
// real app's bridge shim looks like (import main + its own profile, call
// main(process.argv, profile)) — see bridge/server.mjs's "profile shape".
import { main } from "../../bridge/server.mjs";
import { testProfile } from "./test-profile.mjs";
import "./die-with-parent.mjs";

delete process.env.BRIDGE_MAC_NOTIFY; // an inherited setting never pops a real Mac notification from the suite (tests use --mac-notify)

// The full process.argv, exactly as the shipped shims pass it (argv[0] node, argv[1] this script): a parser that reads
// argv by position is tested against the shape it gets in production, not a sliced one (audit E3).
main(process.argv, testProfile);
