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
import * as qs from '../app/js/quests.js';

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
  // The flow clock and the run-closing guard are production code too: the
  // confirmation dialog and a hidden page share them.
  'flowPaused', 'flowNow', 'holdFlow', 'releaseFlow', 'waitFlowFree',
  'closeRun', 'noteChineseProblem', 'openConfirm', 'closeConfirm', 'finale',
  'endExtra', 'renderChineseSheet', 'showResult', 'showFinal',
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
  focus() { this.focused = true; }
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
  const calls = { correct: 0, wrong: 0, carry: 0, hanamaru: 0, celebrate: 0, noteProblem: [], chinese: [], solve: [], result: 0, final: 0 };
  const inject = { hanamaru: null, celebrate: null, capsuleDone: null, carry: null, fxBurst: null, finale: null, audioFinale: null, gong: null, bigStamp: null, result: null, final: null, addRecord: null, notePlay: null };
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
    stepMisses: 0, clearing: null, comboPeak: 0,
    wrongList: [], newUnlocks: [], newMastered: [], newStars: {}, plan_: null,
    pauseReasons: [], pauseTotal: 0, pauseAt: 0, flowWaiters: [], resultRun: null, finalRun: null,
    plan: { mode: 'level', isChinese: false, legacy: false, extra: () => problem },
  };

  const audio = {
    now: () => clock.now(),
    unlock() {}, startMusic() {}, jingle() {}, keyTap() {}, grab() {},
    place() {}, erase() {}, land() {}, play() {}, unit() {}, setReach() {},
    correct() { calls.correct += 1; },
    wrong() { calls.wrong += 1; },
    finale() { if (inject.audioFinale) inject.audioFinale(); },
    gong() { if (inject.gong) inject.gong(); },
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

  const store = {
    load: () => ({}), save() {}, dayKey: () => '2024-01-01',
    addRecord(rec) { if (inject.addRecord) inject.addRecord(rec); return { id: 'rec-1' }; },
    updateRecord(id, patch) { return { id, ...patch }; },
  };
  const statsObj = {};
  const growth = {
    noteSolve(_s, info) { calls.solve.push(info); },
    notePlay(_s, info) { if (inject.notePlay) inject.notePlay(info); },
    noteDopa() {},
  };

  const stubs = {
    $: el,
    $$: (selector) => document.querySelectorAll(selector),
    S, sheet, card, stage, body, padButtons: {},
    document, audio, hero, crowd: [], fx, fxBack, i18n, store, growth,
    recording: () => true,
    stats: () => statsObj,
    layoutActors() {}, setConfirmFace() {},
    bigStamp() { if (inject.bigStamp) inject.bigStamp(); },
    ul: { variant: (v) => v || 'classic' },
    BASIC_SCORE: 100, EXTRA_MS: 90000, fmtTime: () => '0:00', fmtDopa: () => '0',
    modeName: () => 'mode', renderSkillNews() {}, renderGrowth() {}, renderQuestMini() {},
    checkTrophies: () => [], setReviewButton() {}, countUp() {},
    // The real showResult / showFinal run; reaching their last step (the screen
    // switch) is how the tests see that a run was closed.
    showScreen(name) { S.screen = name; if (name === 'result') calls.result += 1; if (name === 'final') calls.final += 1; },
    demoAfterResult() {},
    FINALES: { classic: async () => { if (inject.finale) await inject.finale(); } },
    noteProblem(p, firstTry) { calls.noteProblem.push({ p, firstTry }); },
    questNote(ev) { if (ev && ev.type === 'solve') calls.chinese.push(ev); },
    hanamaru(...args) {
      calls.hanamaru += 1;
      if (inject.hanamaru) return inject.hanamaru(...args);
    },
    celebrate(...args) {
      calls.celebrate += 1;
      if (inject.celebrate) return inject.celebrate(...args);
    },
    capsuleDone() { if (inject.capsuleDone) return inject.capsuleDone(); return false; },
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
    // Same defaults as core.js: production calls clamp(E) with one argument.
    clamp: (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v)),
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
// The fake clock moves its time to the target before flushing the promise
// chain, so a timer registered by that chain lands after the target. Two
// steps let a chain that only schedules its wait after an await run.
const settle = async (h, ms) => { await advance(h, 0); await advance(h, ms); };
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

// ------------------------------------------- confirmation dialog vs. the flow
// Regression: the dialog froze the clocks but not setTimeout, so a question
// could change underneath it and the blind `qStart += paused` compensation
// then gave the new question a negative time (-620 ms in the browser).
test('a dialog opened while the question clears keeps the question and its time', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  await start(h);

  h.ctx.press('5');
  h.ctx.press('4');
  await advance(h, 100);
  h.ctx.openConfirm({ title: 't', msg: 'm', yes: 'y', no: 'n', onYes() {} });
  await advance(h, 1350); // the transition timer runs out behind the dialog

  assert.equal(h.S.qi, 0, 'the question index must not move behind the dialog');
  assert.equal(h.S.problem, p, 'the question stays the one that was answered');
  assert.equal(h.S.ready, false, 'input stays locked while the dialog is open');

  h.ctx.closeConfirm();
  await advance(h, 100);
  assert.equal(h.S.qi, 1, 'the next question starts after the dialog closes');
  assert.equal(h.S.problem, next);
  assert.equal(h.S.ready, true);

  h.ctx.press('1');
  h.ctx.press('0');
  assert.ok(h.S.qMs >= 0, `question time must not be negative (got ${h.S.qMs})`);
  await advance(h, 2000);
  assert.equal(h.S.solved, 2, 'both questions are scored exactly once');
  assert.equal(h.calls.noteProblem.length, 2);
});

test('a dialog opened after the answer was scored does not shift the next question', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  await start(h);

  h.ctx.press('5');
  h.ctx.press('4');
  const answeredMs = h.S.qMs;
  await advance(h, 2000);
  assert.equal(h.S.qi, 1);
  assert.equal(h.S.ready, true);

  h.ctx.openConfirm({ title: 't', msg: 'm', yes: 'y', no: 'n', onYes() {} });
  await advance(h, 2000);
  h.ctx.closeConfirm();
  await advance(h, 50);

  h.ctx.press('1');
  h.ctx.press('0');
  assert.ok(h.S.qMs >= 0, `question time must not be negative (got ${h.S.qMs})`);
  assert.ok(h.S.qMs < 1500, 'the dialog time is not charged to the question');
  assert.equal(answeredMs >= 0, true);
  await advance(h, 2000);
  assert.equal(h.S.solved, 2);
});

test('dialog time is not charged to a question that was open when it appeared', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const h = harness({ problem: p });
  await start(h);

  h.ctx.press('5'); // half answered, first digit in
  h.ctx.openConfirm({ title: 't', msg: 'm', yes: 'y', no: 'n', onYes() {} });
  await advance(h, 5000);
  h.ctx.closeConfirm();
  await advance(h, 50);
  h.ctx.press('4');
  assert.ok(h.S.qMs >= 0 && h.S.qMs < 1000, `5 s in the dialog must not count (got ${h.S.qMs})`);
});

test('the last problem waits for the dialog, then shows the result exactly once', async () => {
  const p = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p });
  h.S.N = 1;
  await start(h);

  h.ctx.press('1');
  h.ctx.press('0');
  await settle(h, 100);
  h.ctx.openConfirm({ title: 't', msg: 'm', yes: 'y', no: 'n', onYes() {} });
  await advance(h, 3000);
  assert.equal(h.calls.result, 0, 'no result screen behind the dialog');
  assert.equal(h.S.screen, 'play');

  h.ctx.closeConfirm();
  await settle(h, 3000);
  assert.equal(h.calls.result, 1, 'the result screen appears once the dialog closes');
  assert.equal(h.S.solved, 1);
});

test('closeRun closes a run once and never revives a run that was left', () => {
  const h = harness({ problem: makeProblem('g2-kuku25', makeRng(29)) });
  h.S.screen = 'play';
  h.S.run = 3;
  assert.equal(h.ctx.closeRun('result', 3), true);
  assert.equal(h.ctx.closeRun('result', 3), false, 'the same run cannot close twice');
  assert.equal(h.calls.result, 1);

  assert.equal(h.ctx.closeRun('result', 2), false, 'an old run must not come back');
  assert.equal(h.calls.result, 1);

  h.S.run = 4;
  h.S.screen = 'play';
  assert.equal(h.ctx.closeRun('final', 4), true);
  assert.equal(h.ctx.closeRun('final', 4), false);
  assert.equal(h.calls.final, 1);

  h.S.screen = 'title';
  h.S.run = 5;
  assert.equal(h.ctx.closeRun('final', 5), false, 'nothing is shown off the play screen');
});

// ------------------------------------------- finale / endExtra isolation
test('a throwing finale sound still shows the result screen', async () => {
  const p = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p });
  h.S.N = 1;
  h.inject.audioFinale = () => { throw new Error('injected audio.finale'); };
  await start(h);

  h.ctx.press('1');
  h.ctx.press('0');
  await settle(h, 4000);

  assert.equal(h.S.solved, 1, 'the problem is still scored');
  assert.equal(h.calls.result, 1, 'the result screen is shown');
  assert.equal(h.S.screen, 'result');
  assert.equal(h.S.ready, false, 'no duplicate answering after the finale');
});

test('a throwing finale animation still shows the result screen', async () => {
  const p = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p });
  h.S.N = 1;
  h.inject.finale = () => { throw new Error('injected FINALES.classic'); };
  await start(h);

  h.ctx.press('1');
  h.ctx.press('0');
  await settle(h, 4000);

  assert.equal(h.calls.result, 1);
  assert.equal(h.S.screen, 'result');
});

test('the finale does not show a result for a run the player already left', async () => {
  const p = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p });
  h.S.N = 1;
  let release;
  h.inject.finale = () => new Promise((resolve) => { release = resolve; });
  await start(h);

  h.ctx.press('1');
  h.ctx.press('0');
  await settle(h, 200);
  h.S.run += 1; // back to the title / a new game while the finale runs
  release();
  await settle(h, 4000);

  assert.equal(h.calls.result, 0, 'the old run must not come back');
});

test('a failing result save is reported and the result screen still renders', async () => {
  const p = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p });
  h.S.N = 1;
  h.inject.addRecord = () => { throw new Error('injected addRecord'); };
  const errors = [];
  const realError = console.error;
  console.error = (...args) => { errors.push(args.join(' ')); };
  try {
    await start(h);
    h.ctx.press('1');
    h.ctx.press('0');
    await settle(h, 4000);
  } finally { console.error = realError; }

  assert.equal(h.calls.result, 1, `the result screen is shown (errors: ${errors.join(' | ')})`);
  assert.equal(h.S.screen, 'result');
  assert.equal(h.S.record, null);
  assert.ok(errors.some((e) => e.includes('Result save failed')), 'the failure is not swallowed');
  assert.equal(h.document.querySelector('#r-ok').innerHTML.startsWith('1'), true, 'the screen is still filled in');
});

test('endExtra isolates its effects and shows the final screen exactly once', async () => {
  const p = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p });
  h.S.mode = 'extra';
  h.S.extra = { score: 0, solved: 0, misses: 0, end: 0, over: false };
  h.inject.gong = () => { throw new Error('injected gong'); };
  h.inject.bigStamp = () => { throw new Error('injected bigStamp'); };
  await start(h);

  const a = h.ctx.endExtra();
  const b = h.ctx.endExtra(); // the frame loop can fire twice
  await settle(h, 2000);
  await Promise.all([a, b]);

  assert.equal(h.S.extra.over, true);
  assert.equal(h.calls.final, 1, 'the final screen is shown once');
  assert.equal(h.S.ready, false, 'no answering after the extra time is over');
});

test('endExtra after leaving play does not show the final screen', async () => {
  const h = harness({ problem: makeProblem('g2-kuku25', makeRng(29)) });
  h.S.mode = 'extra';
  h.S.extra = { score: 0, solved: 0, misses: 0, end: 0, over: false };
  h.S.screen = 'title';
  const done = h.ctx.endExtra();
  await settle(h, 2000);
  await done;
  assert.equal(h.calls.final, 0);
});

// ------------------------------------------- hidden page / background time
test('a hidden page freezes the flow clock: no extra time and no question time is lost', async () => {
  const h = harness({ problem: makeProblem('g2-kuku25', makeRng(29)) });
  await start(h);
  h.S.extra.end = h.ctx.flowNow() + 90000;
  h.S.qStart = h.ctx.flowNow();
  const before = h.ctx.flowNow();

  h.ctx.holdFlow('hidden');
  await advance(h, 30000);
  assert.equal(h.ctx.flowNow(), before, 'the flow clock stands still while hidden');
  assert.equal(h.S.extra.end - h.ctx.flowNow(), 90000, 'the extra countdown is untouched');
  assert.equal(h.ctx.flowNow() - h.S.qStart, 0, 'the question time is untouched');

  h.ctx.releaseFlow('hidden');
  assert.equal(h.ctx.flowNow(), before, 'coming back does not jump forward');
  await advance(h, 1000);
  assert.equal(h.ctx.flowNow(), before + 1000, 'the clock runs again after returning');
});

test('the dialog and a hidden page share one pause and release independently', async () => {
  const h = harness({ problem: makeProblem('g2-kuku25', makeRng(29)) });
  await start(h);
  const before = h.ctx.flowNow();

  h.ctx.holdFlow('confirm');
  await advance(h, 1000);
  h.ctx.holdFlow('hidden');
  await advance(h, 2000);
  h.ctx.releaseFlow('confirm');
  await advance(h, 1000);
  assert.equal(h.ctx.flowNow(), before, 'still paused by the hidden page');

  h.ctx.releaseFlow('hidden');
  assert.equal(h.ctx.flowNow(), before, 'the whole span is charged once');
  await advance(h, 500);
  assert.equal(h.ctx.flowNow(), before + 500);
});

// ------------------------------------------- Chinese shares the statistics
function chineseProblem(missing = '春', suffix = '风') {
  return {
    kind: 'chinese', subject: 'chinese', subType: 'idiom', title: 'chineseTitle', text: `[ ? ]${suffix}`,
    rawQuestion: { prefix: '一', suffix, missing, explanation: 'explanation' },
    options: [missing, '夏'], answer: missing, answerText: missing, explanation: 'explanation',
    rows: 3, cols: 7, bracket: null, lines: [],
    cells: [{ id: 'ch-target', r: 1, c: 3, cs: 2, text: missing, kind: 'input', cls: 'ch-target' }],
    steps: [{ cell: 'ch-target', digit: missing, label: 'pick', help: { text: 'help' } }],
  };
}

test('a Chinese answer feeds the shared statistics and the daily quests', async () => {
  const p = chineseProblem();
  const next = chineseProblem('夏', '天');
  const h = harness({ problem: p, next: [next] });
  h.S.subject = 'chinese';
  h.S.plan = { mode: 'level', isChinese: true, grade: 1, deck: null, extra: () => p };
  await start(h);

  h.ctx.press('春');
  await advance(h, 2000);

  assert.equal(h.calls.noteProblem.length, 0, 'no math mistake queue / skill progress for Chinese');
  assert.equal(h.S.solved, 1);
  assert.equal(h.calls.solve.length, 1, 'the shared statistics see the answer');
  const s = h.calls.solve[0];
  assert.equal(s.cells, 1, 'one Chinese question is one answer cell');
  assert.equal(s.firstTry, true);
  assert.equal(s.misses, 0);
  assert.equal(s.review, false);
  assert.equal(s.extra, false);
  assert.equal(s.extraSolved, 0);

  assert.equal(h.calls.chinese.length, 1, 'the quest board sees the answer');
  const ev = h.calls.chinese[0];
  assert.equal(ev.type, 'solve');
  assert.equal(ev.firstTry, true);
  assert.equal(ev.skill, null);
  assert.equal(ev.skillState, null);
  assert.equal(ev.review, false);
  assert.equal(ev.extra, false);
});

test('Chinese answers move first-try / extra quests but never new / learn / review ones', async () => {
  const state = {
    day: '2024-01-01', rewarded: false,
    list: ['first5', 'new1', 'learn10', 'review1', 'extra5'].map((id) => ({ id, goal: 10, prog: 0, done: false })),
  };
  const ev = { type: 'solve', firstTry: true, review: false, extra: true, skill: null, skillState: null, subject: 'chinese' };
  qs.questEvent(state, ev);
  const prog = Object.fromEntries(state.list.map((q) => [q.id, q.prog]));
  assert.equal(prog.first5, 1, 'first-try quest progresses in Chinese');
  assert.equal(prog.extra5, 1, 'extra quest progresses in Chinese');
  assert.equal(prog.new1, 0, 'the math NEW quest does not progress');
  assert.equal(prog.learn10, 0, 'the math learning quest does not progress');
  assert.equal(prog.review1, 0, 'the math review quest does not progress');

  // A math answer still carries the skill state, so those quests still work.
  const mathEv = { type: 'solve', firstTry: true, review: false, extra: false, skill: 'g1-add', skillState: 'new' };
  qs.questEvent(state, mathEv);
  const after = Object.fromEntries(state.list.map((q) => [q.id, q.prog]));
  assert.equal(after.new1, 1);
  assert.equal(after.learn10, 1);
});

test('the math path still records the skill and the answer-cell count', async () => {
  const p = makeProblem('g2-kuku891', makeRng(18));
  const next = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p, next: [next] });
  await start(h);
  h.ctx.press('5');
  h.ctx.press('4');
  await advance(h, 2000);
  assert.equal(h.calls.noteProblem.length, 1, 'math keeps the mistake queue / skill progress');
  assert.equal(h.calls.solve.length, 0, 'math statistics stay inside noteProblem');
});

// ------------------------------------------- result screen bookkeeping
test('notePlay receives the grade and the weekday for the trophy flags', async () => {
  const p = makeProblem('g2-kuku25', makeRng(29));
  const h = harness({ problem: p });
  h.S.N = 1;
  h.S.plan = { mode: 'grade', grade: 4, extra: () => p };
  const seen = [];
  h.inject.notePlay = (info) => seen.push(info);
  await start(h);

  h.ctx.press('1');
  h.ctx.press('0');
  await settle(h, 4000);

  assert.equal(seen.length, 1);
  assert.equal(seen[0].grade, 4, 'grade-play trophies need the grade');
  assert.equal(seen[0].mode, 'grade');
  assert.equal(seen[0].weekday, new Date().getDay(), 'the Sunday flag needs the weekday');
  assert.equal(typeof seen[0].timeMs, 'number');
  assert.equal(seen[0].day, '2024-01-01');
});
