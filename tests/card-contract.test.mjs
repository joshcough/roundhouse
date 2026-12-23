// The Work-card grouping rule lives twice: board/src/Component/AgentsHelpers.purs ticketIn and bridge/cards.mjs cardOf. Both run
// the cases in tests/fixtures/work-cards.json (the board's side: board/test/Test/CardContractSpec.purs); a drift fails one of them.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {cardsOf} from "../bridge/cards.mjs";

const fx = JSON.parse(readFileSync(new URL("./fixtures/work-cards.json", import.meta.url), "utf8"));

for (const c of fx.cases) {
  test("work cards: " + c.name, () => {
    const rows = c.agents.map(a => ({state: "running", ...a}));
    const got = [...cardsOf(rows, c.todos, new Map(), c.host).values()].map(k => ({card: k.key, agents: k.agents.map(a => a.id)}));
    assert.deepEqual(got, c.groups);
  });
}
