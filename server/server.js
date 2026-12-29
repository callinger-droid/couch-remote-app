#!/usr/bin/env node
// Couch Remote server. Started by the Couch Remote menu bar app, not by hand.
//
// It serves the phone page, checks that a phone has been approved on the Mac,
// and passes the phone's input to the app as one JSON object per line on stdout.
// The app talks back on stdin (permission status, Allow / Don't Allow answers).
// Nothing but protocol lines may be written to stdout; use console.error for logs.
'use strict';

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { execFile, execFileSync } = require('child_process');

const PORT = Number(process.env.PORT) || 8766;
const DIR = __dirname;
const DATA_DIR = process.env.COUCH_DATA_DIR || path.join(DIR, '.data');
const DEVICES_PATH = path.join(DATA_DIR, 'devices.json');
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const MODS = new Set(['cmd', 'opt', 'ctrl', 'shift', 'fn']);
const MEDIA = new Set(['play', 'next', 'prev', 'volup', 'voldown', 'mute']);
// Apps a button on the phone may open, by the name the phone sends. Anything else is ignored.
const APPS = { mission: 'Mission Control', stremio: 'Stremio' };
const OPEN = process.env.COUCH_OPEN || '/usr/bin/open';      // the tests put a stand-in here
const DENY_COOLDOWN_MS = 60_000;       // after "Don't Allow", that phone's address waits this long
const MAX_DEVICES = 20;
const MAX_CLIENTS = 8;
// Connections that go quiet are dropped, so a phone that left the Wi-Fi can't hold a
// slot (or a mouse button) forever. The phone page sends a ping every 2 seconds.
const HELLO_MS = Number(process.env.COUCH_HELLO_MS) || 5_000;    // time to say hello after connecting
const IDLE_MS = Number(process.env.COUCH_IDLE_MS) || 10_000;     // longest silence from a phone that pings

const log = (...a) => console.error(new Date().toISOString(), ...a);
const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

// ---------- approved phones ----------

// A slip in handling one request must not take the whole server down.
process.on('uncaughtException', (err) => log('unexpected error:', (err && err.stack) || err));
process.on('unhandledRejection', (err) => log('unexpected error:', (err && err.stack) || err));

let devices = {};
try {
  const saved = JSON.parse(fs.readFileSync(DEVICES_PATH, 'utf8')).devices || {};
  for (const [id, d] of Object.entries(saved)) {       // skip anything damaged
    if (/^[a-f0-9]{32}$/.test(id) && d && /^[a-f0-9]{64}$/.test(d.hash || '')) devices[id] = d;
  }
} catch {}

function saveDevices() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DEVICES_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ devices }, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, DEVICES_PATH);
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sameHash = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Short code shown on both the phone and the Mac so you can tell it's your phone asking.
function pairCode(key) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.createHash('sha256').update('code:' + key).digest();
  let code = '';
  for (let i = 0; i < 4; i++) code += alphabet[bytes[i] % alphabet.length];
  return code;
}

function deviceLabel(userAgent) {
  const ua = String(userAgent || '');
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android phone';
  if (/Macintosh/.test(ua)) return 'Mac or iPad';
  if (/Windows/.test(ua)) return 'Windows PC';
  return 'A device';
}

let pending = null;            // { id, hash, label, ip, client } while the Mac is asking
const cooldown = new Map();    // ip -> time when it may ask again
let ax = null;                 // does macOS allow the app to control the pointer?

// ---------- static files ----------

const FILES = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/index.html': ['public/index.html', 'text/html; charset=utf-8'],
  '/manifest.json': ['public/manifest.json', 'application/manifest+json'],
  '/icon.png': ['public/icon.png', 'image/png'],
  '/apple-touch-icon.png': ['public/icon.png', 'image/png'],
};

// The path part of a request, or '' when the request line is nonsense.
function pathOf(req) {
  try { return new URL(req.url, 'http://localhost').pathname; } catch { return ''; }
}

const server = http.createServer((req, res) => {
  const entry = FILES[pathOf(req)];
  if (req.method !== 'GET' || !entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  fs.readFile(path.join(DIR, entry[0]), (err, data) => {
    if (err) { res.writeHead(500); return res.end('Missing file'); }
    res.writeHead(200, {
      'Content-Type': entry[1],
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(data);
  });
});

// ---------- WebSocket (small built-in implementation, text frames only) ----------

const clients = new Set();

class Client {
  constructor(socket, ip, label) {
    this.socket = socket;
    this.ip = ip;
    this.label = label;
    this.authed = false;
    this.greeted = false;          // has sent a well-formed hello
    this.pings = false;            // page new enough to send pings (older pages don't)
    this.since = Date.now();
    this.heard = this.since;       // last time anything arrived from this phone
    this.moveGaps = [];            // time between pointer moves arriving (for the timing log)
    this.lastMove = 0;
    this.buf = Buffer.alloc(0);
    this.parts = [];
    this.partsLen = 0;
    clients.add(this);
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 5000);
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('error', () => {});
    socket.on('close', () => {
      clients.delete(this);
      if (pending && pending.client === this) pending.client = null;
      if (this.authed) {
        out({ t: 'release' });          // never leave a mouse button held down
        log('phone disconnected', this.ip);
        sendStatus();
      }
    });
  }

  close() { this.socket.destroy(); }

  frame(opcode, payload) {
    const len = payload.length;
    const head = len < 126
      ? Buffer.from([0x80 | opcode, len])
      : Buffer.from([0x80 | opcode, 126, len >> 8, len & 0xff]);
    if (this.socket.writable) this.socket.write(Buffer.concat([head, payload]));
  }

  send(obj) { this.frame(0x1, Buffer.from(JSON.stringify(obj))); }

  // Checked once a second: has this connection gone quiet for too long?
  stale(now) {
    if (this.pings) return now - this.heard > IDLE_MS;
    if (!this.greeted) return now - this.since > HELLO_MS;
    // A page from before pings existed: keep it while it is in use or waiting for Allow.
    if (this.authed || (pending && pending.client === this)) return false;
    return now - this.heard > IDLE_MS;
  }

  onData(chunk) {
    this.heard = Date.now();
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length >= 2) {
      const fin = (this.buf[0] & 0x80) !== 0;
      const opcode = this.buf[0] & 0x0f;
      const masked = (this.buf[1] & 0x80) !== 0;
      let len = this.buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        return this.close();              // nothing we accept is that large
      }
      if (!masked || len > 16_384) return this.close();
      if (this.buf.length < off + 4 + len) return;
      const mask = this.buf.subarray(off, off + 4);
      const payload = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
      this.buf = this.buf.subarray(off + 4 + len);

      if (opcode === 0x8) { this.frame(0x8, Buffer.alloc(0)); return this.socket.end(); }
      if (opcode === 0x9) { this.frame(0xA, payload); continue; }
      if (opcode === 0xA) continue;
      if (opcode !== 0x0 && opcode !== 0x1) return this.close();
      this.parts.push(payload);
      this.partsLen += len;
      if (this.partsLen > 65_536) return this.close();
      if (fin) {
        const text = Buffer.concat(this.parts).toString('utf8');
        this.parts = [];
        this.partsLen = 0;
        let msg;
        try { msg = JSON.parse(text); } catch { continue; }
        if (msg && typeof msg === 'object') {
          try { this.onMessage(msg); } catch (err) { log('bad message from', this.ip, err && err.message); }
        }
      }
    }
  }

  accept() {
    this.authed = true;
    this.send({ t: 'ok', host: hostLabel(), ax: ax !== false });
    log('phone connected', this.ip);
    sendStatus();
  }

  hello(msg) {
    const id = String(msg.id || '');
    const key = String(msg.key || '');
    if (!/^[a-f0-9]{32}$/.test(id) || !/^[a-f0-9]{64}$/.test(key)) return this.send({ t: 'denied', wait: 0 });
    this.greeted = true;
    const hash = sha256(key);

    const known = devices[id];
    if (known) {
      if (sameHash(known.hash, hash)) return this.accept();
      return this.send({ t: 'denied', wait: 0 });
    }

    // Not seen before: ask on the Mac.
    const now = Date.now();
    const until = cooldown.get(this.ip) || 0;
    if (until > now) return this.send({ t: 'denied', wait: Math.ceil((until - now) / 1000) });
    if (pending) {
      if (pending.id === id && sameHash(pending.hash, hash)) {
        pending.client = this;                       // same phone reconnected while waiting
        return this.send({ t: 'wait', code: pairCode(key) });
      }
      return this.send({ t: 'busy' });
    }
    if (Object.keys(devices).length >= MAX_DEVICES) return this.send({ t: 'denied', wait: 0 });
    pending = { id, hash, label: this.label, ip: this.ip, client: this };
    const code = pairCode(key);
    this.send({ t: 'wait', code });
    out({ t: 'pair', id, name: this.label, ip: this.ip, code });
    log('asking to allow', this.label, this.ip);
  }

  // One line in server.log comparing how often the phone saw the finger, how often it sent
  // moves, and how evenly those moves arrived here. Used for tuning smoothness; nothing else.
  logTiming(msg) {
    const part = (o) => (o && Number.isFinite(o.avg) && Number.isFinite(o.most) && o.avg >= 0 && o.avg < 1000 && o.most >= 0 && o.most < 1000
      ? `every ${o.avg.toFixed(1)} ms (95% within ${o.most.toFixed(0)})` : 'unknown');
    const a = this.moveGaps.sort((x, y) => x - y);
    this.moveGaps = [];
    if (a.length < 50) return;
    const avg = a.reduce((t, v) => t + v, 0) / a.length;
    const late = a.filter((v) => v > 25).length;
    log(`pointer timing: finger reported ${part(msg.touch)}; moves sent ${part(msg.sent)}; ` +
      `arrived every ${avg.toFixed(1)} ms (95% within ${a[Math.floor(a.length * 0.95)].toFixed(0)}, longest ${a[a.length - 1].toFixed(0)}, ` +
      `${(100 * late / a.length).toFixed(0)}% over 25); ${a.length} moves`);
  }

  onMessage(msg) {
    if (msg.t === 'ping') { this.pings = true; return this.send({ t: 'pong' }); }
    if (!this.authed) {
      if (msg.t === 'hello') this.hello(msg);
      return;
    }
    const num = (v) => (Number.isFinite(v) ? Math.max(-5000, Math.min(5000, v)) : 0);
    const btn = msg.b === 1 ? 1 : 0;
    switch (msg.t) {
      case 'm': {
        out({ t: 'm', dx: num(msg.dx), dy: num(msg.dy) });
        const now = performance.now();
        const gap = now - this.lastMove;
        this.lastMove = now;
        if (gap < 100 && this.moveGaps.length < 5000) this.moveGaps.push(gap);   // longer = pause between strokes
        break;
      }
      case 'diag': this.logTiming(msg); break;
      case 's': out({ t: 's', dx: num(msg.dx), dy: num(msg.dy) }); break;
      case 'd': out({ t: 'd', b: btn, single: msg.single === true }); break;
      case 'u': out({ t: 'u', b: btn }); break;
      case 'c': out({ t: 'c', b: btn }); break;
      case 'k': {
        if (!Number.isInteger(msg.code) || msg.code < 0 || msg.code > 255) break;
        const mods = Array.isArray(msg.mods) ? msg.mods.filter((m) => MODS.has(m)) : [];
        out({ t: 'k', code: msg.code, mods });
        break;
      }
      case 'x':
        if (typeof msg.s === 'string' && msg.s.length) out({ t: 'x', s: msg.s.slice(0, 2000) });
        break;
      case 'media':
        if (MEDIA.has(msg.name)) out({ t: 'media', name: msg.name });
        break;
      case 'app':
        // Opens the app, or brings it to the front if it is already open.
        if (typeof msg.name === 'string' && Object.hasOwn(APPS, msg.name) && process.platform === 'darwin') {
          execFile(OPEN, ['-a', APPS[msg.name]], () => {});
        }
        break;
      default: break;
    }
  }
}

server.on('upgrade', (req, socket) => {
  socket.on('error', () => {});
  const key = req.headers['sec-websocket-key'];
  const pathname = pathOf(req);
  // Only the page this server hands out may connect (blocks other websites).
  let originOk = true;
  if (req.headers.origin) {
    try { originOk = new URL(req.headers.origin).host === req.headers.host; } catch { originOk = false; }
  }
  if (pathname !== '/ws' || !key || !originOk || clients.size >= MAX_CLIENTS) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return socket.destroy();
  }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  new Client(socket, ip, deviceLabel(req.headers['user-agent']));
});

setInterval(() => {
  const now = Date.now();
  for (const c of clients) {
    if (!c.stale(now)) continue;
    if (c.authed) log('phone went quiet, dropping', c.ip);
    c.close();
  }
}, 1000).unref();

// ---------- messages from the Mac app ----------

function onAppMessage(msg) {
  switch (msg.t) {
    case 'ax': {
      const next = Boolean(msg.ax);
      if (next === ax) break;
      ax = next;
      for (const c of clients) if (c.authed) c.send({ t: 'ax', ax });
      break;
    }
    case 'pair-result': {
      if (!pending || pending.id !== msg.id) break;
      const p = pending;
      pending = null;
      if (msg.allow === true) {
        devices[p.id] = { hash: p.hash, name: p.label, added: new Date().toISOString() };
        saveDevices();
        log('allowed', p.label, p.ip);
        if (p.client) p.client.accept(); else sendStatus();
      } else {
        cooldown.set(p.ip, Date.now() + DENY_COOLDOWN_MS);
        log('not allowed', p.label, p.ip);
        if (p.client) p.client.send({ t: 'denied', wait: DENY_COOLDOWN_MS / 1000 });
      }
      break;
    }
    case 'forget': {
      devices = {};
      saveDevices();
      cooldown.clear();
      for (const c of clients) c.close();
      log('forgot all phones');
      sendStatus();
      break;
    }
    default: break;
  }
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg && typeof msg === 'object') onAppMessage(msg);
});
process.stdin.on('end', shutdown);     // the app quit: stop too
process.stdout.on('error', shutdown);

// ---------- startup ----------

function localName() {
  try {
    const name = execFileSync('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8' }).trim();
    if (name) return name + '.local';
  } catch {}
  const h = os.hostname();
  return h.includes('.') ? h : h + '.local';
}
const LOCAL_NAME = localName();
const hostLabel = () => LOCAL_NAME.replace(/\.local$/, '');

function lanAddresses() {
  const list = [];
  for (const group of Object.values(os.networkInterfaces())) {
    for (const a of group || []) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) list.push(a.address);
    }
  }
  return list;
}

function sendStatus() {
  let connected = 0;
  for (const c of clients) if (c.authed) connected++;
  out({
    t: 'status',
    port: PORT,
    name: LOCAL_NAME,
    addrs: lanAddresses(),
    clients: connected,
    devices: Object.keys(devices).length,
  });
}

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try { out({ t: 'release' }); } catch {}
  for (const c of clients) c.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.on('error', (err) => {
  const message = err.code === 'EADDRINUSE'
    ? `Port ${PORT} is in use. Is Couch Remote already open?`
    : `Server problem: ${err.message}`;
  log(message);
  out({ t: 'error', message });
  setTimeout(() => process.exit(2), 100);
});

server.listen(PORT, '0.0.0.0', () => {
  log(`listening on http://${LOCAL_NAME}:${PORT}`);
  sendStatus();
});
