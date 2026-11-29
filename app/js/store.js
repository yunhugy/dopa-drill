// Local-only persistence (localStorage). Nothing is sent to a server.
// Every read tolerates missing, blocked, or corrupted storage.

const KEY = 'dopa-drill:v1';
const VERSION = 1;

export function defaultState() {
  return {
    version: VERSION,
    guideSeen: false,
    settings: { count: 10, sound: true, volume: 0.8, motion: null },
    history: [],
  };
}

function backend() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

let cache = null;
// A save written by a newer build is read as "no data" and never overwritten:
// downgrading must not destroy progress this build cannot understand.
let foreign = false;

// ---------------------------------------------------------------- shape guards
// A save can be edited, half-written or produced by an older build. Every
// field the app reads is checked once here so a bad value can never reach
// monthSummary / statsFromHistory / the quest board and throw on boot.
// Nothing is written back: the raw string stays untouched, so a future
// migration can still read it.
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const COUNT_OK = [6, 10, 14];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
// Calendar keys must also be real dates: bestStreak turns them into Dates.
function isDayKey(v) {
  if (typeof v !== 'string' || !DAY_RE.test(v)) return false;
  const m = Number(v.slice(5, 7)); const d = Number(v.slice(8, 10));
  return m >= 1 && m <= 12 && d >= 1 && d <= 31;
}
// Fields other modules add up or compare numerically.
const HISTORY_NUMS = ['score', 'ok', 'ng', 'count', 'timeMs', 'dopaL', 'firstRate', 'extraOk', 'extraNg'];
const STATS_NUMS = ['problems', 'cells', 'firstTry', 'misses', 'plays', 'perfects', 'playMs', 'bestDopaL',
  'extras', 'extraSolved', 'extraBest', 'maxCombo', 'reviewSolved', 'days', 'polished', 'capsules', 'capsuleFaster', 'grew'];
// Saved sub-states that must be objects to be usable.
const OBJECT_KEYS = ['progress', 'stats', 'quests', 'items', 'bonus', 'nocount', 'equip', 'capsule'];

function normalizeSettings(raw, base) {
  const s = { ...base };
  if (!isObj(raw)) return s;
  s.count = COUNT_OK.includes(Number(raw.count)) ? Number(raw.count) : s.count;
  s.sound = typeof raw.sound === 'boolean' ? raw.sound : s.sound;
  s.volume = isNum(raw.volume) && raw.volume >= 0 && raw.volume <= 1 ? raw.volume : s.volume;
  // null means "follow the system setting"; anything else must be 0..1.
  s.motion = raw.motion == null ? s.motion : (isNum(raw.motion) && raw.motion >= 0 && raw.motion <= 1 ? raw.motion : s.motion);
  return s;
}

function normalizeHistory(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const h of raw) {
    if (!isObj(h)) continue; // null / strings / arrays in the list
    if (!isDayKey(h.day)) continue; // calendars, streaks and stats need a real day
    const rec = { ...h };
    for (const k of HISTORY_NUMS) if (k in rec && !isNum(rec[k])) delete rec[k];
    out.push(rec);
  }
  return out.slice(-MAX_HISTORY);
}

function normalizeProgress(p) {
  const out = { ...p, placed: p.placed === true };
  if (!isObj(out.skills)) out.skills = {};
  out.review = Array.isArray(out.review) ? out.review.filter(isObj) : [];
  return out;
}

function normalizeStats(s) {
  const out = { ...s };
  for (const k of STATS_NUMS) if (k in out && !isNum(out[k])) out[k] = 0;
  if (!isObj(out.modes)) out.modes = {};
  if (!isObj(out.grades)) out.grades = {};
  if (!isObj(out.flags)) out.flags = {};
  if (out.lastDay != null && typeof out.lastDay !== 'string') out.lastDay = null;
  return out;
}

function normalizeInto(base, data) {
  base.settings = normalizeSettings(data.settings, base.settings);
  base.history = normalizeHistory(data.history);
  base.guideSeen = data.guideSeen === true;
  // Unknown fields are kept as they are: a stable field of a newer build must
  // not disappear just because this build does not know it.
  for (const [k, v] of Object.entries(data)) if (!(k in base)) base[k] = v;
  for (const k of OBJECT_KEYS) if (k in base && !isObj(base[k])) delete base[k];
  if ('progress' in base) base.progress = normalizeProgress(base.progress);
  if ('stats' in base) base.stats = normalizeStats(base.stats);
}

export function load(storage = backend()) {
  if (cache) return cache;
  const base = defaultState();
  let raw = null;
  try { raw = storage ? storage.getItem(KEY) : null; } catch { raw = null; }
  if (raw) {
    try {
      const data = JSON.parse(raw);
      // Only the current version is read; a future version is left alone.
      if (isObj(data) && data.version === VERSION) normalizeInto(base, data);
      else if (isObj(data) && Number(data.version) > VERSION) foreign = true;
    } catch { /* corrupted: start fresh */ }
  }
  cache = base;
  return cache;
}

// A failed write is not fatal: play continues, and the UI is told once.
let onSaveError = null;
export function setSaveErrorHandler(fn) { onSaveError = typeof fn === 'function' ? fn : null; reported = false; }
let reported = false;

function reportSaveFailure() {
  if (reported) return;
  reported = true;
  try { if (onSaveError) onSaveError(); } catch { /* a broken handler must not break saving */ }
}

export function save(storage = backend()) {
  if (!cache || !storage) return false;
  if (foreign) { reportSaveFailure(); return false; }
  try { storage.setItem(KEY, JSON.stringify(cache)); reported = false; return true; } catch {
    reportSaveFailure();
    return false;
  }
}

export function settings() { return load().settings; }

export function hasSeenGuide() { return load().guideSeen === true; }
export function markGuideSeen() { load().guideSeen = true; save(); }

export function updateSettings(patch) {
  Object.assign(load().settings, patch);
  save();
}

// ---------------------------------------------------------------- history
const MAX_HISTORY = 3000;
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// rec: { mode, score, ok, ng, timeMs, dopaL, ... }; returns the stored entry.
export function addRecord(rec, at = new Date()) {
  const st = load();
  const entry = { id: `${at.getTime().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`, day: dayKey(at), at: at.getTime(), ...rec };
  st.history.push(entry);
  if (st.history.length > MAX_HISTORY) st.history.splice(0, st.history.length - MAX_HISTORY);
  save();
  return entry;
}

export function updateRecord(id, patch) {
  const e = load().history.find((h) => h.id === id);
  if (!e) return null;
  Object.assign(e, patch);
  save();
  return e;
}

// Map of day -> { best, plays, entries } for one month (month: 0-11).
export function monthSummary(year, month) {
  const prefix = `${year}-${String(month + 1).padStart(2, '0')}-`;
  const out = {};
  for (const h of load().history) {
    if (!h.day || !h.day.startsWith(prefix)) continue;
    const d = out[h.day] || (out[h.day] = { best: 0, plays: 0, entries: [] });
    d.best = Math.max(d.best, h.score || 0);
    d.plays += 1;
    d.entries.push(h);
  }
  return out;
}

export function playedDays() { return new Set(load().history.map((h) => h.day)); }
// Days made "no count" with the hammer (id034): they keep a streak going
// but are not counted as played.
export const nocountDays = () => load().nocount || {};
const dayBefore = (d, n = 1) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - n);

// Consecutive days played, counting back from today (or yesterday if today is empty).
export function streak(today = new Date()) {
  const days = playedDays();
  const nc = nocountDays();
  let d = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (!days.has(dayKey(d))) d = dayBefore(d);
  let n = 0;
  while (days.has(dayKey(d)) || nc[dayKey(d)]) { if (days.has(dayKey(d))) n += 1; d = dayBefore(d); }
  return n;
}

// Longest run of consecutive played days (no-count days bridge a run).
export function bestStreak() {
  const played = playedDays();
  const days = [...new Set([...played, ...Object.keys(nocountDays())])].sort();
  let best = 0; let run = 0; let prev = null;
  for (const d of days) {
    const t = new Date(`${d}T12:00:00`);
    if (!(prev && (t - prev) / 864e5 < 1.5)) run = 0;
    if (played.has(d)) run += 1;
    best = Math.max(best, run); prev = t;
  }
  return best;
}

// ---------------------------------------------------------------- items (id034)
// The first item: the "no count" hammer. One hammer turns one missed day into
// a no-count day. Provisional: at most 3 held, only for the last 7 days, one
// given at the start; more come from completing the daily quests (id035).
export const HAMMER = { max: 3, reach: 7, first: 1 };
export function items() {
  const st = load();
  if (!st.items) st.items = { hammer: HAMMER.first, got: HAMMER.first, used: 0, asked: null, log: [] };
  return st.items;
}
// Adds up to n hammers without passing the limit; returns how many were added.
export function addHammer(n = 1) {
  const it = items();
  const add = Math.max(0, Math.min(n, HAMMER.max - it.hammer));
  it.hammer += add; it.got += add;
  save();
  return add;
}
// Should the title offer the hammer today? Returns the missed days (oldest
// first) and the streak they would keep, or null. Only when the hammers held
// cover every missed day since the last played day (within the reach) and
// that streak is at least 2 days.
export function hammerOffer(today = new Date()) {
  const it = items();
  const key = dayKey(today);
  if (it.asked === key || !it.hammer) return null;
  const played = playedDays();
  const nc = nocountDays();
  const gap = [];
  let last = null;
  for (let i = 1; i <= HAMMER.reach; i++) {
    const d = dayBefore(today, i);
    if (played.has(dayKey(d))) { last = d; break; }
    if (!nc[dayKey(d)]) gap.push(dayKey(d));
  }
  if (!last || !gap.length || gap.length > it.hammer) return null;
  const run = streak(last);
  if (run < 2) return null;
  return { days: gap.reverse(), run, hammers: it.hammer };
}
export function declineHammer(today = new Date()) { items().asked = dayKey(today); save(); }
export function useHammer(days, today = new Date()) {
  const st = load();
  const it = items();
  if (!days.length || days.length > it.hammer) return false;
  const nc = st.nocount || (st.nocount = {});
  for (const d of days) nc[d] = true;
  it.hammer -= days.length; it.used += days.length;
  it.asked = dayKey(today);
  it.log.push({ at: today.getTime(), days: days.slice() });
  if (it.log.length > 50) it.log.splice(0, it.log.length - 50);
  save();
  return true;
}

// ---------------------------------------------------------------- login bonus
// A 7-day stamp card: the first visit of a day earns one sticker; day 7 is
// special. Missing a day restarts the card from day 1.
export const STICKERS = ['star', 'heart', 'flower', 'note', 'clover', 'hanamaru', 'crown'];

export function claimLogin(today = new Date()) {
  const st = load();
  const b = st.bonus || (st.bonus = { last: null, run: 0, stickers: {}, total: 0 });
  const key = dayKey(today);
  if (b.last === key) return null;
  // Continues after yesterday's visit, or across days made no-count (id034).
  const nc = nocountDays();
  let y = dayBefore(today);
  while (nc[dayKey(y)] && dayKey(y) !== b.last) y = dayBefore(y);
  b.run = b.last === dayKey(y) ? b.run + 1 : 1;
  const slot = ((b.run - 1) % 7) + 1;
  const type = STICKERS[slot - 1];
  b.stickers[key] = type;
  b.last = key;
  b.total = (b.total || 0) + 1;
  save();
  return { run: b.run, slot, type, total: b.total };
}

export const stickerOn = (key) => (load().bonus?.stickers || {})[key] || null;
export const bonusState = () => load().bonus || { last: null, run: 0, stickers: {}, total: 0 };

// Erase all versions of this app's data, including the in-memory copy.
// Explicit side keys (the subject choice and the Chinese "already seen" list)
// belong to this app too; nothing else in the origin is touched.
export const SIDE_KEYS = ['dopa-subject', 'dopa-chinese-seen'];
export function reset(storage = backend()) {
  cache = null;
  foreign = false;
  try {
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith('dopa-drill')) {
        try { storage.removeItem(key); } catch { /* Keep trying the remaining keys. */ }
      }
    }
  } catch { /* Storage may be unavailable or blocked. */ }
  for (const key of SIDE_KEYS) {
    try { if (storage && storage.getItem(key) != null) storage.removeItem(key); } catch { /* blocked */ }
  }
}
