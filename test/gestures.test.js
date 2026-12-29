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
    el: get,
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

// ---------- pointer feel ----------
{
  // The same finger stroke through the original formula, worked out here independently:
  // the first 7 px (and the report that crosses it) are ignored, then each report moves the
  // pointer by  distance x speed setting x (1 + 0.9 x finger speed in px/ms, capped at 3).
  const original = (steps, px, gapMs, speedSetting) => {
    let travel = 0, moved = false, out = 0;
    for (let i = 0; i < steps; i++) {
      if (!moved) { travel += px; if (travel >= 7) moved = true; continue; }
      out += +(px * speedSetting * (1 + 0.9 * Math.min(px / gapMs, 3))).toFixed(2);
    }
    return out;
  };
  for (const [name, px, steps] of [['slow', 1, 40], ['medium', 6, 20], ['fast', 20, 10]]) {
    const p = page();                                                  // default settings
    p.touch(1, 100, 100); p.slide([1], px, 0, steps); p.lift(1);
    const got = sum(p.sent('m'), 'dx'), want = original(steps, px, 16, 1.4);
    ok(`default pointer feel matches the original (${name} stroke)`, Math.abs(got - want) < 0.01, `got ${got} want ${want}`);
  }

  const p = page({ speed: 1, accel: 0 });
  p.touch(1, 100, 100); p.slide([1], 1, 0, 47); p.lift(1);            // 40 px counted, slowly
  const slow = sum(p.sent('m'), 'dx');
  p.clear(); p.world.now += 1000;
  p.touch(1, 100, 100); p.slide([1], 20, 0, 3); p.lift(1);            // 40 px counted, fast
  const fast = sum(p.sent('m'), 'dx');
  ok('with acceleration at zero the pointer moves the same distance at any speed', Math.abs(slow - 40) < 0.01 && Math.abs(fast - 40) < 0.01, `slow ${slow} fast ${fast}`);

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

// ---------- pinch and three-finger swipes ----------
{
  const keys = (p) => p.sent('k').map((m) => m.mods.join('+') + '+' + m.code).join(' ');
  const pinch = (p, step, steps) => {             // fingers 1 and 2 move apart (or together) along x
    let a = 140, b = 220;
    p.touch(1, a, 300); p.touch(2, b, 300);
    for (let i = 0; i < steps; i++) { p.world.now += 16; a -= step; b += step; p.move({ 1: [a, 300], 2: [b, 300] }); p.frame(); }
    p.lift(1); p.lift(2);
  };

  let p = page();
  pinch(p, 4, 20);
  ok('pinching out zooms in (Cmd and =)', p.sent('k').length >= 2 && p.sent('k').every((m) => m.code === 24 && m.mods.join() === 'cmd'), keys(p));
  ok('a pinch does not scroll or click', p.sent('s').length === 0 && p.sent('c').length === 0);
  p.wait(300);
  ok('a pinch does not coast', p.sent('s').length === 0);

  p = page();
  pinch(p, -2, 15);
  ok('pinching in zooms out (Cmd and -)', p.sent('k').length >= 1 && p.sent('k').every((m) => m.code === 27 && m.mods.join() === 'cmd'), keys(p));

  p = page();
  p.touch(1, 140, 300); p.touch(2, 220, 300);
  for (let i = 1; i <= 25; i++) { p.world.now += 16; p.move({ 2: [220 + i * 4, 300] }); p.frame(); }   // thumb still, finger moves
  p.lift(1); p.lift(2);
  ok('a one-sided pinch is still a pinch', p.sent('k').length >= 1 && p.sent('s').length === 0, keys(p) + ' scrolls ' + p.sent('s').length);

  p = page();
  p.touch(1, 140, 300); p.touch(2, 220, 300);
  for (let i = 1; i <= 25; i++) { p.world.now += 16; p.move({ 1: [140, 300 - i * 8], 2: [220 + i, 300 - i * 8] }); p.frame(); }   // fingers drift apart a little
  p.lift(1); p.lift(2);
  ok('scrolling with fingers drifting apart is still a scroll', p.sent('k').length === 0 && sum(p.sent('s'), 'dy') < -100, keys(p));

  const swipe = (dx, dy, saved) => {
    const q = page(saved);
    q.touch(1, 120, 300); q.touch(2, 180, 300); q.touch(3, 240, 300);
    q.slide([1, 2, 3], dx, dy, 12);
    q.lift(1); q.lift(2); q.lift(3);
    q.wait(300);
    return q;
  };
  p = swipe(-10, 0);
  ok('three-finger swipe left goes to the next Space, once', keys(p) === 'ctrl+124' && p.world.sent.length === 1, JSON.stringify(p.world.sent));
  p = swipe(10, 0);
  ok('three-finger swipe right goes to the previous Space', keys(p) === 'ctrl+123' && p.world.sent.length === 1, JSON.stringify(p.world.sent));
  p = swipe(0, -10);
  ok('three-finger swipe up opens Mission Control', p.sent('app').length === 1 && p.sent('app')[0].name === 'mission' && p.world.sent.length === 1, JSON.stringify(p.world.sent));
  p = swipe(0, 10);
  ok('three-finger swipe down shows the app\'s windows', keys(p) === 'ctrl+125' && p.world.sent.length === 1, JSON.stringify(p.world.sent));

  p = swipe(-10, 0, { gestures: false });
  ok('with gestures switched off, three fingers do nothing', p.world.sent.length === 0, JSON.stringify(p.world.sent));
  p = page({ gestures: false });
  pinch(p, 4, 20);
  ok('with gestures switched off, a pinch sends no zoom keys', p.sent('k').length === 0, keys(p));

  p = page();
  p.touch(1, 120, 300); p.touch(2, 180, 300); p.touch(3, 240, 300); p.world.now += 60;
  p.lift(1); p.lift(2); p.lift(3);
  ok('a three-finger tap does nothing', p.world.sent.length === 0, JSON.stringify(p.world.sent));
}

// ---------- the Remote tab's button sets ----------
{
  // The stand-in browser has no real buttons, so the sets are read straight from the page.
  const sets = {};
  for (const m of html.matchAll(/<div class="set" data-set="(\w+)">([\s\S]*?)\n    <\/div>/g)) {
    sets[m[1]] = [...m[2].matchAll(/<button class="key[^"]*"([^>]*)>/g)].map((b) => {
      const attr = (name) => (b[1].match(new RegExp(' data-' + name + '="([^"]*)"')) || [])[1];
      return { key: attr('key'), mods: attr('mods'), media: attr('media'), app: attr('app') };
    });
  }
  const names = Object.keys(sets);
  ok('the Remote tab has Media, Stremio and Slides sets', names.join(',') === 'media,stremio,slides', names.join(','));
  ok('each set has a button in the picker', names.every((n) => html.includes(`data-mode="${n}"`)));

  const MODS = ['cmd', 'opt', 'ctrl', 'shift', 'fn'], MEDIA = ['play', 'next', 'prev', 'volup', 'voldown', 'mute'];
  const bad = [];
  for (const [name, buttons] of Object.entries(sets)) {
    for (const b of buttons) {
      const one = [b.key, b.media, b.app].filter((v) => v !== undefined).length === 1;
      const keyOk = b.key === undefined || (/^\d+$/.test(b.key) && Number(b.key) <= 255);
      const modsOk = b.mods === undefined || (b.key !== undefined && b.mods.split(',').every((m) => MODS.includes(m)));
      const mediaOk = b.media === undefined || MEDIA.includes(b.media);
      const appOk = b.app === undefined || ['mission', 'stremio'].includes(b.app);
      if (!(one && keyOk && modsOk && mediaOk && appOk)) bad.push(name + ':' + JSON.stringify(b));
    }
  }
  ok('every remote button sends something the Mac accepts', bad.length === 0, bad.join(' '));

  const has = (set, key, mods) => (sets[set] || []).some((b) => b.key === String(key) && (b.mods || '') === (mods || ''));
  ok('Stremio: full screen is a plain F, play is Space, next episode is Shift+N',
    has('stremio', 3) && has('stremio', 49) && has('stremio', 45, 'shift'));
  ok('Stremio: has a button that opens Stremio', (sets.stremio || []).some((b) => b.app === 'stremio'));
  ok('Media: full screen is still Ctrl+Cmd+F', has('media', 3, 'ctrl,cmd'));
  ok('Slides: plain arrows for previous and next', has('slides', 123) && has('slides', 124));

  ok('the Remote tab starts on Media', page().el('#remote').dataset.mode === 'media');
  ok('the last chosen set is remembered', page({ remote: 'stremio' }).el('#remote').dataset.mode === 'stremio');
  ok('an unknown saved set falls back to Media', page({ remote: 'nope' }).el('#remote').dataset.mode === 'media');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
