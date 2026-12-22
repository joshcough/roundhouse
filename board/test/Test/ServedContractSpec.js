// The contract's chips were served by a bridge in UTC (tools/served-contract.mjs pins TZ): the board's time chips are
// made in the device's zone (to-do #2167), so the case that compares them puts this process in UTC for its draw, then
// puts back what it was. Node reads process.env.TZ again on each change.
export const zoneSwap = zone => () => { const old = process.env.TZ || ""; if (zone) process.env.TZ = zone; else delete process.env.TZ; return old; };
// Thin bridge M1: the agents page with every served word blanked (show's tone, line, step and bar, the taps, a request's
// line), so a board that still read them would fail; the `say` each row carries stays.
export const blankAgentWords = page => ({...page, agents: (page.agents || []).map(a => { const {bar, ...show} = a.show || {}; return {...a, show: {...show, tone: "grey", line: "", step: true}, actions: [], ...(a.request ? {request: {...a.request, line: ""}} : {})}; })});
