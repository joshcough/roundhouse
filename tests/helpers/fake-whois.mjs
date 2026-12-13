// tests/helpers/fake-whois.mjs — stands in for `tailscale whois --json <ip>` (BRIDGE_WHOIS points at this file).
// FAKE_WHOIS is a JSON map ip → login; an ip not in it fails like a non-tailnet peer would.
const ip = process.argv[4] || "", map = JSON.parse(process.env.FAKE_WHOIS || "{}");
if (!map[ip]) { console.error("no such peer: " + ip); process.exit(1); }
console.log(JSON.stringify({Node: {Name: "fake." + ip}, UserProfile: {LoginName: map[ip]}}));
