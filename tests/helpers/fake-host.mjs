// tests/helpers/fake-host.mjs — a neutral host adapter for the web/ tests:
// in-memory storage, settings held in a plain object, every callback a
// recording stub. Nothing here is a real app's own convention.
export function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k),
    keys: () => [...m.keys()],
    get length() { return m.size; },
    key: i => [...m.keys()][i] ?? null,
    _map: m,
  };
}
export function fakeHost(over = {}) {
  const settings = Object.assign({url: "", model: "", backend: "remote", browserModel: "", window: 8192}, over.settings || {});
  const host = {
    settings: () => settings,
    _settings: settings,
    apiKey: () => over.apiKey ?? null,
    sessionName: () => over.sessionName ?? "chat-1",
    state: {},
    storage: memStorage(over.storage || {}),
    keys: {hosts: "test-ai-hosts"},
    confirms: [],
    confirmHost(name) { this.confirms.push(name); return Promise.resolve(over.consent !== false); },
    epochs: [],
    onSessionEpoch(e) { this.epochs.push(e); },
  };
  return host;
}
