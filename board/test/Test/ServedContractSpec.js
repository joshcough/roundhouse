// The contract's chips were served by a bridge in UTC (tools/served-contract.mjs pins TZ): the board's time chips are
// made in the device's zone (to-do #2167), so the case that compares them puts this process in UTC for its draw, then
// puts back what it was. Node reads process.env.TZ again on each change.
export const zoneSwap = zone => () => { const old = process.env.TZ || ""; if (zone) process.env.TZ = zone; else delete process.env.TZ; return old; };
