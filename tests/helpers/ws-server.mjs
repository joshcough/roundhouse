// tests/helpers/ws-server.mjs — the server end of a WebSocket (RFC 6455), as small as the relay tests need: text
// frames both ways, ping/pong, close. node has a WebSocket client built in but no server, and Roundhouse takes no
// dependency for one. wsAccept(req, socket) answers an http server's "upgrade" event.
import crypto from "node:crypto";

export function wsAccept(req, socket, {onMessage = () => {}, onClose = () => {}} = {}) {
  const key = req.headers["sec-websocket-key"];
  const accept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
  let buf = Buffer.alloc(0), closed = false;
  const frame = (op, payload) => {
    const n = payload.length;
    const head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
    return Buffer.concat([head, payload]);
  };
  const ws = {
    send(text) { if (!closed) socket.write(frame(1, Buffer.from(String(text), "utf8"))); },
    close(code = 1000) {
      if (closed) return;
      closed = true;
      const p = Buffer.alloc(2); p.writeUInt16BE(code);
      try { socket.write(frame(8, p)); } catch { /* gone */ }
      socket.end();
      onClose(code);
    },
    get closed() { return closed; },
    destroy() { closed = true; socket.destroy(); onClose(1006); },
  };
  socket.on("data", d => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      const op = buf[0] & 15, masked = buf[1] & 128;
      let n = buf[1] & 127, at = 2;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; }
      else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); at = 10; }
      const need = at + (masked ? 4 : 0) + n;
      if (buf.length < need) return;
      let payload = buf.subarray(at + (masked ? 4 : 0), need);
      if (masked) { const m = buf.subarray(at, at + 4); payload = Buffer.from(payload.map((b, i) => b ^ m[i & 3])); }
      buf = buf.subarray(need);
      if (op === 1) onMessage(payload.toString("utf8"));
      else if (op === 9) socket.write(frame(10, payload));
      else if (op === 8) { if (!closed) { closed = true; try { socket.write(frame(8, payload.subarray(0, 2))); } catch { /* gone */ } socket.end(); onClose(payload.length >= 2 ? payload.readUInt16BE(0) : 1005); } }
    }
  });
  socket.on("close", () => { if (!closed) { closed = true; onClose(1006); } });
  socket.on("error", () => {});
  return ws;
}
