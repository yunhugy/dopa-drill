// Real answer-path tests: functions are lifted out of app/js/main.js by their
// declaration markers and executed in node:vm against a minimal fake DOM.
// No production logic is re-implemented here; only external boundaries are
// stubbed: DOM, timers, audio, mascot/FX visuals, store and progress hooks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { makeRng, makeProblem } from '../app/js/problems.js';
import { extraPoints } from '../app/js/scoring.js';

const MAIN_URL = new URL('../app/js/main.js', import.meta.url);
// DOPA_MAIN_JS is only used to replay this suite against a baseline copy of
// main.js (e.g. `git show 6d035fd:app/js/main.js > /tmp/main.js`).
const MAIN_SRC = fs.readFileSync(process.env.DOPA_MAIN_JS || MAIN_URL, 'utf8');

// Injected visual errors are expected to be caught by production code. This
// handler only keeps the baseline (pre-fix) rejections from killing the run.
const injectedRejections = [];
process.on('unhandledRejection', (err) => { injectedRejections.push(err); });

// ---------------------------------------------------------------- extraction
// Each production function starts at a column-0 `function` / `async function`
// marker and ends at the next column-0 `}` (the file's own formatting). This
// keeps the exact shipped source; nothing is rewritten.
function extractFunction(name) {
  const marker = new RegExp(`(?:^|\\n)(?:async\\s+)?function\\s+${name}\\s*\\(`, 'm');
  const m = marker.exec(MAIN_SRC);
  assert.ok(m, `main.js declares function ${name}`);
  const start = MAIN_SRC[m.index] === '\n' ? m.index + 1 : m.index;
  const end = MAIN_SRC.indexOf('\n}', start);
  assert.ok(end > start, `main.js closes function ${name}`);
  const code = MAIN_SRC.slice(start, end + 2);
  assert.match(code, new RegExp(`function\\s+${name}\\s*\\(`));
  return code;
}

const PRODUCTION = [
  'burstKinds', 'renderSheet', 'fitSheet', 'activate', 'pressVisual', 'press',
  'carry', 'erase', 'onCorrect', 'onWrong', 'updateTally', 'clearProblem',
  'setupProblem',
];

// ---------------------------------------------------------------- fake DOM
class ClassList {
  constructor() { this.set = new Set(); }
  add(...names) { names.forEach((n) => this.set.add(n)); }
  remove(...names) { names.forEach((n) => this.set.delete(n)); }
  toggle(name, on) {
    const value = on === undefined ? !this.set.has(name) : !!on;
    if (value) this.set.add(name); else this.set.delete(name);
    return value;
  }
  contains(name) { return this.set.has(name); }
}

function makeStyle() {
  return {
    setProperty(name, value) { this[name] = String(value); },
    getPropertyValue(name) { return this[name] ?? ''; },
    removeProperty(name) { delete this[name]; },
  };
}

class FakeEl {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.children = [];
    this.classList = new ClassList();
    this.style = makeStyle();
    this.dataset = {};
    this.hidden = false;
    this.parentElement = null;
    this.clientWidth = 390;
    this.id = '';
    this._text = '';
    this._html = '';
  }
  get className() { return [...this.classList.set].join(' '); }
  set className(value) {
    this.classList.set = new Set(String(value).split(/\s+/).filter(Boolean));
  }
  get textContent() { return this._text; }
  set textContent(value) {
    this._text = String(value);
    if (this._text === '') this.children = [];
  }
  get innerHTML() { return this._html; }
  set innerHTML(value) { this._html = String(value); this._text = ''; this.children = []; }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener() {}
  removeEventListener() {}
  getBoundingClientRect() {
    return { left: 10, top: 20, width: 200, height: 100, right: 210, bottom: 120 };
  }
}

// ---------------------------------------------------------------- fake clock
function makeClock() {
  let time = 0;
  let seq = 0;
  const timers = new Map();
  const flush = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };
  const clock = {
    setTimeout(fn, ms = 0) {
      const id = ++seq;
      timers.set(id, { at: time + Math.max(0, Number(ms) || 0), fn });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    now: () => time,
    pending: () => timers.size,
    async advance(ms) {
      const target = time + ms;
      for (;;) {
        let nextId = null;
        let next = null;
        for (const [id, timer] of timers) {
          if (timer.at > target) continue;
          if (!next || timer.at < next.at || (timer.at === next.at && id < nextId)) {
            nextId = id; next = timer;
          }
        }
        if (!next) break;
        timers.delete(nextId);
        time = next.at;
        next.fn();
        await flush();
      }
      time = target;
      await flush();
    },
  };
  return clock;
}

// ---------------------------------------------------------------- harness
function harness({ problem, next = [], reduced = false } = {}) {
  const clock = makeClock();
  const calls = { correct: 0, wrong: 0, carry: 0, hanamaru: 0, celebrate: 0, noteProblem: [] };
  const inject = { hanamaru: null, celebrate: null, capsuleDone: null, carry: null, fxBurst: null };
  const captured = [];
  const nextQueue = [...next];

  const els = new Map();
  const el = (selector) => {
    if (!els.has(selector)) els.set(selector, new FakeEl());
    return els.get(selector);
  };
  const sheet = el('#sheet');
  const card = el('#card');
  const stage = el('#stage');
  const body = new FakeEl('body');
  const wrap = new FakeEl('div');
  wrap.clientWidth = 390;
  wrap.appendChild(sheet);
  const pips = Array.from({ length: 10 }, () => new FakeEl('span'));

  const document = {
    body,
    createElement: (tag) => new FakeEl(tag),
    querySelector: (selector) => el(selector),
    querySelectorAll: (selector) => {
      if (selector === '.pip') return pips;
      if (selector === '.cell.active' || selector === '.cell.hint-glow') return [];
      return [];
    },
  };

  const S = {
    screen: 'play', subject: 'math', N: 10, run: 1, qi: 0, problems: [problem],
    problem: null, step: 0, E: 0.06, ready: false, reach: false, shownWrong: null,
    wrongInQ: false, firstTry: 0, solved: 0, misses: 0, combo: 0, comboEnd: 0,
    comboLimit: 1, startT: 0, endT: 0, targetMs: 0, mode: 'basic',
    extra: { score: 0, solved: 0, misses: 0, end: 0, over: false },
    digitsDone: 0, digitsTotal: 1, reduced, motion: 1, confirm: false,
    dopa: { L: 0, shown: 0, unit: '' }, kick: 0, flash: 0, shake: 0,
    cells: {}, lines: {}, idleAt: 0, busyUntil: 0, qStart: 0, qMisses: 0, qMs: 0,
    stepMisses: 0, clearing: null,
    plan: { mode: 'level', isChinese: false, legacy: false, extra: () => problem },
  };

  const audio = {
    unlock() {}, startMusic() {}, jingle() {}, keyTap() {}, grab() {},
    place() {}, erase() {}, land() {}, play() {}, unit() {}, setReach() {},
    correct() { calls.correct += 1; },
    wrong() { calls.wrong += 1; },
    clear() {}, reachHit() {},
  };

  const hero = {
    carry(from, to, digit, opts) {
      calls.carry += 1;
      captured.push(opts);
      if (inject.carry) return inject.carry(from, to, digit, opts);
      if (opts.onGrab) opts.onGrab();
      if (opts.onPlace) opts.onPlace();
    },
    earL: { kick() {} }, earR: { kick() {} },
    setFace() {}, resetFace() {}, hop() {}, hurt() {}, celebrate() {},
    point() {}, swipe() {}, reachPose() {}, kick() {},
    get headCenter() { return { x: 100, y: 100 }; },
  };

  const fx = {
    burst() { if (inject.fxBurst) inject.fxBurst(); },
    ring() {}, add() {}, puff() {}, streamers() {}, fireworks() {}, rain() {},
  };
  const fxBack = {
    burst() {}, ring() {}, add() {}, puff() {}, streamers() {}, fireworks() {}, rain() {},
  };

  const i18n = {
    t: (key) => key,
    cellTextI18n: (text) => String(text),
    problemTitle: (title) => String(title),
    stepLabel: (label) => String(label),
    stepHint: (hint) => String(hint),
    answerTextI18n: (text) => String(text),
    problemHelpText: (text) => String(text),
    getLanguage: () => 'ja',
  };

  const store = { load: () => ({}), save() {}, dayKey: () => '2024-01-01' };

  const stubs = {
    $: el,
    $$: (selector) => document.querySelectorAll(selector),
    S, sheet, card, stage, body, padButtons: {},
    document, audio, hero, crowd: [], fx, fxBack, i18n, store,
    noteProblem(p, firstTry) { calls.noteProblem.push({ p, firstTry }); },
    hanamaru(...args) {
      calls.hanamaru += 1;
      if (inject.hanamaru) return inject.hanamaru(...args);
    },
    celebrate(...args) {
      calls.celebrate += 1;
      if (inject.celebrate) return inject.celebrate(...args);
    },
    capsuleDone() { if (inject.capsuleDone) return inject.capsuleDone(); return false; },
    finale: async () => {},
    pointsPop() {}, endReach() {}, markChineseSeen() {}, giveHelp() {},
    armCombo() {}, addCombo() {}, breakCombo() {}, bumpDopa() {},
    startReach() {}, showCombo() {}, popEl() {}, reveal() {},
    capsuleIntro: async () => {}, cutin() {}, cardEnter: async () => {},
    basicE: () => 0.06, applyLevel() {},
    sessionProblem: () => problem,
    nextProblem: () => nextQueue.shift() || problem,
    params: { has: () => false, get: () => null },
    tween: (ms, fn) => { fn(1); return Promise.resolve(); },
    wait: (ms) => new Promise((resolve) => clock.setTimeout(resolve, ms)),
    centerOf: () => ({ x: 10, y: 10 }),
    clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
    lerp: (a, b, t) => a + (b - a) * t,
    easeOutBack: (x) => x, easeOutCubic: (x) => x, easeInCubic: (x) => x,
    easeInOutCubic: (x) => x, easeOutQuint: (x) => x,
    chance: () => false, rand: () => 0, now: clock.now,
    performance: { now: clock.now },
    requestAnimationFrame: (fn) => clock.setTimeout(fn, 16),
    getComputedStyle: () => ({ minHeight: '200px' }),
    innerWidth: 390, innerHeight: 844,
    console, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    extraPoints, EXTRA_TIERS: [], generate: () => problem,
  };

  const ctx = vm.createContext(stubs);
  vm.runInContext(PRODUCTION.map(extractFunction).join('\n\n'), ctx, {
    filename: 'main.js:extracted',
  });

  return {
    ctx, S, clock, calls, inject, captured, pips, initial: problem, els,
    document, sheet, card,
  };
}

async function start(h, p = h.initial) {
  h.S.problems = [p];
  h.S.qi = 0;
  h.S.step = 0;
  h.S.problem = null;
  h.S.ready = false;
  h.S.screen = 'play';
  h.S.wrongInQ = false;
  h.S.shownWrong = null;
  await h.ctx.setupProblem();
}

const advance = (h, ms) => h.clock.advance(ms);
const inputText = (h, id) => h.S.cells[id]?.textContent;

// ---------------------------------------------------------------- answer path
test('9×6=54: blank inputs, 5 then 4 completes once, next problem is blank', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  await start(h);

  assert.equal(p.answerText, '9 × 6 ＝ 54');
  assert.deepEqual(p.steps.map((s) => s.digit), ['5', '4']);
  assert.equal(inputText(h, 'x4'), '', 'input starts empty');
  assert.equal(inputText(h, 'x5'), '', 'input starts empty');
  assert.equal(h.S.ready, true);

  h.ctx.press('5');
  assert.equal(h.S.step, 1);
  assert.equal(inputText(h, 'x4'), '5');
  assert.equal(h.calls.correct, 1, 'first digit acknowledged exactly once');
  assert.equal(h.S.ready, true, 'next digit can be typed');

  h.ctx.press('4');
  assert.equal(h.S.step, 2);
  assert.equal(h.S.ready, false, 'last digit locks input until the problem clears');
  await advance(h, 2000);

  assert.equal(h.S.solved, 1, 'scored exactly once');
  assert.equal(h.S.qi, 1);
  assert.equal(h.S.problem, next, 'advanced to the next problem');
  assert.equal(h.S.ready, true, 'next problem is ready');
  assert.equal(h.calls.noteProblem.length, 1);
  assert.equal(h.calls.noteProblem[0].firstTry, true);
  assert.equal(h.pips[0].classList.contains('done'), true);
  assert.equal(inputText(h, 'x4'), '', 'next problem has blank inputs');
  assert.equal(inputText(h, 'x5'), '');
});

test('5×2=10: final digit 0 is accepted and the problem clears', async () => {
  const p = makeProblem('g2-kuku25', makeRng(29));
  const next = makeProblem('g2-kuku25', makeRng(0));
  const h = harness({ problem: p, next: [next] });
  await start(h);

  assert.equal(p.answerText, '5 × 2 ＝ 10');
  assert.deepEqual(p.steps.map((s) => s.digit), ['1', '0']);
  h.ctx.press('1');
  assert.equal(h.S.step, 1);
  h.ctx.press('0');
  assert.equal(h.S.step, 2);
  assert.equal(h.S.ready, false);
  await advance(h, 2000);

  assert.equal(h.S.solved, 1);
  assert.equal(h.S.qi, 1);
  assert.equal(h.S.problem, next);
  assert.equal(h.S.ready, true);
  assert.equal(inputText(h, 'x4'), '');
  assert.equal(
    Object.values(h.S.cells).some((el) => el.classList.contains('input') && el.textContent !== ''),
    false,
    'no input cell keeps a previous digit',
  );
});

test('single-digit product 5×1=5 completes in one press', async () => {
  const p = makeProblem('g2-kuku25', makeRng(0));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  await start(h);

  assert.equal(p.answerText, '5 × 1 ＝ 5');
  assert.equal(p.steps.length, 1);
  assert.deepEqual(p.steps.map((s) => s.digit), ['5']);
  h.ctx.press('5');
  assert.equal(h.S.ready, false);
  await advance(h, 2000);

  assert.equal(h.S.solved, 1);
  assert.equal(h.S.qi, 1);
  assert.equal(h.S.problem, next);
  assert.equal(h.S.ready, true);
  assert.equal(inputText(h, 'x4'), '');
  assert.equal(inputText(h, 'x5'), '');
});

test('wrong digit then correcting still solves, but is not first try', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  await start(h);

  h.ctx.press('7');
  assert.equal(h.S.step, 0, 'wrong digit does not advance');
  assert.equal(h.S.misses, 1);
  assert.equal(h.S.wrongInQ, true);
  assert.equal(inputText(h, 'x4'), '7');
  assert.equal(h.S.cells.x4.classList.contains('bad'), true);
  assert.equal(h.calls.wrong, 1);
  await advance(h, 500);

  h.ctx.press('5');
  h.ctx.press('4');
  await advance(h, 2000);

  assert.equal(h.S.solved, 1);
  assert.equal(h.S.firstTry, 0);
  assert.equal(h.S.qi, 1);
  assert.equal(h.calls.noteProblem.length, 1);
  assert.equal(h.calls.noteProblem[0].firstTry, false, 'mistake recorded for mastery');
  assert.equal(h.document.querySelector('#ng').textContent, '1');
});

// ---------------------------------------------------------------- stale carry
async function switchProblem(h, p) {
  h.S.problems = [p];
  h.S.qi = 0;
  h.S.problem = null;
  h.S.ready = false;
  await h.ctx.setupProblem();
}

test('stale carry timeout after a run switch cannot complete the old problem', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  await start(h);
  h.inject.carry = () => {}; // animation never reaches onPlace; timeout stays pending

  h.ctx.press('5');
  h.ctx.press('4');
  assert.equal(h.S.step, 2);
  assert.equal(h.S.ready, false);

  // startGame(): a new run and a fresh problem while the old timeouts are alive.
  h.S.run += 1;
  await switchProblem(h, next);
  await advance(h, 1000);

  assert.equal(h.S.solved, 0, 'old timeout must not score');
  assert.equal(h.S.qi, 0, 'old timeout must not advance the question index');
  assert.equal(h.S.problem, next, 'current problem is untouched');
  assert.equal(h.S.step, 0);
  assert.equal(h.S.ready, true);
  assert.equal(h.calls.correct, 0, 'onCorrect was not called for the old problem');
  assert.equal(inputText(h, 'x4'), '');
});

test('stale carry timeout after a run-counter change alone cannot complete', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const h = harness({ problem: p });
  await start(h);
  h.inject.carry = () => {};

  h.ctx.press('5');
  h.ctx.press('4');
  h.S.run += 1; // only the run changes; the problem object is still the same
  await advance(h, 1000);

  assert.equal(h.S.solved, 0);
  assert.equal(h.S.qi, 0);
  assert.equal(h.S.problem, p);
  assert.equal(h.calls.noteProblem.length, 0);
});

test('stale carry timeout after a problem switch (same run) cannot complete', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  await start(h);
  h.inject.carry = () => {};

  h.ctx.press('5');
  h.ctx.press('4');
  await switchProblem(h, next);
  await advance(h, 1000);

  assert.equal(h.S.solved, 0);
  assert.equal(h.S.qi, 0);
  assert.equal(h.S.problem, next);
  assert.equal(h.S.step, 0);
  assert.equal(h.S.ready, true);
  assert.equal(h.calls.correct, 0);
  assert.equal(h.calls.noteProblem.length, 0);
});

test('stale onPlace after leaving play cannot complete the old problem', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  await start(h);
  h.inject.carry = () => {};

  h.ctx.press('5');
  h.ctx.press('4');
  const lastOpts = h.captured[h.captured.length - 1];
  assert.ok(lastOpts && lastOpts.onPlace);
  h.S.screen = 'title';
  lastOpts.onPlace();
  await advance(h, 500);

  assert.equal(h.S.solved, 0);
  assert.equal(h.S.qi, 0);
  assert.equal(h.S.problem, p);
  assert.equal(h.calls.noteProblem.length, 0);
});

test('stale onPlace of a non-final digit after leaving play is ignored', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const h = harness({ problem: p });
  await start(h);
  h.inject.carry = () => {};

  h.ctx.press('5');
  const opts = h.captured[h.captured.length - 1];
  h.S.screen = 'title';
  opts.onPlace();
  await advance(h, 500);

  assert.equal(h.calls.correct, 0);
  assert.equal(h.S.solved, 0);
});

test('the same valid input can only finish its carry once', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const h = harness({ problem: p });
  await start(h);
  h.inject.carry = () => {};

  h.ctx.press('5');
  const opts = h.captured[h.captured.length - 1];
  opts.onPlace();
  opts.onPlace();
  await advance(h, 500);

  assert.equal(h.S.step, 1, 'one press advances one step');
  assert.equal(h.calls.correct, 1, 'onCorrect ran exactly once');
  assert.equal(h.S.solved, 0);
});

test('duplicate clearProblem entry while one is pending scores only once', async () => {
  const p = makeProblem('g2-kuku25', makeRng(29));
  const next = makeProblem('g2-kuku25', makeRng(0));
  const h = harness({ problem: p, next: [next] });
  await start(h);

  h.ctx.press('1');
  h.ctx.press('0'); // last digit -> clearProblem() is now waiting
  h.ctx.clearProblem(); // duplicate completion trigger for the same problem
  await advance(h, 2000);

  assert.equal(h.S.solved, 1, 'problem scored once');
  assert.equal(h.S.qi, 1, 'advanced one question only');
  assert.equal(h.S.problem, next);
  assert.equal(h.calls.noteProblem.length, 1);
  assert.equal(h.S.ready, true);
});

test('clearProblem at an incomplete step does nothing', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  await start(h);

  h.ctx.press('5'); // real press, step 1 of 2
  assert.equal(h.S.step, 1);
  h.ctx.clearProblem();
  await advance(h, 2000);

  assert.equal(h.S.solved, 0);
  assert.equal(h.S.qi, 0);
  assert.equal(h.S.problem, p);
  assert.equal(h.calls.noteProblem.length, 0);
  assert.equal(h.S.ready, true);
});

test('clearProblem entry outside play does not score even at the last step', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  await start(h);
  h.inject.carry = () => {}; // keep onCorrect from auto-triggering clearProblem

  h.ctx.press('5');
  h.ctx.press('4');
  assert.equal(h.S.step, 2, 'reached the last step through real presses');
  h.S.screen = 'title';
  h.ctx.clearProblem();
  await advance(h, 2000);

  assert.equal(h.S.solved, 0);
  assert.equal(h.S.qi, 0);
  assert.equal(h.S.problem, p);
  assert.equal(h.calls.noteProblem.length, 0);
});

test('two consecutive problems both complete (completion state resets)', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const p2 = makeProblem('g2-kuku25', makeRng(29));
  const p3 = makeProblem('g2-kuku25', makeRng(0));
  const h = harness({ problem: p, next: [p2, p3] });
  await start(h);

  h.ctx.press('5');
  h.ctx.press('4');
  await advance(h, 2000);
  assert.equal(h.S.solved, 1);
  assert.equal(h.S.problem, p2);
  assert.equal(h.S.ready, true);

  h.ctx.press('1');
  h.ctx.press('0');
  await advance(h, 2000);
  assert.equal(h.S.solved, 2);
  assert.equal(h.S.qi, 2);
  assert.equal(h.S.problem, p3);
  assert.equal(h.S.ready, true);
  assert.equal(h.calls.noteProblem.length, 2);
});

// ------------------------------------------- non-fatal effect failures
test('hanamaru throwing does not block advancing to the next problem', async () => {
  const p = makeProblem('g2-kuku25', makeRng(29));
  const next = makeProblem('g2-kuku25', makeRng(0));
  const h = harness({ problem: p, next: [next] });
  h.inject.hanamaru = () => { throw new Error('injected hanamaru'); };
  await start(h);

  h.ctx.press('1');
  h.ctx.press('0');
  await advance(h, 2000);

  assert.equal(h.S.solved, 1, 'still scored once');
  assert.equal(h.S.qi, 1);
  assert.equal(h.S.problem, next);
  assert.equal(h.S.ready, true, 'next problem is not locked');
  assert.equal(h.calls.noteProblem.length, 1);
  assert.equal(inputText(h, 'x4'), '');
});

test('celebrate throwing does not block advancing to the next problem', async () => {
  const p = makeProblem('g2-kuku25', makeRng(29));
  const next = makeProblem('g2-kuku25', makeRng(0));
  const h = harness({ problem: p, next: [next] });
  h.inject.celebrate = () => { throw new Error('injected celebrate'); };
  await start(h);

  h.ctx.press('1');
  h.ctx.press('0');
  await advance(h, 2000);

  assert.equal(h.S.solved, 1);
  assert.equal(h.S.qi, 1);
  assert.equal(h.S.problem, next);
  assert.equal(h.S.ready, true);
  assert.equal(h.calls.noteProblem.length, 1);
});

test('capsule completion effect throwing does not block advancing', async () => {
  const p = JSON.parse(JSON.stringify(makeProblem('g2-kuku25', makeRng(29))));
  p.capsule = { id: 'test-capsule', n: 1 };
  const next = makeProblem('g2-kuku25', makeRng(0));
  const h = harness({ problem: p, next: [next] });
  h.inject.capsuleDone = () => { throw new Error('injected capsule effect'); };
  await start(h);

  h.ctx.press('1');
  h.ctx.press('0');
  await advance(h, 2000);

  assert.equal(h.S.solved, 1);
  assert.equal(h.S.qi, 1);
  assert.equal(h.S.problem, next);
  assert.equal(h.S.ready, true);
});

test('fx.burst throwing on the last digit still clears the problem', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  h.inject.fxBurst = () => { throw new Error('injected fx.burst'); };
  await start(h);

  h.ctx.press('5');
  h.ctx.press('4');
  await advance(h, 2000);

  assert.equal(h.S.solved, 1, 'onCorrect visual failure must not swallow completion');
  assert.equal(h.S.qi, 1);
  assert.equal(h.S.problem, next);
  assert.equal(h.S.ready, true);
  assert.equal(h.calls.noteProblem.length, 1);
});

test('hero.carry throwing synchronously is contained and the 380ms fallback completes', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  h.inject.carry = () => { throw new Error('injected hero.carry'); };
  await start(h);

  assert.doesNotThrow(() => h.ctx.press('5'), 'press must not rethrow the animation error');
  await advance(h, 400);

  assert.equal(h.calls.carry, 1);
  assert.equal(h.S.step, 1);
  assert.equal(inputText(h, 'x4'), '5');
  assert.equal(h.calls.correct, 1, 'fallback timer still ran onCorrect');
});

test('hero.carry throwing on the last digit still advances via the fallback', async () => {
  const p = makeProblem('g2-kuku25', makeRng(0));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  h.inject.carry = () => { throw new Error('injected hero.carry'); };
  await start(h);

  assert.doesNotThrow(() => h.ctx.press('5'));
  await advance(h, 2000);

  assert.equal(h.S.solved, 1);
  assert.equal(h.S.qi, 1);
  assert.equal(h.S.problem, next);
  assert.equal(h.S.ready, true);
});
