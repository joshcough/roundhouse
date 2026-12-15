// tests/fixtures/addons/echo/addon.mjs: the tests' add-on (docs/add-ons.md). GET /v1/echo/<text> answers the text
// (in capitals when its "loud" setting is on); GET /v1/echo/throw throws. "Installed" is one file in its data folder.
import fs from "node:fs";
import path from "node:path";

export default function create(ctx) {
  const model = path.join(ctx.dataDir, "model.bin");
  return {
    async handle(req, res, url, {json}) {
      const word = decodeURIComponent(url.pathname.slice("/v1/echo".length).replace(/^\//, ""));
      if (word === "throw") throw new Error("echo broke");
      if (word === "none") return false;
      json(res, 200, {echo: ctx.settings().loud ? word.toUpperCase() : word, api: ctx.api, id: ctx.id, sys: ctx.sys || null});
      return true;
    },
    status: () => ({installed: fs.existsSync(model), assets: [{id: "model", label: "Echo model", path: model, present: fs.existsSync(model)}], extra: {loud: !!ctx.settings().loud}}),
  };
}
