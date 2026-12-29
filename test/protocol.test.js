// Checks the server without the Mac app: this script plays the app's part
// (reads the server's stdout, answers Allow / Don't Allow on its stdin).
// Run:  node test/protocol.test.js      (needs Node 22 or newer)
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');

if (typeof WebSocket === 'undefined') { console.log('This test needs Node 22 or newer.'); process.exit(0); }

const PORT = 18766;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'couch-test-'));
// Stands in for /usr/bin/open, so a test never opens a real app: it notes what it was asked to open.
const opened = path.join(dataDir, 'opened.txt');
const fakeOpen = path.join(dataDir, 'open');
fs.writeFileSync(fakeOpen, `#!/bin/sh\necho "$@" >> "${opened}"\n`, { mode: 0o755 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  ' + extra)); };

let server, fromServer = [];
function startServer() {
  fromServer = [];
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], {
    // Short timeouts so the "gone quiet" checks below don't take long.
    env: { ...process.env, PORT: String(PORT), COUCH_DATA_DIR: dataDir, COUCH_HELLO_MS: '1500', COUCH_IDLE_MS: '1500', COUCH_OPEN: fakeOpen },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let buf = '';
  server.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { fromServer.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
  });
}
const toServer = (obj) => server.stdin.write(JSON.stringify(obj) + '\n');
const input = () => fromServer.filter((m) => !['status', 'pair', 'error'].includes(m.t));
const last = (t) => fromServer.filter((m) => m.t === t).at(-1);

function phone() {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    ws.msgs = [];
    ws.onmessage = (e) => ws.msgs.push(JSON.parse(e.data));
    ws.onopen = () => res(ws);
    ws.onerror = () => rej(new Error('could not connect'));
    ws.say = (o) => ws.send(JSON.stringify(o));
  });
}
const identity = () => ({ id: crypto.randomBytes(16).toString('hex'), key: crypto.randomBytes(32).toString('hex') });

(async () => {
  startServer();
  await sleep(500);
  ok('server reports it is listening', last('status')?.port === PORT && last('status').devices === 0, JSON.stringify(fromServer));

  for (const p of ['/', '/manifest.json', '/icon.png']) ok('GET ' + p, (await fetch(`http://127.0.0.1:${PORT}${p}`)).status === 200);
  for (const p of ['/server.js', '/.data/devices.json', '/../server.js']) ok('blocked ' + p, (await fetch(`http://127.0.0.1:${PORT}${p}`)).status === 404);

  // A nonsense request must not stop the server.
  await new Promise((res) => {
    const s = net.connect(PORT, '127.0.0.1', () => s.write(`GET // HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nConnection: close\r\n\r\n`));
    s.on('data', () => {}); s.on('close', res); s.on('error', res); setTimeout(() => { s.destroy(); res(); }, 500);
  });
  ok('server survives a malformed request', server.exitCode === null && (await fetch(`http://127.0.0.1:${PORT}/`)).status === 200);

  // A new phone: nothing works until the Mac says Allow.
  const me = identity();
  const a = await phone();
  a.say({ t: 'm', dx: 40, dy: 40 }); a.say({ t: 'c', b: 0 });
  await sleep(100);
  ok('input ignored before approval', input().length === 0, JSON.stringify(input()));
  a.say({ t: 'hello', ...me });
  await sleep(100);
  const ask = last('pair');
  ok('Mac is asked to allow the phone', ask?.id === me.id && /^[A-Z2-9]{4}$/.test(ask.code), JSON.stringify(ask));
  ok('phone shows the same code', a.msgs.at(-1)?.t === 'wait' && a.msgs.at(-1).code === ask.code, JSON.stringify(a.msgs));
  a.say({ t: 'm', dx: 40, dy: 40 });
  await sleep(80);
  ok('input still ignored while waiting', input().length === 0);

  // A second unknown phone while the question is open must not stack prompts.
  const other = await phone();
  other.say({ t: 'hello', ...identity() });
  await sleep(80);
  ok('second request is told to wait its turn', other.msgs.at(-1)?.t === 'busy' && fromServer.filter((m) => m.t === 'pair').length === 1);
  other.close();

  toServer({ t: 'pair-result', id: me.id, allow: true });
  await sleep(120);
  ok('phone connected after Allow', a.msgs.at(-1)?.t === 'ok', JSON.stringify(a.msgs.at(-1)));
  ok('status counts the phone', last('status').clients === 1 && last('status').devices === 1, JSON.stringify(last('status')));
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'devices.json'), 'utf8'));
  ok('only a hash of the secret is stored', !JSON.stringify(saved).includes(me.key) && Object.keys(saved.devices)[0] === me.id);

  // Input is cleaned up and passed on.
  a.say({ t: 'm', dx: 12.5, dy: -3 });
  a.say({ t: 's', dx: 0, dy: 1e9 });
  a.say({ t: 'm', dx: 'evil', dy: null });
  a.say({ t: 'd', b: 7, single: true });
  a.say({ t: 'k', code: 8, mods: ['cmd', 'rm -rf', 'shift'] });
  a.say({ t: 'k', code: 9999, mods: [] });
  a.say({ t: 'x', s: 'héllo wörld 👋\n' });
  a.say({ t: 'media', name: 'play' });
  a.say({ t: 'media', name: 'selfdestruct' });
  a.say({ t: 'diag', touch: { avg: 'x', most: {} }, sent: null });
  a.say({ t: 'pair-result', id: 'x', allow: true });
  a.say({ t: 'forget' });
  a.send('not json');
  a.say({ t: 'x', s: 'y'.repeat(3000) });
  await sleep(200);
  const L = input();
  ok('move passed on', L[0]?.t === 'm' && L[0].dx === 12.5 && L[0].dy === -3, JSON.stringify(L[0]));
  ok('scroll clamped', L[1]?.t === 's' && L[1].dy === 5000);
  ok('bad numbers zeroed', L[2]?.t === 'm' && L[2].dx === 0 && L[2].dy === 0);
  ok('button normalized', L[3]?.t === 'd' && L[3].b === 0 && L[3].single === true);
  ok('modifiers filtered', L[4]?.t === 'k' && L[4].mods.join() === 'cmd,shift');
  ok('text intact', L[5]?.t === 'x' && L[5].s === 'héllo wörld 👋\n');
  ok('media key allowed', L[6]?.t === 'media' && L[6].name === 'play');
  ok('long text capped', L[7]?.t === 'x' && L[7].s.length === 2000);
  ok('nothing else got through (phones cannot send app commands)', L.length === 8 && last('status').devices === 1, 'count ' + L.length);

  a.close();
  await sleep(120);
  ok('disconnect releases mouse buttons', input().at(-1)?.t === 'release' && last('status').clients === 0);

  // Same phone again: straight in, no question.
  const before = fromServer.filter((m) => m.t === 'pair').length;
  const b = await phone();
  b.say({ t: 'hello', ...me });
  await sleep(100);
  ok('approved phone reconnects with no prompt', b.msgs.at(-1)?.t === 'ok' && fromServer.filter((m) => m.t === 'pair').length === before);

  // Right id, wrong secret.
  const thief = await phone();
  thief.say({ t: 'hello', id: me.id, key: identity().key });
  await sleep(100);
  ok('known id with the wrong secret is refused', thief.msgs.at(-1)?.t === 'denied' && fromServer.filter((m) => m.t === 'pair').length === before);
  thief.close();

  // Survives a restart of the server (i.e. quitting and reopening the app).
  b.close();
  server.stdin.end();
  await new Promise((r) => server.on('exit', r));
  ok('server stops when the app goes away', true);
  startServer();
  await sleep(500);
  const c = await phone();
  c.say({ t: 'hello', ...me });
  await sleep(100);
  ok('still approved after a restart', c.msgs.at(-1)?.t === 'ok' && !last('pair'));

  // Accessibility status reaches the phone.
  toServer({ t: 'ax', ax: false });
  await sleep(80);
  ok('phone told when the Mac lacks permission', c.msgs.at(-1)?.t === 'ax' && c.msgs.at(-1).ax === false);

  // Forget all phones.
  toServer({ t: 'forget' });
  await sleep(150);
  ok('Forget All Phones disconnects and clears', c.readyState !== 1 && last('status').devices === 0 && last('status').clients === 0);
  const d = await phone();
  d.say({ t: 'hello', ...me });
  await sleep(100);
  ok('forgotten phone has to be allowed again', d.msgs.at(-1)?.t === 'wait' && last('pair')?.id === me.id);

  // Don't Allow, then a short cool-off.
  toServer({ t: 'pair-result', id: me.id, allow: false });
  await sleep(100);
  ok('phone told it was not allowed', d.msgs.at(-1)?.t === 'denied' && d.msgs.at(-1).wait > 0);
  const prompts = fromServer.filter((m) => m.t === 'pair').length;
  d.say({ t: 'hello', ...identity() });
  await sleep(100);
  ok('no new prompt during the cool-off', d.msgs.at(-1)?.t === 'denied' && fromServer.filter((m) => m.t === 'pair').length === prompts);
  d.say({ t: 'm', dx: 5, dy: 5 });
  await sleep(80);
  ok('refused phone cannot send input', input().filter((m) => m.t === 'm').length === 0);
  d.close();

  // Another website cannot open the connection.
  const raw = await new Promise((res) => {
    const s = net.connect(PORT, '127.0.0.1', () => s.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nOrigin: http://evil.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    let data = ''; s.on('data', (x) => (data += x)); s.on('close', () => res(data)); setTimeout(() => { s.destroy(); res(data); }, 500);
  });
  ok('other websites are refused', raw.startsWith('HTTP/1.1 403'));

  // Connections that go quiet are dropped; ones that keep pinging are kept.
  const silent = await phone();                    // connects, never says hello
  const waiting = await phone();                   // pings while it waits, like the pairing screen
  const beat = setInterval(() => { if (waiting.readyState === 1) waiting.say({ t: 'ping' }); }, 300);
  await sleep(3000);
  ok('a connection that never says hello is dropped', silent.readyState === 3);
  ok('a connection that keeps pinging is kept', waiting.readyState === 1 && waiting.msgs.at(-1)?.t === 'pong');
  clearInterval(beat);
  waiting.close();

  // An approved phone that stops pinging (left the Wi-Fi mid-drag) is let go and its buttons released.
  toServer({ t: 'forget' });
  await sleep(100);
  const gone = identity();
  const g = await phone();
  g.say({ t: 'hello', ...gone });
  await sleep(100);
  toServer({ t: 'pair-result', id: gone.id, allow: true });
  await sleep(100);
  g.say({ t: 'ping' });
  g.say({ t: 'd', b: 0 });
  await sleep(100);
  ok('approved phone is in', g.msgs.some((m) => m.t === 'ok') && last('status').clients === 1);

  // Buttons that open an app: only the apps on the server's own list.
  if (process.platform === 'darwin') {
    for (const name of ['stremio', 'Terminal', '__proto__', 7, 'mission']) g.say({ t: 'app', name });
    await sleep(400);
    const lines = fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8').trim().split('\n').sort() : [];
    ok('the phone can open Stremio and Mission Control, and nothing else', lines.join('|') === '-a Mission Control|-a Stremio', lines.join('|'));
  }
  await sleep(3000);
  ok('a phone that goes quiet is dropped and its buttons released', g.readyState === 3 && input().at(-1)?.t === 'release' && last('status').clients === 0, JSON.stringify(input().at(-1)));

  server.stdin.end();
  await sleep(200);
  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); try { server.kill(); } catch {} process.exit(1); });
