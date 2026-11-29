// Storage access from the app shell: a blocked localStorage (SecurityError in
// private mode / embedded webviews / file://) must never break the app, and the
// Chinese "already seen" list must stay a list of ids whatever the save holds.
// The real production functions are lifted out of app/js/main.js and executed
// in node:vm; only the DOM/storage boundary is faked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const MAIN_URL = new URL('../app/js/main.js', import.meta.url);
const MAIN_SRC = fs.readFileSync(process.env.DOPA_MAIN_JS || MAIN_URL, 'utf8');

function extractFunction(name) {
  const marker = new RegExp(`(?:^|\\n)(?:async\\s+)?function\\s+${name}\\s*\\(`, 'm');
  const m = marker.exec(MAIN_SRC);
  assert.ok(m, `main.js declares function ${name}`);
  const start = MAIN_SRC[m.index] === '\n' ? m.index + 1 : m.index;
  const end = MAIN_SRC.indexOf('\n}', start);
  assert.ok(end > start, `main.js closes function ${name}`);
  return MAIN_SRC.slice(start, end + 2);
}

// The two constants are read from the shipped source so the test cannot drift.
const consts = /const CH_SEEN_KEY = '[^']+';[\s\S]*?const CH_SEEN_MAX = \d+;/.exec(MAIN_SRC);
assert.ok(consts, 'main.js declares the Chinese seen key and limit');

function memory(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k), _m: m,
  };
}

function harness({ storage = memory(), blocked = false } = {}) {
  const ctx = vm.createContext({
    console,
    ChineseDeck: { idOf: (p) => (p && p.id) || null },
  });
  vm.runInContext(
    `${consts[0]}\n${['readLocal', 'writeLocal', 'chineseSeen', 'markChineseSeen'].map(extractFunction).join('\n\n')}\n`
    + 'globalThis.api = { readLocal, writeLocal, chineseSeen, markChineseSeen };',
    ctx,
    { filename: 'main.js:storage' },
  );
  // The real app reads `globalThis.localStorage`, which throws when blocked.
  Object.defineProperty(ctx, 'localStorage', {
    configurable: true,
    get() { if (blocked) throw new Error('SecurityError: storage is blocked'); return storage; },
  });
  return { ctx, api: ctx.api, storage };
}

// ---------------------------------------------------------------- blocked storage
test('a throwing localStorage getter does not throw on read or write', () => {
  const h = harness({ blocked: true });
  assert.doesNotThrow(() => h.api.readLocal('dopa-subject'));
  assert.equal(h.api.readLocal('dopa-subject'), null);
  assert.equal(h.api.writeLocal('dopa-subject', 'chinese'), false);
  assert.doesNotThrow(() => h.api.chineseSeen());
  assert.equal(h.api.chineseSeen().size, 0);
  assert.equal(h.api.markChineseSeen({ id: 'g1|idiom|a|b' }), false, 'a blocked write is reported, not thrown');
});

test('a missing localStorage is tolerated as well', () => {
  const h = harness();
  Object.defineProperty(h.ctx, 'localStorage', { configurable: true, value: undefined });
  assert.equal(h.api.readLocal('dopa-subject'), null);
  assert.equal(h.api.writeLocal('dopa-subject', 'math'), false);
});

test('reads and writes go through the guarded helpers', () => {
  const h = harness({ storage: memory({ 'dopa-subject': 'chinese' }) });
  assert.equal(h.api.readLocal('dopa-subject'), 'chinese');
  assert.equal(h.api.writeLocal('dopa-subject', 'math'), true);
  assert.equal(h.storage.getItem('dopa-subject'), 'math');
});

// ---------------------------------------------------------------- seen list
test('the Chinese seen list keeps only ids, whatever the save holds', () => {
  const raw = JSON.stringify(['a', 3, null, { x: 1 }, '', 'a', 'b']);
  const h = harness({ storage: memory({ 'dopa-chinese-seen': raw }) });
  const seen = h.api.chineseSeen();
  assert.deepEqual([...seen], ['a', 'b'], 'junk entries are dropped and duplicates collapse');

  const bad = harness({ storage: memory({ 'dopa-chinese-seen': '{"not":"a list"}' }) });
  assert.equal(bad.api.chineseSeen().size, 0);
  const broken = harness({ storage: memory({ 'dopa-chinese-seen': '{broken' }) });
  assert.equal(broken.api.chineseSeen().size, 0);
});

test('marking a Chinese question seen appends once and rewrites a clean list', () => {
  const h = harness({ storage: memory({ 'dopa-chinese-seen': JSON.stringify(['old', 7, null]) }) });
  assert.equal(h.api.markChineseSeen({ id: 'g2|idiom|一|春' }), true);
  assert.deepEqual(JSON.parse(h.storage.getItem('dopa-chinese-seen')), ['old', 'g2|idiom|一|春']);
  // Marking the same question again does not duplicate it.
  assert.equal(h.api.markChineseSeen({ id: 'g2|idiom|一|春' }), true);
  assert.deepEqual(JSON.parse(h.storage.getItem('dopa-chinese-seen')), ['old', 'g2|idiom|一|春']);
  // A problem without an id is ignored without touching the list.
  assert.equal(h.api.markChineseSeen({}), false);
  assert.deepEqual(JSON.parse(h.storage.getItem('dopa-chinese-seen')), ['old', 'g2|idiom|一|春']);
});

test('the seen list is capped and drops the oldest ids', () => {
  const many = Array.from({ length: 510 }, (_, i) => `id${i}`);
  const h = harness({ storage: memory({ 'dopa-chinese-seen': JSON.stringify(many) }) });
  assert.equal(h.api.chineseSeen().size, 500);
  h.api.markChineseSeen({ id: 'newest' });
  const out = JSON.parse(h.storage.getItem('dopa-chinese-seen'));
  assert.equal(out.length, 500);
  assert.equal(out[out.length - 1], 'newest');
  assert.equal(out.includes('id0'), false);
});

// ---------------------------------------------------------------- source guard
test('main.js never touches localStorage directly', () => {
  assert.equal(/\blocalStorage\s*\./.test(MAIN_SRC), false, 'all access goes through readLocal / writeLocal');
  assert.match(MAIN_SRC, /subject: readLocal\('dopa-subject'\)/, 'the subject is read defensively at boot');
  assert.match(MAIN_SRC, /writeLocal\('dopa-subject', 'chinese'\)/, 'the subject switch survives a blocked storage');
});
