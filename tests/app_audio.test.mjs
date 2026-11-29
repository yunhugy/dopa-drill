import test from 'node:test';
import assert from 'node:assert/strict';
import { AudioEngine, makeGraph, SYNTH } from '../app/js/audio.js';

// ---------------------------------------------------------------- Web Audio mock
// Only the surface the engine touches. Every node factory counts itself so a test
// can prove "muted does not build throw-away nodes" instead of trusting a log.
function mockCtx({ state = 'suspended', failResume = false, failGain = false } = {}) {
  const stats = { nodes: 0, resume: 0, closed: 0, automation: 0 };
  const param = () => ({
    value: 0,
    setValueAtTime() { stats.automation += 1; },
    linearRampToValueAtTime() { stats.automation += 1; },
    exponentialRampToValueAtTime() { stats.automation += 1; },
    setTargetAtTime() { stats.automation += 1; },
    cancelScheduledValues() { stats.automation += 1; },
  });
  const node = (extra = {}) => { stats.nodes += 1; return { connect() {}, disconnect() {}, ...extra }; };
  const ctx = {
    sampleRate: 48000,
    currentTime: 0,
    state,
    destination: { connect() {} },
    stats,
    createGain() { if (failGain) throw new Error('no gains'); return node({ gain: param() }); },
    createDynamicsCompressor: () => node({ threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
    createBiquadFilter: () => node({ type: '', frequency: param(), Q: param() }),
    createDelay: () => node({ delayTime: param() }),
    createConvolver: () => node({ buffer: null }),
    createStereoPanner: () => node({ pan: param() }),
    createBuffer: (ch, len, sr) => ({ numberOfChannels: ch, length: len, sampleRate: sr, getChannelData: () => new Float32Array(len) }),
    createBufferSource: () => node({ buffer: null, loop: false, start() {}, stop() {} }),
    createOscillator: () => node({ type: '', frequency: param(), detune: param(), start() {}, stop() {} }),
    resume() { stats.resume += 1; return failResume ? Promise.reject(new Error('blocked by the OS')) : Promise.resolve(); },
    close() { stats.closed += 1; return Promise.resolve(); },
  };
  return ctx;
}

function withWindow(AC, fn) {
  const saved = globalThis.window;
  globalThis.window = { AudioContext: AC };
  try { return fn(); } finally { if (saved === undefined) delete globalThis.window; else globalThis.window = saved; }
}

// One engine on a working mock context.
function liveEngine(opts = {}) {
  const ctx = mockCtx(opts);
  const e = withWindow(function FakeAC() { return ctx; }, () => {
    const eng = new AudioEngine();
    eng.unlock();
    return eng;
  });
  e.ctx.currentTime = 0;
  return { e, ctx };
}

// Advance the sequencer for `seconds` of audio time the way main.js does (rAF).
function run(e, seconds, stepMs = 16) {
  const start = e.now();
  for (let t = 0; t < seconds * 1000; t += stepMs) {
    e.ctx.currentTime = start + t / 1000;
    e.update();
  }
  e.ctx.currentTime = start + seconds;
}

// ---------------------------------------------------------------- startup safety
test('unlock: a throwing AudioContext cannot stop the game and can be retried', () => {
  const e = new AudioEngine();
  const first = withWindow(function Boom() { throw new Error('AudioContext blocked'); }, () => e.unlock());
  assert.equal(first, false, 'unlock reports the degraded state instead of throwing');
  assert.equal(e.ctx, null);
  assert.equal(e.g, null);
  assert.equal(e.failures, 1);
  assert.ok(e.lastError instanceof Error);

  // The very next user gesture gets a working context.
  const { ctx } = liveEngine();
  const retried = withWindow(function FakeAC() { return ctx; }, () => e.unlock());
  assert.equal(retried, true);
  assert.ok(e.ctx && e.g, 'a later attempt still builds a real engine');
  assert.equal(e.failures, 1);
});

test('unlock: a half-built graph is never published (ctx and graph are atomic)', () => {
  const bad = mockCtx({ failGain: true });
  const e = new AudioEngine();
  const ok = withWindow(function FakeAC() { return bad; }, () => e.unlock());
  assert.equal(ok, false);
  assert.equal(e.ctx, null, 'the broken context is not kept');
  assert.equal(e.g, null);
  assert.equal(bad.stats.closed, 1, 'the broken context is closed');
  assert.equal(e.failures, 1);

  const good = mockCtx();
  assert.equal(withWindow(function FakeAC() { return good; }, () => e.unlock()), true);
  assert.ok(e.ctx && e.g);
  assert.equal(e.failures, 1, 'failures stay as diagnostics');
});

test('unlock: a rejected resume() is handled, not an unhandled rejection', async () => {
  const ctx = mockCtx({ failResume: true });
  const e = new AudioEngine();
  assert.equal(withWindow(function FakeAC() { return ctx; }, () => e.unlock()), true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ctx.stats.resume, 1);
  assert.equal(e.failures, 1);
  assert.ok(e.lastError);
  // A second attempt retries resume; still no throw.
  assert.equal(withWindow(function FakeAC() { return ctx; }, () => e.unlock()), true);
  assert.equal(ctx.stats.resume, 2);
});

test('unlock: no Web Audio at all degrades cleanly and stays retryable', () => {
  const e = withWindow(undefined, () => new AudioEngine());
  assert.equal(e.unlock(), false);
  assert.equal(e.unavailable, true);
  e.play('kick', 0, { v: 1 });
  e.setMuted(true);
  e.setReach(true);
  e.startMusic();
  e.update();
  assert.doesNotThrow(() => e.stopMusic());
});

test('startMusic before unlock: the score keeps ticking and plays on the audio clock', () => {
  const e = withWindow(undefined, () => new AudioEngine());
  e.startMusic();
  assert.equal(e.playing, true, 'music state is not blocked by a missing context');
  e.update();
  const wall = e.nextTime;
  assert.ok(wall > 0, 'the sequencer advanced on the wall clock');

  const ctx = mockCtx();
  withWindow(function FakeAC() { return ctx; }, () => e.unlock());
  assert.equal(e.nextTime <= 0.2, true, 'rebased onto the audio clock (ctx.currentTime starts near 0)');
  const before = ctx.stats.nodes;
  run(e, 0.5);
  assert.ok(ctx.stats.nodes > before, 'the music actually starts after the unlock');
});

// ---------------------------------------------------------------- muted behaviour
test('muted: no per-step synthesis, but the kick/beat ledger still feeds the visuals', () => {
  const { e, ctx } = liveEngine();
  e.setLevel(8, 120);
  e.startMusic();
  run(e, 1);
  const unmuted = ctx.stats.nodes;
  assert.ok(unmuted > 100, `unmuted builds real nodes (${unmuted})`);

  e.setMuted(true);
  const mutedStart = ctx.stats.nodes;
  run(e, 6);
  const muted = ctx.stats.nodes - mutedStart;
  assert.ok(muted < 5, `muted builds no throw-away nodes (${muted})`);
  assert.ok(e.beats.length > 0, 'beats are still recorded while muted');
  assert.ok(e.kicks.length > 0, 'kicks are still recorded while muted');
  const p = e.pulse();
  assert.ok(p.kick > 0 || p.phase > 0, 'pulse() still drives the beat visuals while muted');
});

test('muted: capture logging is unchanged by the mute switch', () => {
  const cap = new AudioEngine({ capture: true });
  cap.setMuted(true);
  cap.play('kick', 0, { v: 1 });
  cap.play('bell', 1, { m: 80 });
  assert.equal(cap.log.length, 2, 'a capture run is never gated by mute');
  assert.deepEqual(cap.log[0], ['kick', 0, { v: 1 }]);
});

test('unmute: the sequencer keeps its position instead of restarting', () => {
  const { e } = liveEngine();
  e.setLevel(6, 120);
  e.startMusic();
  run(e, 1);
  e.setMuted(true);
  const stepAtMute = e.step;
  run(e, 2);
  assert.ok(e.step > stepAtMute, 'steps advance while muted');
  e.setMuted(false);
  const stepAtUnmute = e.step;
  run(e, 0.3);
  assert.ok(e.step > stepAtUnmute, 'and continue from there after unmuting');
  assert.ok(e.step > stepAtMute, 'no restart to step 0');
});

test('muted: routing automation still applies so unmuting is not left stale', () => {
  const { e, ctx } = liveEngine();
  e.setMuted(true);
  const before = ctx.stats.automation;
  e.setReach(true);
  e.setLevel(9, 126);
  assert.ok(ctx.stats.automation > before, 'filter/delay automation runs while muted');
  assert.equal(e.muted, true);
  const beforeUnmute = ctx.stats.automation;
  e.setMuted(false);
  e.setVolume(0.5);
  assert.ok(ctx.stats.automation > beforeUnmute, 'unmuting ramps the master gain back up');
  assert.equal(e.muted, false);
  assert.equal(e.volume, 0.5);
});

test('muted: mute state chosen before unlock is applied to the new graph', () => {
  const ctx = mockCtx();
  const e = withWindow(undefined, () => new AudioEngine());
  e.setMuted(true);
  withWindow(function FakeAC() { return ctx; }, () => e.unlock());
  assert.equal(e.g.master.gain.value, 0, 'a muted start stays silent after the context appears');
});

// ---------------------------------------------------------------- diagnostics
test('play: an unknown instrument is reported, never thrown into game code', () => {
  const { e } = liveEngine();
  assert.doesNotThrow(() => e.play('not-a-synth', 0, {}));
  assert.ok(e.lastError instanceof Error, 'the failure is kept for diagnostics');
  assert.equal(typeof SYNTH.kick, 'function');
});

test('makeGraph: builds the full routing used by the engine', () => {
  const ctx = mockCtx();
  const g = makeGraph(ctx);
  for (const k of ['master', 'drums', 'duck', 'music', 'sfx', 'rev', 'dly', 'delay', 'noise', 'musicFilter']) assert.ok(g[k], k);
  assert.ok(ctx.stats.nodes > 5);
});
