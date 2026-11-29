import test from 'node:test';
import assert from 'node:assert/strict';
import { Backdrop, THEMES } from '../app/js/bg.js';

// ---------------------------------------------------------------- WebGL mock
// A canvas that records its listeners and can be "lost" and "restored" the way a
// real driver does (the browser fires the events; preventDefault asks for restore).
function mockGL() {
  const gl = {
    stats: { draws: 0, clears: 0, programs: 0 },
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, STATIC_DRAW: 6, FLOAT: 7, TRIANGLES: 8, COLOR_BUFFER_BIT: 9,
    createShader: () => ({}), shaderSource() {}, compileShader() {}, getShaderParameter: () => true, getShaderInfoLog: () => '',
    createProgram: () => { gl.stats.programs += 1; return {}; },
    attachShader() {}, linkProgram() {}, getProgramParameter: () => true, getProgramInfoLog: () => '', useProgram() {},
    createBuffer: () => ({}), bindBuffer() {}, bufferData() {}, getAttribLocation: () => 0, enableVertexAttribArray() {}, vertexAttribPointer() {},
    uniforms: {},
    getUniformLocation: (prog, name) => ({ name }),
    uniform1f(loc, v) { gl.uniforms[loc.name] = v; },
    uniform2f(loc, a, b) { gl.uniforms[loc.name] = [a, b]; },
    viewport() {},
    drawArrays() { gl.stats.draws += 1; },
    clearColor() {}, clear() { gl.stats.clears += 1; },
  };
  return gl;
}

function mockCanvas({ failContext = false, failAfter = Infinity } = {}) {
  let made = 0;
  const listeners = {};
  const canvas = {
    style: {},
    width: 0, height: 0,
    gl: null,
    listenerCount(type) { return (listeners[type] || []).length; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    dispatch(type, ev = {}) {
      const e = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; e.defaultPrevented = true; }, ...ev };
      for (const fn of listeners[type] || []) fn(e);
      return e;
    },
    getContext() {
      made += 1;
      if (failContext || made > failAfter) return null;
      if (!canvas.gl) canvas.gl = mockGL();
      return canvas.gl;
    },
  };
  return canvas;
}

function mockFallback() { return { style: { display: 'none', opacity: '0', background: '', transform: '', filter: '' } }; }

function env({ bodyReduced = false, matchReduce = false } = {}) {
  const saved = { iw: globalThis.innerWidth, ih: globalThis.innerHeight, dpr: globalThis.window, doc: globalThis.document, mm: globalThis.matchMedia };
  globalThis.innerWidth = 390; globalThis.innerHeight = 844;
  globalThis.window = { devicePixelRatio: 2 };
  const classes = new Set(bodyReduced ? ['reduced'] : []);
  globalThis.document = { body: { classList: { contains: (c) => classes.has(c) } } };
  globalThis.matchMedia = () => ({ matches: matchReduce });
  return {
    classes,
    restore() {
      globalThis.innerWidth = saved.iw; globalThis.innerHeight = saved.ih;
      if (saved.dpr === undefined) delete globalThis.window; else globalThis.window = saved.dpr;
      if (saved.doc === undefined) delete globalThis.document; else globalThis.document = saved.doc;
      if (saved.mm === undefined) delete globalThis.matchMedia; else globalThis.matchMedia = saved.mm;
    },
  };
}

// ---------------------------------------------------------------- context loss
test('context lost: asks for a restore, hides the canvas and shows the CSS fallback', () => {
  const e = env();
  try {
    const canvas = mockCanvas(); const fallback = mockFallback();
    const bg = new Backdrop(canvas, fallback);
    assert.ok(bg.gl, 'webgl starts');
    assert.equal(canvas.style.display, '', 'canvas visible');
    assert.equal(fallback.style.display, 'none', 'fallback hidden while gl works');

    const ev = canvas.dispatch('webglcontextlost');
    assert.equal(ev.defaultPrevented, true, 'preventDefault is what requests a restore');
    assert.equal(bg.gl, null);
    assert.equal(bg.lostCount, 1);
    assert.equal(canvas.style.display, 'none', 'lost canvas is hidden');
    assert.equal(fallback.style.display, 'block', 'CSS fallback takes over: never a blank page');
    // The fallback path still paints something.
    bg.state.E = 1;
    bg.render(1000);
    assert.notEqual(fallback.style.opacity, '0');
  } finally { e.restore(); }
});

test('context restored: the renderer is rebuilt and the canvas comes back', () => {
  const e = env();
  try {
    const canvas = mockCanvas(); const fallback = mockFallback();
    const bg = new Backdrop(canvas, fallback);
    canvas.dispatch('webglcontextlost');
    const ev = canvas.dispatch('webglcontextrestored');
    assert.equal(ev.defaultPrevented, false);
    assert.equal(bg.restoredCount, 1);
    assert.ok(bg.gl, 'gl is back after restore');
    assert.equal(canvas.style.display, '', 'canvas visible again');
    assert.equal(fallback.style.display, 'none', 'fallback hidden again');
    assert.ok(bg.u.uE && bg.u.uTime, 'uniform locations are re-fetched');
    bg.state.E = 0.8;
    bg.render(2000);
    assert.ok(canvas.gl.stats.draws > 0, 'the restored context actually draws');
  } finally { e.restore(); }
});

test('context restored: repeated loss/restore cycles never stack listeners', () => {
  const e = env();
  try {
    const canvas = mockCanvas(); const fallback = mockFallback();
    const bg = new Backdrop(canvas, fallback);
    assert.equal(canvas.listenerCount('webglcontextlost'), 1);
    assert.equal(canvas.listenerCount('webglcontextrestored'), 1);
    for (let i = 0; i < 4; i++) { canvas.dispatch('webglcontextlost'); canvas.dispatch('webglcontextrestored'); }
    assert.equal(canvas.listenerCount('webglcontextlost'), 1, 'still exactly one lost listener');
    assert.equal(canvas.listenerCount('webglcontextrestored'), 1, 'still exactly one restored listener');
    assert.equal(bg.lostCount, 4);
    assert.equal(bg.restoredCount, 4);
    assert.ok(bg.gl);
  } finally { e.restore(); }
});

test('context restored but unusable: the CSS fallback stays, no white screen', () => {
  const e = env();
  try {
    // First context works; after the loss, getContext returns null (driver gave up).
    const canvas = mockCanvas({ failAfter: 1 }); const fallback = mockFallback();
    const bg = new Backdrop(canvas, fallback);
    canvas.dispatch('webglcontextlost');
    canvas.dispatch('webglcontextrestored');
    assert.equal(bg.gl, null, 'no renderer');
    assert.equal(canvas.style.display, 'none');
    assert.equal(fallback.style.display, 'block', 'fallback still covers the screen');
    bg.state.E = 1;
    bg.render(3000);
    assert.notEqual(fallback.style.opacity, '0', 'the fallback is visible, not blank');
    // And a later restore attempt can still recover.
    canvas.gl = null;
    const bg2 = new Backdrop(canvas, fallback);
    void bg2;
  } finally { e.restore(); }
});

test('theme: the fallback colour follows setTheme before and after a restore', () => {
  const e = env();
  try {
    const canvas = mockCanvas(); const fallback = mockFallback();
    const bg = new Backdrop(canvas, fallback);
    bg.setTheme('night');
    assert.equal(bg.state.theme, THEMES.indexOf('night'));
    assert.ok(fallback.style.background.includes('repeating-conic-gradient'));
    canvas.dispatch('webglcontextlost');
    canvas.dispatch('webglcontextrestored');
    assert.equal(bg.state.theme, THEMES.indexOf('night'), 'theme survives the restore');
    bg.state.E = 1;
    bg.render(4000);
    assert.ok(canvas.gl.stats.draws > 0);
  } finally { e.restore(); }
});

// ---------------------------------------------------------------- reduced motion
test('reduced motion: the backdrop stops re-drawing every frame', () => {
  const e = env({ bodyReduced: true });
  try {
    const canvas = mockCanvas(); const fallback = mockFallback();
    const bg = new Backdrop(canvas, fallback);
    bg.state.E = 0.9;
    bg.render(1000);
    const first = canvas.gl.stats.draws;
    for (let t = 1016; t < 3000; t += 16) bg.render(t);
    assert.equal(canvas.gl.stats.draws, first, 'a frozen clock means no per-frame redraw');
    bg.state.E = 0.4;
    bg.render(3000);
    assert.equal(canvas.gl.stats.draws, first + 1, 'a real state change still repaints');
  } finally { e.restore(); }
});

test('reduced motion: the CSS fallback does not spin, and normal mode still does', () => {
  const e = env({ bodyReduced: true });
  try {
    const canvas = mockCanvas({ failContext: true }); const fallback = mockFallback();
    const bg = new Backdrop(canvas, fallback);
    bg.state.E = 1;
    bg.render(1000);
    assert.equal(fallback.style.transform, 'none', 'no rotation while reduced');
    assert.equal(fallback.style.filter, 'none', 'no hue cycling while reduced');
    e.classes.delete('reduced');
    bg.render(2000);
    assert.ok(fallback.style.transform.includes('rotate'), 'normal mode keeps its motion');
  } finally { e.restore(); }
});

test('reduced motion: explicit flag and OS preference both switch it off', () => {
  const e = env({ matchReduce: true });
  try {
    const canvas = mockCanvas(); const fallback = mockFallback();
    const bg = new Backdrop(canvas, fallback);
    assert.equal(bg.reducedNow(), true, 'OS prefers-reduced-motion is honoured');
    bg.setReduced(false);
    assert.equal(bg.reducedNow(), false, 'an explicit flag wins');
    bg.clearReducedOverride();
    assert.equal(bg.reducedNow(), true);
  } finally { e.restore(); }
});


// ---------------------------------------------------------------- reduced + a live feed
// main.js rewrites E, hue and the centre every frame. Under reduced motion none of
// that may cause a repaint or a hue drift; only a discrete change may.
function feed(bg, frames, { step = 0.0005, hue = 0.0005, cx = 0.05, cy = 0.05 } = {}) {
  for (let i = 0; i < frames; i++) {
    bg.state.E = Math.min(1, bg.state.E + step);
    bg.state.hue += hue;
    bg.state.cx += cx;
    bg.state.cy += cy;
    bg.render(1000 + i * 16);
  }
}

test('reduced: a continuous per-frame feed (E/hue/centre) never repaints', () => {
  const e = env({ bodyReduced: true });
  try {
    const canvas = mockCanvas(); const fallback = mockFallback();
    const bg = new Backdrop(canvas, fallback);
    bg.state.E = 0.35; bg.state.cx = 195; bg.state.cy = 400;
    bg.render(1000);
    const draws = canvas.gl.stats.draws;
    const hue = canvas.gl.uniforms.uHue;
    feed(bg, 90);
    assert.equal(canvas.gl.stats.draws, draws, 'no repaint from continuous drift');
    assert.equal(canvas.gl.uniforms.uHue, hue, 'uHue is frozen');
    assert.equal(canvas.gl.uniforms.uKick, 0, 'no beat pulses while reduced');
  } finally { e.restore(); }
});

test('reduced: only discrete changes repaint (E step, reach in/out, theme)', () => {
  const e = env({ bodyReduced: true });
  try {
    const canvas = mockCanvas(); const fallback = mockFallback();
    const bg = new Backdrop(canvas, fallback);
    bg.state.E = 0.35;
    bg.render(1000);
    const base = canvas.gl.stats.draws;

    bg.state.E = 0.4; bg.render(1100);            // same 0.2 bucket: no draw
    assert.equal(canvas.gl.stats.draws, base);
    bg.state.E = 0.62; bg.render(1200);           // new bucket: one draw
    assert.equal(canvas.gl.stats.draws, base + 1);

    bg.state.reach = 0.9; bg.render(1300);        // reach enters: one draw
    assert.equal(canvas.gl.stats.draws, base + 2);
    assert.equal(canvas.gl.uniforms.uReach, 1);
    bg.state.reach = 0.7; bg.render(1400);        // still "in": no draw
    assert.equal(canvas.gl.stats.draws, base + 2);
    bg.state.reach = 0.2; bg.render(1450);        // reach leaves: one draw
    assert.equal(canvas.gl.stats.draws, base + 3);
    assert.equal(canvas.gl.uniforms.uReach, 0);

    bg.setTheme('sea'); bg.render(1500);          // theme change: one draw
    assert.equal(canvas.gl.stats.draws, base + 4);

    // A real jump of the burst centre (the actor moved screens) is a discrete change.
    bg.state.cx += 40; bg.render(1600);
    assert.equal(canvas.gl.stats.draws, base + 5);
  } finally { e.restore(); }
});

test('reduced: the centre is rounded, not pinned (no first-frame jump)', () => {
  const e = env({ bodyReduced: true });
  try {
    const canvas = mockCanvas(); const fallback = mockFallback();
    const bg = new Backdrop(canvas, fallback);
    bg.state.E = 0.8; bg.state.cx = 197; bg.state.cy = 405;
    bg.render(1000);
    const [cx, cy] = canvas.gl.uniforms.uCenter;
    const dpr = Math.min(1.25, 2);
    assert.ok(Math.abs(cx - 197 * dpr) <= 16 * dpr, `centre stays where the actor is (${cx})`);
    assert.ok(Math.abs(cy - 405 * dpr) <= 16 * dpr, `centre stays where the actor is (${cy})`);
  } finally { e.restore(); }
});

test('normal motion: the same feed keeps animating (guard against over-freezing)', () => {
  const e = env();
  try {
    const canvas = mockCanvas(); const fallback = mockFallback();
    const bg = new Backdrop(canvas, fallback);
    bg.state.E = 0.6;
    bg.render(1000);
    const first = canvas.gl.uniforms.uHue;
    feed(bg, 30);
    assert.ok(canvas.gl.stats.draws > 25, `draws every frame (${canvas.gl.stats.draws})`);
    assert.notEqual(canvas.gl.uniforms.uHue, first, 'hue still moves in normal mode');
  } finally { e.restore(); }
});

test('reduced survives a context loss/restore and stays frozen', () => {
  const e = env({ bodyReduced: true });
  try {
    const canvas = mockCanvas(); const fallback = mockFallback();
    const bg = new Backdrop(canvas, fallback);
    bg.state.E = 0.8; bg.state.reach = 1;
    bg.render(1000);
    canvas.dispatch('webglcontextlost');
    bg.state.E = 0.9;
    bg.render(1100);                              // fallback path, static
    assert.equal(fallback.style.transform, 'none');
    assert.equal(fallback.style.filter, 'none');
    canvas.dispatch('webglcontextrestored');
    assert.equal(bg.reducedNow(), true, 'reduced state is not lost with the context');
    bg.render(1200);
    const draws = canvas.gl.stats.draws;
    const hue = canvas.gl.uniforms.uHue;
    feed(bg, 30);
    assert.equal(canvas.gl.stats.draws, draws, 'still no per-frame repaint after restore');
    assert.equal(canvas.gl.uniforms.uHue, hue);
  } finally { e.restore(); }
});
