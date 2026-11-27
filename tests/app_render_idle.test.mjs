import test from 'node:test';
import assert from 'node:assert/strict';
import { Backdrop } from '../app/js/bg.js';
import { FX } from '../app/js/fx.js';

function backdrop(webgl = true) {
  const calls = { draw: 0, clear: 0, resize: 0, opacity: 0 };
  const gl = webgl ? {
    COLOR_BUFFER_BIT: 0x4000, TRIANGLES: 4,
    clearColor() {}, clear() { calls.clear++; }, drawArrays() { calls.draw++; },
    viewport() {}, uniform2f() {}, uniform1f() {},
  } : null;
  const b = Object.create(Backdrop.prototype);
  const style = { filter: 'none', transform: '' };
  Object.defineProperty(style, 'opacity', { get() { return this._opacity; }, set(v) { this._opacity = v; calls.opacity++; } });
  Object.assign(b, { gl, state: { E: .04, reach: 0, flash: 0, kick: 0, hue: 0, cx: 0, cy: 0, theme: 0 }, canvas: { width: 390, height: 844 }, fallback: { style }, u: {}, resize() { this.dpr = 1; calls.resize++; } });
  return { b, calls };
}

test('transparent backdrop clears once then skips resize and draw', () => {
  const { b, calls } = backdrop();
  for (let n = 0; n < 120; n++) b.render(n * 16);
  assert.deepEqual(calls, { draw: 0, clear: 1, resize: 0, opacity: 0 });
  b.state.E = .100001;
  b.render(2000);
  assert.equal(calls.draw, 1, 'no arbitrary threshold hiding faint visible frames');
  b.state.E = .1;
  b.render(2016);
  b.render(2032);
  assert.equal(calls.clear, 2, 'last visible frame cleared exactly once');
});

test('reach and flash bypass the zero-energy render guard', () => {
  const { b, calls } = backdrop();
  b.state.flash = .01; b.render(0);
  b.state.flash = 0; b.state.reach = .01; b.render(16);
  assert.equal(calls.draw, 2);
  b.state.reach = 0; b.render(32);
  assert.equal(calls.clear, 1);
});

test('CSS fallback stops rewriting an invisible layer and resumes when needed', () => {
  const { b, calls } = backdrop(false);
  for (let n = 0; n < 60; n++) b.render(n * 16);
  assert.equal(calls.opacity, 1);
  assert.equal(b.fallback.style.opacity, '0');
  b.state.E = .2; b.render(1000);
  assert.ok(Number(b.fallback.style.opacity) > 0);
  b.state.E = .04; b.render(1016); b.render(1032);
  assert.equal(calls.opacity, 3);
  assert.equal(b.fallback.style.opacity, '0');
  b.state.reach = 1; b.render(1048);
  assert.equal(b.fallback.style.opacity, '0.8');
});

test('particle canvas sleeps while empty, draws on demand, clears final frame once', () => {
  const calls = { clear: 0, resize: 0, arc: 0 };
  const f = Object.create(FX.prototype);
  Object.assign(f, { parts: [], canvas: { width: 390, height: 844 }, resize() { this.dpr = 1; calls.resize++; }, ctx: {
    setTransform() {}, clearRect() { calls.clear++; }, beginPath() {}, arc() { calls.arc++; }, fill() {}, stroke() {},
  } });
  for (let n = 0; n < 60; n++) f.draw();
  assert.deepEqual(calls, { clear: 0, resize: 0, arc: 0 });
  f.parts.push({ kind: 'puff', x: 20, y: 20, age: 0, life: 1, size: 5 });
  f.draw();
  assert.deepEqual(calls, { clear: 1, resize: 1, arc: 1 });
  f.parts = [];
  for (let n = 0; n < 60; n++) f.draw();
  assert.deepEqual(calls, { clear: 2, resize: 1, arc: 1 }, 'last particle leaves no stale pixels');
  f.parts.push({ kind: 'puff', x: 20, y: 20, age: 0, life: 1, size: 5 });
  f.draw();
  assert.deepEqual(calls, { clear: 3, resize: 2, arc: 2 }, 'drawing resumes after an empty interval');
});
