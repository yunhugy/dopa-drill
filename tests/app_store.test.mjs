// Local persistence for the public app (id016, id017).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as store from '../app/js/store.js';
import * as growth from '../app/js/growth.js';

function memory(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k), _m: m,
  };
}

test('defaults when storage is empty, corrupted, or throwing', () => {
  store.reset();
  assert.equal(store.load(memory()).settings.count, 10);
  store.reset();
  assert.deepEqual(store.load(memory({ 'dopa-drill:v1': '{broken' })).history, []);
  store.reset();
  const bad = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(store.load(bad).settings.sound, true);
  assert.equal(store.save(bad), false);
});

test('records group by day with best score and streak', () => {
  store.reset();
  const mem = memory();
  globalThis.localStorage = mem;
  store.load(mem);
  const d = (s) => new Date(`${s}T10:00:00`);
  store.addRecord({ mode: 'basic', score: 100 }, d('2026-09-25'));
  const e = store.addRecord({ mode: 'basic', score: 100 }, d('2026-09-26'));
  store.updateRecord(e.id, { score: 410 });
  store.addRecord({ mode: 'basic', score: 100 }, d('2026-09-26'));
  store.addRecord({ mode: 'basic', score: 130 }, d('2026-09-27'));
  const m = store.monthSummary(2026, 8);
  assert.equal(m['2026-09-26'].best, 410);
  assert.equal(m['2026-09-26'].plays, 2);
  assert.equal(store.streak(d('2026-09-27')), 3);
  assert.equal(store.streak(d('2026-09-28')), 3);
  assert.equal(store.streak(d('2026-09-30')), 0);
  // Persisted and reloadable.
  store.reset(null);
  assert.equal(store.load(mem).history.length, 4);
  delete globalThis.localStorage;
});

test('reset removes every dopa-drill-prefixed key and preserves unrelated keys', () => {
  const mem = memory({ other: 'keep', 'dopa-drill:v1': '{}', 'dopa-drill:v2': '{}', 'dopa-drill': 'old', 'dopa-drill-future': 'future', 'other-dopa-drill': 'keep too' });
  store.reset(mem);
  assert.deepEqual([...mem._m], [['other', 'keep'], ['other-dopa-drill', 'keep too']]);
});

test('reset clears cached settings and progress as well as persisted data', () => {
  store.reset(null);
  const mem = memory();
  const cached = store.load(mem);
  cached.settings.count = 14;
  cached.history.push({ score: 100 });
  cached.progress = { placed: true };
  store.save(mem);
  store.reset(mem);
  assert.notEqual(store.load(mem), cached);
  assert.deepEqual(store.load(mem), store.defaultState());
  assert.equal(mem.length, 0);
});

test('reset never throws on storage errors and still clears the cache', () => {
  const blocked = () => { throw new Error('blocked'); };
  for (const storage of [null, { get length() { return blocked(); } }, { length: 1, key: blocked }, { length: 1, key: () => 'dopa-drill:v1', removeItem: blocked }]) {
    store.load(memory()).history.push({ score: 100 });
    assert.doesNotThrow(() => store.reset(storage));
    assert.deepEqual(store.load(memory()), store.defaultState());
  }
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: blocked });
    assert.doesNotThrow(() => store.reset());
    assert.deepEqual(store.load(), store.defaultState());
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
});

test('reset uses the browser storage by default and continues after a failed removal', () => {
  const mem = memory({ 'dopa-drill:v1': '{}', 'dopa-drill:blocked': '{}', unrelated: 'keep' });
  const remove = mem.removeItem;
  mem.removeItem = (key) => { if (key === 'dopa-drill:blocked') throw new Error('blocked'); remove(key); };
  globalThis.localStorage = mem;
  try {
    assert.doesNotThrow(() => store.reset());
    assert.equal(mem.getItem('dopa-drill:v1'), null);
    assert.equal(mem.getItem('unrelated'), 'keep');
  } finally { delete globalThis.localStorage; }
});

test('login bonus: once per day, 7-day card, restarts after a gap', () => {
  store.reset();
  const mem = memory();
  globalThis.localStorage = mem;
  store.load(mem);
  const d = (s) => new Date(`${s}T09:00:00`);
  const a = store.claimLogin(d('2026-09-01'));
  assert.deepEqual([a.run, a.slot, a.type], [1, 1, 'star']);
  assert.equal(store.claimLogin(d('2026-09-01')), null);
  let last;
  for (let i = 2; i <= 8; i++) last = store.claimLogin(d(`2026-09-${String(i).padStart(2, '0')}`));
  assert.equal(last.run, 8);
  assert.equal(last.slot, 1);
  assert.equal(store.stickerOn('2026-09-07'), 'crown');
  const gap = store.claimLogin(d('2026-09-12'));
  assert.equal(gap.run, 1);
  assert.equal(gap.total, 9);
  delete globalThis.localStorage;
});

test('best streak counts the longest run of played days', () => {
  store.reset();
  const mem = memory();
  globalThis.localStorage = mem;
  store.load(mem);
  const d = (s) => new Date(`${s}T10:00:00`);
  for (const day of ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-05', '2026-09-06']) store.addRecord({ mode: 'level', score: 100 }, d(day));
  assert.equal(store.bestStreak(), 3);
  delete globalThis.localStorage;
});

test('no-count hammer bridges missed days for streaks and the login card (id034)', () => {
  store.reset();
  const mem = memory();
  globalThis.localStorage = mem;
  store.load(mem);
  const d = (s) => new Date(`${s}T10:00:00`);
  for (const day of ['2026-09-01', '2026-09-02', '2026-09-03']) { store.claimLogin(d(day)); store.addRecord({ mode: 'level', score: 100 }, d(day)); }
  assert.equal(store.items().hammer, store.HAMMER.first); // one to start with
  // One missed day (9/4), one hammer: offered, keeps a 3-day streak.
  const offer = store.hammerOffer(d('2026-09-05'));
  assert.deepEqual(offer.days, ['2026-09-04']);
  assert.equal(offer.run, 3);
  assert.ok(store.useHammer(offer.days, d('2026-09-05')));
  assert.equal(store.items().hammer, 0);
  assert.equal(store.hammerOffer(d('2026-09-05')), null); // asked once a day
  assert.equal(store.streak(d('2026-09-05')), 3); // the no-count day is not counted
  store.addRecord({ mode: 'level', score: 100 }, d('2026-09-05'));
  assert.equal(store.streak(d('2026-09-05')), 4);
  assert.equal(store.bestStreak(), 4);
  assert.equal(store.claimLogin(d('2026-09-05')).run, 4); // the card continues too
  // Two missed days with a single hammer: not offered (it would not save the streak).
  assert.equal(store.addHammer(5), store.HAMMER.max); // capped
  store.items().hammer = 1;
  assert.equal(store.hammerOffer(d('2026-09-08')), null);
  store.items().hammer = 2;
  assert.deepEqual(store.hammerOffer(d('2026-09-08')).days, ['2026-09-06', '2026-09-07']);
  // Declining keeps the old behaviour: the streak breaks.
  store.declineHammer(d('2026-09-08'));
  assert.equal(store.hammerOffer(d('2026-09-08')), null);
  assert.equal(store.streak(d('2026-09-08')), 0);
  // Nothing beyond the reach (a week) and nothing for a 1-day streak.
  assert.equal(store.hammerOffer(d('2026-09-20')), null);
  store.addRecord({ mode: 'level', score: 100 }, d('2026-09-20'));
  assert.equal(store.hammerOffer(d('2026-09-22')), null);
  delete globalThis.localStorage;
});

test('guideSeen defaults to false for fresh, legacy, corrupt and invalid saves', () => {
  for (const raw of [null, '{broken', JSON.stringify({ version: 1 }), ...[false, 'true', 1, null].map((guideSeen) => JSON.stringify({ version: 1, guideSeen }))]) {
    store.reset(null);
    store.load(memory(raw ? { 'dopa-drill:v1': raw } : {}));
    assert.equal(store.hasSeenGuide(), false);
  }
});

test('markGuideSeen persists across reloads and unrelated settings updates', () => {
  const mem = memory();
  store.reset(null);
  globalThis.localStorage = mem;
  try {
    store.markGuideSeen();
    store.updateSettings({ volume: 0.25 });
    store.reset(null);
    assert.equal(store.hasSeenGuide(), true);
    assert.equal(store.settings().volume, 0.25);
    store.reset(mem);
    assert.equal(store.hasSeenGuide(), false);
  } finally { delete globalThis.localStorage; store.reset(null); }
});

test('guideSeen remains usable for this visit when storage cannot be written', () => {
  const mem = memory();
  mem.setItem = () => { throw new Error('blocked'); };
  store.reset(null);
  globalThis.localStorage = mem;
  try {
    assert.doesNotThrow(() => store.markGuideSeen());
    assert.equal(store.hasSeenGuide(), true);
    store.reset(null);
    assert.equal(store.hasSeenGuide(), false);
  } finally { delete globalThis.localStorage; store.reset(null); }
});

// ---------------------------------------------------------------- bad saves
// A save can be edited, half-written by an older build, or hold junk. Reading
// it must never throw on boot (monthSummary / statsFromHistory / the quest
// board all walk these fields) and must keep everything that is still valid.
test('a save with broken history, settings and progress is read defensively', () => {
  store.reset(null);
  const raw = JSON.stringify({
    version: 1,
    guideSeen: 'yes',
    settings: { count: 'abc', sound: 'yes', volume: 5, motion: 'x' },
    history: [
      null,
      'nope',
      [1, 2],
      { day: '2026-13-99', score: 10 },            // impossible date
      { score: 100 },                               // no day at all
      { day: '2026-09-01', score: 'abc', ok: 3 },   // broken numbers, valid day
      { day: '2026-09-02', score: 120, ok: 2, ng: 1, firstRate: 1, mode: 'level' },
    ],
    progress: 'nope',
    stats: { problems: 'many', plays: 3, modes: null, lastDay: 42 },
    quests: [],
    items: 'hammer',
    unknownField: { a: 1 },
  });
  const st = store.load(memory({ 'dopa-drill:v1': raw }));

  assert.deepEqual(st.settings, { count: 10, sound: true, volume: 0.8, motion: null });
  assert.equal(st.guideSeen, false, 'a non-boolean guideSeen is not "seen"');
  assert.equal(st.history.length, 2, 'only records with a real day survive');
  assert.equal(st.history[0].day, '2026-09-01');
  assert.equal('score' in st.history[0], false, 'a non-numeric score is dropped');
  assert.equal(st.history[0].ok, 3);
  assert.equal(st.history[1].score, 120);
  assert.equal('progress' in st, false, 'a non-object progress is discarded (main recreates it)');
  assert.equal('quests' in st, false);
  assert.equal('items' in st, false);
  assert.equal(st.stats.problems, 0);
  assert.equal(st.stats.plays, 3, 'valid statistics are kept');
  assert.equal(st.stats.lastDay, null);
  assert.deepEqual(st.stats.modes, {});
  assert.deepEqual(st.unknownField, { a: 1 }, 'unknown fields are preserved');

  // The things that used to throw on boot now work on the cleaned save.
  assert.doesNotThrow(() => store.monthSummary(2026, 8));
  assert.doesNotThrow(() => growth.statsFromHistory(st.history));
  assert.equal(store.monthSummary(2026, 8)['2026-09-02'].best, 120);
  assert.equal(store.playedDays().has('2026-09-01'), true);
  assert.doesNotThrow(() => store.streak(new Date('2026-09-03T10:00:00')));
});

test('a valid save keeps its history, progress and settings unchanged', () => {
  store.reset(null);
  const good = {
    version: 1,
    guideSeen: true,
    settings: { count: 14, sound: false, volume: 0.25, motion: 0.5 },
    history: [{ id: 'a', day: '2026-09-01', at: 1, mode: 'level', score: 100, ok: 10, ng: 0, firstRate: 1 }],
    progress: { placed: true, skills: { 'g1-add': { n: 3, hist: [], mastered: true, recent: [] } }, review: [] },
    stats: { problems: 10, cells: 20, plays: 1, modes: { level: 1 } },
    items: { hammer: 2, got: 2, used: 0, asked: null, log: [] },
  };
  const st = store.load(memory({ 'dopa-drill:v1': JSON.stringify(good) }));
  assert.deepEqual(st.settings, good.settings);
  assert.equal(st.history.length, 1);
  assert.equal(st.history[0].id, 'a');
  assert.equal(st.progress.placed, true);
  assert.equal(st.progress.skills['g1-add'].mastered, true);
  assert.equal(st.stats.cells, 20);
  assert.deepEqual(st.stats.modes, { level: 1 }, 'mode counters must survive normalization');
  assert.equal(st.items.hammer, 2);
  assert.equal(store.streak(new Date('2026-09-01T10:00:00')), 1);
});

test('a broken progress / review list is repaired in place instead of thrown away', () => {
  store.reset(null);
  const raw = JSON.stringify({
    version: 1,
    progress: { skills: null, review: [null, { sig: 'x' }, 'junk'], placed: 'yes' },
    stats: { problems: 5, grades: 'x', flags: null },
  });
  const st = store.load(memory({ 'dopa-drill:v1': raw }));
  assert.equal(st.progress.placed, false);
  assert.deepEqual(st.progress.skills, {});
  assert.deepEqual(st.progress.review, [{ sig: 'x' }]);
  assert.deepEqual(st.stats.grades, {});
  assert.deepEqual(st.stats.flags, {});
  assert.equal(st.stats.problems, 5);
});

// ---------------------------------------------------------------- future saves
test('a save from a newer version is left alone and never overwritten', () => {
  store.reset(null);
  const future = JSON.stringify({ version: 2, history: [{ day: '2026-09-01', score: 100 }], newThing: true });
  const mem = memory({ 'dopa-drill:v1': future });
  const st = store.load(mem);
  assert.deepEqual(st, store.defaultState(), 'a newer save is not read as if it were ours');
  assert.equal(store.save(mem), false, 'an older build must not clobber it');
  assert.equal(mem.getItem('dopa-drill:v1'), future);
  let reported = 0;
  store.setSaveErrorHandler(() => { reported += 1; });
  try {
    assert.equal(store.save(mem), false);
    assert.equal(store.save(mem), false);
    assert.equal(reported, 1, 'a refused future-version save is reported once');
  } finally { store.setSaveErrorHandler(null); }
  store.reset(null);
});

// ---------------------------------------------------------------- save failure
test('a failed save is reported once and never interrupts play', () => {
  store.reset(null);
  const mem = memory();
  globalThis.localStorage = mem;
  let reported = 0;
  store.setSaveErrorHandler(() => { reported += 1; });
  try {
    store.load(mem);
    mem.setItem = () => { throw new Error('quota'); };
    assert.equal(store.save(mem), false);
    assert.equal(store.save(mem), false);
    assert.equal(reported, 1, 'the UI is told once, not on every attempt');
    // A successful write re-arms the report.
    mem.setItem = (k, v) => mem._m.set(k, String(v));
    assert.equal(store.save(mem), true);
    mem.setItem = () => { throw new Error('quota'); };
    assert.equal(store.save(mem), false);
    assert.equal(reported, 2);
  } finally {
    store.setSaveErrorHandler(null);
    delete globalThis.localStorage;
    store.reset(null);
  }
});

// ---------------------------------------------------------------- reset keys
test('reset also clears the subject choice and the Chinese seen list', () => {
  const mem = memory({
    'dopa-drill:v1': '{}', 'dopa-drill:other': '{}', 'dopa-subject': 'chinese',
    'dopa-chinese-seen': '["g1|idiom|a|b"]', other: 'keep', 'other-dopa-subject': 'keep too',
  });
  store.reset(mem);
  assert.deepEqual([...mem._m], [['other', 'keep'], ['other-dopa-subject', 'keep too']]);
});
