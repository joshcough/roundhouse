// To-do #2010: `node bridge/server.mjs --say "text" --port N` used to exit 0 having sent nothing (the file loaded as a
// library). Run directly, a client command now sends through the same main() as the shims, and the server form is
// refused out loud.
import {test} from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";

const SERVER = fileURLToPath(new URL("../bridge/server.mjs", import.meta.url));

function run(args) {
  return new Promise(resolve => {
    const env = {...process.env, BRIDGE_CLI_RETRY_MS: "0"};
    for (const k of ["BRIDGE_PORT", "BRIDGE_HOST", "BRIDGE_TOKEN", "NR_HOOK_STATE", "NR_BRIDGE_URL"]) delete env[k];
    const c = spawn(process.execPath, [SERVER, ...args], {env, stdio: ["ignore", "pipe", "pipe"]});
    let out = "", err = "";
    c.stdout.on("data", d => { out += d; });
    c.stderr.on("data", d => { err += d; });
    const kill = setTimeout(() => c.kill("SIGKILL"), 20000);
    c.on("exit", code => { clearTimeout(kill); resolve({code, out, err}); });
  });
}

// a stand-in bridge: records the notes posted to it, answers every other request with an empty list
async function fakeBridge() {
  const notes = [];
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", d => { body += d; });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.method === "POST" && req.url === "/v1/inbox") { notes.push(JSON.parse(body)); res.end(JSON.stringify({id: 41})); return; }
      res.end(JSON.stringify({todos: [], items: []}));
    });
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  return {port: srv.address().port, notes, close: () => new Promise(r => srv.close(r))};
}

test("server.mjs --say --port sends the note and says so (exit 0)", async () => {
  const b = await fakeBridge();
  try {
    const r = await run(["--say", "hello from the CLI", "--port", String(b.port)]);
    assert.equal(r.code, 0, r.err);
    assert.equal(b.notes.length, 1);
    assert.equal(b.notes[0].text, "hello from the CLI");
    assert.match(r.out, /note #41 delivered/);
  } finally { await b.close(); }
});

test("server.mjs --say to a port with nothing on it fails loudly (exit 1)", async () => {
  const b = await fakeBridge(); const port = b.port; await b.close(); // a port that was just free
  const r = await run(["--say", "nobody hears this", "--port", String(port)]);
  assert.equal(r.code, 1);
  assert.match(r.err, /could not reach the bridge on port/);
});

test("server.mjs with the server's own flags starts nothing and says why (exit 2)", async () => {
  const r = await run(["--repo", "/tmp", "--port", "1"]);
  assert.equal(r.code, 2);
  assert.match(r.err, /starts no server by itself/);
});

test("server.mjs with an unknown command prints the usage (exit 2), never a silent 0", async () => {
  const r = await run(["--sya", "typo"]);
  assert.equal(r.code, 2);
  assert.notEqual(r.err.trim(), "");
});
