// Checks the phone page's touch handling without a phone: the page's script runs
// against a small stand-in for the browser, fake fingers touch the pad, and the
// messages the page would send to the Mac are inspected.
// Run:  node test/gestures.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'server', 'public', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  ' + extra)); };

// ---------- a stand-in browser, just enough for the page ----------
function page(saved = {}) {
  const elements = new Map();
  function element() {
    const classes = new Set();
    const handlers = {};
    return {
      handlers, dataset: {}, style: {}, textContent: '', value: '',
      classList: {
        add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
        toggle: (c, on) => { const want = on === undefined ? !classes.has(c) : Boolean(on); want ? classes.add(c) : classes.delete(c); return want; },
      },
      set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
      get className() { return [...classes].join(' '); },
      addEventListener: (type, fn) => { (handlers[type] = handlers[type] || []).push(fn); },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 360, height: 500 }),
      appendChild() {}, remove() {}, hasAttribute: () => false, focus() {}, blur() {}, setSelectionRange() {},
    };
  }
  const get = (sel) => { if (!elements.has(sel)) elements.set(sel, element()); return elements.get(sel); };

  const world = { now: 1000, frames: [], sent: [], socket: null };
  const storage = new Map(Object.entries(saved).map(([k, v]) => ['cr.' + k, JSON.stringify(v)]));
  let frameId = 0;

  class FakeSocket {
    constructor() { this.readyState = 0; world.socket = this; }
    send(text) { world.sent.push(JSON.parse(text)); }
    close() { this.readyState = 3; }
  }

  vm.runInNewContext(script, {
    document: {
      querySelector: get, querySelectorAll: () => [], createElement: element,
      addEventListener() {}, visibilityState: 'visible',
    },
    window: { addEventListener() {}, innerHeight: 700, scrollY: 0, scrollTo() {} },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    location: { protocol: 'http:', host: 'mac.local:8766' },
    navigator: {},
    crypto: globalThis.crypto,
    WebSocket: FakeSocket,
    performance: { now: () => world.now },
    requestAnimationFrame: (fn) => { world.frames.push({ id: ++frameId, fn }); return frameId; },
    cancelAnimationFrame: (id) => { world.frames = world.frames.filter((f) => f.id !== id); },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    Date, Math, JSON, Number, String, Array, Set, Map, Uint8Array, Boolean, console,
  });

  // Connect and get approved, as a phone the Mac already knows.
  world.socket.readyState = 1;
  world.socket.onopen();
  world.socket.onmessage({ data: JSON.stringify({ t: 'ok', host: 'Test Mac', ax: true }) });
  world.sent.length = 0;

  const pad = get('#pad');
  const down = new Map();      // finger id -> position
  const fire = (type, changed) => {
    const ev = {
      timeStamp: world.now, preventDefault() {},
      changedTouches: changed,
      targetTouches: [...down].map(([identifier, p]) => ({ identifier, clientX: p.x, clientY: p.y })),
    };
    for (const fn of pad.handlers[type] || []) fn(ev);
  };

  return {
    world,
    /** Run the page's pending animation frame callbacks once. */
    frame() {
      const due = world.frames; world.frames = [];
      for (const f of due) f.fn(world.now);
    },
    /** Let `ms` pass, running animation frames every 16 ms. */
    wait(ms) { for (let t = 0; t < ms; t += 16) { world.now += 16; this.frame(); } },
    touch(id, x, y) { down.set(id, { x, y }); fire('touchstart', [{ identifier: id, clientX: x, clientY: y }]); },
    /** Move one or more fingers in the same instant: move({ 1: [x, y], 2: [x, y] }) */
    move(to) {
      const changed = [];
      for (const [id, [x, y]] of Object.entries(to)) { down.set(Number(id), { x, y }); changed.push({ identifier: Number(id), clientX: x, clientY: y }); }
      fire('touchmove', changed);
    },
    lift(id) { const p = down.get(id); down.delete(id); fire('touchend', [{ identifier: id, clientX: p.x, clientY: p.y }]); },
    /** Slide all the given fingers by (dx, dy) per step, one step every 16 ms. */
    slide(ids, dx, dy, steps) {
      for (let i = 0; i < steps; i++) {
        world.now += 16;
        const to = {};
        for (const id of ids) { const p = down.get(id); to[id] = [p.x + dx, p.y + dy]; }
        this.move(to);
        this.frame();
      }
    },
    sent: (t) => world.sent.filter((m) => m.t === t),
    clear() { world.sent.length = 0; },
  };
}
const sum = (list, key) => list.reduce((a, m) => a + m[key], 0);

// ---------- the basics still work ----------
{
  const p = page();
  p.touch(1, 100, 100); p.world.now += 60; p.lift(1);
  ok('tap is a left click', p.sent('c').length === 1 && p.sent('c')[0].b === 0, JSON.stringify(p.world.sent));

  p.clear(); p.world.now += 1000;
  p.touch(1, 100, 100); p.touch(2, 160, 100); p.world.now += 60; p.lift(1); p.lift(2);
  ok('two-finger tap is a right click', p.sent('c').length === 1 && p.sent('c')[0].b === 1, JSON.stringify(p.world.sent));

  p.clear(); p.world.now += 1000;
  p.touch(1, 100, 100); p.slide([1], 6, 0, 20); p.lift(1);
  ok('sliding one finger moves the pointer and does not click', sum(p.sent('m'), 'dx') > 100 && Math.abs(sum(p.sent('m'), 'dy')) < 1 && p.sent('c').length === 0);

  p.clear(); p.world.now += 1000;
  p.touch(1, 100, 100); p.world.now += 60; p.lift(1);          // tap…
  p.world.now += 100;
  p.touch(1, 100, 100); p.slide([1], 5, 0, 10); p.lift(1);      // …then slide = drag
  const order = p.world.sent.map((m) => m.t).filter((t) => t !== 'm').join(',');
  ok('double-tap and slide drags', order === 'c,d,u' && p.sent('m').length > 0, order);
}

// ---------- pointer precision ----------
{
  const p = page({ speed: 1 });
  p.touch(1, 100, 100); p.slide([1], 1, 0, 40); p.lift(1);            // 40 px, slowly
  const slow = sum(p.sent('m'), 'dx');
  ok('slow movement is finer than the finger', slow > 15 && slow < 34, 'moved ' + slow);

  p.clear(); p.world.now += 1000;
  p.touch(1, 100, 100); p.slide([1], 20, 0, 10); p.lift(1);           // 200 px, fast
  const fast = sum(p.sent('m'), 'dx');
  ok('fast swipes travel further than the finger', fast > 300, 'moved ' + fast);

  // Touch reports that arrive unevenly (same distance, jittery timing) barely change the result.
  const run = (gaps) => {
    const q = page({ speed: 1 });
    q.touch(1, 100, 100);
    let x = 100;
    for (const gap of gaps) { q.world.now += gap; x += 8; q.move({ 1: [x, 100] }); q.frame(); }
    q.lift(1);
    return sum(q.sent('m'), 'dx');
  };
  const even = run(Array(24).fill(16));
  const jittery = run(Array(12).fill([6, 26]).flat());
  ok('uneven touch timing barely changes the distance', Math.abs(jittery - even) / even < 0.08, `even ${even.toFixed(1)} jittery ${jittery.toFixed(1)}`);

  p.clear(); p.world.now += 1000;
  p.touch(1, 100, 100); p.world.now += 400;                            // rest, then nudge 3 px
  p.slide([1], 1, 0, 3); p.lift(1);
  ok('a small nudge after resting moves the pointer', sum(p.sent('m'), 'dx') > 1 && p.sent('c').length === 0, JSON.stringify(p.world.sent));

  p.clear(); p.world.now += 1000;
  p.touch(1, 100, 100); p.world.now += 30; p.move({ 1: [102, 101] }); p.world.now += 30; p.lift(1);
  ok('a tap with a little wobble is still a click', p.sent('c').length === 1 && p.sent('m').length === 0, JSON.stringify(p.world.sent));
}

// ---------- scrolling coasts after a flick ----------
{
  const p = page();
  p.touch(1, 100, 300); p.touch(2, 160, 300);
  p.slide([1, 2], 0, -12, 10);                     // a quick upward flick
  const during = sum(p.sent('s'), 'dy');
  ok('two fingers scroll', during < -100 && p.sent('m').length === 0 && p.sent('c').length === 0, 'dy ' + during);
  p.lift(1); p.lift(2);
  p.clear();
  p.wait(200);
  const early = sum(p.sent('s'), 'dy');
  p.clear();
  p.wait(200);
  const later = sum(p.sent('s'), 'dy');
  ok('scrolling carries on after the fingers lift', early < -20, 'early ' + early);
  ok('and slows down', later < 0 && Math.abs(later) < Math.abs(early), `early ${early} later ${later}`);
  p.wait(4000);
  p.clear();
  p.wait(500);
  ok('and comes to a stop', p.sent('s').length === 0 && p.world.frames.length === 0);

  p.touch(1, 100, 300); p.touch(2, 160, 300);
  p.slide([1, 2], 0, -12, 10);
  p.lift(1); p.lift(2);
  p.wait(50);
  p.touch(1, 100, 300);                            // touch the pad mid-coast
  p.clear();
  p.wait(300);
  ok('touching the pad stops the coasting', p.sent('s').length === 0);
  p.lift(1);

  p.world.now += 1000; p.clear();
  p.touch(1, 100, 300); p.touch(2, 160, 300);
  p.slide([1, 2], 0, -12, 10);
  p.world.now += 250;                              // fingers rest before lifting
  p.lift(1); p.lift(2);
  p.clear();
  p.wait(300);
  ok('no coasting when the fingers stopped first', p.sent('s').length === 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
