// The one way a test makes a raw HTTP request. Always agent:false: a pooled keep-alive socket can be closed by the
// bridge (5 s keep-alive timeout) while the test is blocked in spawnSync, and the next request then dies with
// ECONNRESET ("socket hang up"). tests/http-request-contract.test.mjs fails any test that calls the node http
// request or get functions directly.
import * as nodeHttp from "node:http";

export const request = (opts, cb) => nodeHttp.request({...opts, agent: false}, cb);
export const get = (opts, cb) => nodeHttp.get({...opts, agent: false}, cb);
