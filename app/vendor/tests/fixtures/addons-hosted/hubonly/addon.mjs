// tests/fixtures/addons-hosted/hubonly/addon.mjs: the tests' add-on for one code host (story #175, manifest "hosts").
export default function create() {
  return {
    async handle(req, res, url, {json}) { json(res, 200, {hubonly: true}); return true; },
    status: () => ({installed: true, assets: []}),
  };
}
