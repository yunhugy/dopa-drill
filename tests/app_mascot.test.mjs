import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { G, INK, ART, PALETTES, COSTUMES, Dopakichi, dopakichiSVG, dopakichiSprite, startActors, artFile } from '../app/js/dopakichi.js';

// ---------------------------------------------------------------- DOM stub
function fakeDom() {
  const mk = (tag) => {
    const node = {
      tag, attrs: {}, children: [], _html: '', _hits: [], textContent: '', removed: false,
      style: { setProperty(k, v) { this[k] = v; }, display: '' },
      setAttribute(k, v) { node.attrs[k] = String(v); },
      getAttribute(k) { return node.attrs[k]; },
      appendChild(c) { node.children.push(c); return c; },
      remove() { node.removed = true; },
      querySelector(sel) {
        const cls = String(sel).replace(/^\./, '');
        if (!node._html.includes(cls)) return null;
        const hit = { cls, attrs: {}, setAttribute(k, v) { hit.attrs[k] = String(v); }, getAttribute(k) { return hit.attrs[k]; } };
        node._hits.push(hit);
        return hit;
      },
      ownerSVGElement: null,
    };
    Object.defineProperty(node, 'innerHTML', {
      get() { return node._html; },
      set(v) { node._html = String(v); node.children.length = 0; },
    });
    return node;
  };
  return { document: { createElementNS: (ns, name) => mk(name), getElementById: () => null }, mk };
}
function withDom(fn) {
  const dom = fakeDom();
  const saved = globalThis.document;
  globalThis.document = dom.document;
  try { return fn(dom); } finally { if (saved === undefined) delete globalThis.document; else globalThis.document = saved; }
}
const live = (opts = {}) => withDom(() => {
  const layer = { appendChild() {}, ownerSVGElement: null };
  return new Dopakichi(layer, { scale: 1, ...opts });
});

// ---------------------------------------------------------------- one-piece art
test('art: the character is one painted image, not assembled primitives', () => {
  assert.ok(ART.body.endsWith('.webp') && ART.plate.endsWith('.webp'));
  const svg = dopakichiSVG('apple');
  assert.equal((svg.match(/<image /g) || []).length, 1, 'exactly one painted body');
  assert.ok(svg.includes('href="img/pingping-plate-apple.webp"'));
  assert.ok(!/class="dk-l"[^>]*r=/.test(svg), 'no sticker hand circles drawn over the art');
  assert.ok(!svg.includes('<rect'), 'no boot or ankle rectangles');
  for (const file of [ART.body, ART.plate]) {
    const data = readFileSync(new URL('../app/' + file, import.meta.url));
    assert.ok(data.length > 8000, `${file} is a real painted asset`);
    assert.equal(data.slice(8, 12).toString(), 'WEBP');
  }
});

test('art: painted frame is placed on the same world coordinates as the rig', () => {
  const svg = dopakichiSVG('apple');
  const box = `x="${ART.box.x}" y="${ART.box.y}" width="${ART.box.w}" height="${ART.box.h}"`;
  assert.ok(svg.includes(box));
  // Feet sit on the rig's ground line; the leaf stays inside a sane height band.
  assert.ok(Math.abs(ART.box.y + ART.box.h) < 8, 'feet at y=0');
  assert.ok(ART.box.h > 140 && ART.box.h < 180);
});

test('face: eyes, mouth and blush sit between the measured painted anchors', () => {
  const { eye, cheek, mouthY } = G;
  assert.ok(eye.lx < eye.rx, 'left eye left of right eye');
  const gap = eye.rx - eye.lx;
  assert.ok(gap > 26 && gap < 44, `eye gap ${gap}`);
  assert.ok(eye.y < mouthY, 'eyes above mouth');
  assert.ok(mouthY < -40 && mouthY > -70);
  assert.ok(cheek.lx < eye.lx && cheek.rx > eye.rx, 'blush outside the eyes');
  assert.ok(Math.abs(cheek.y - eye.y) < 16, 'blush at eye height');
});

test('geometry export keeps every documented key', () => {
  for (const k of ['bodyFill', 'face', 'head', 'neckY', 'sproutY', 'eye', 'mouthY', 'cheek', 'shoulder', 'rest', 'arm', 'hand', 'footPivot']) {
    assert.ok(k in G, k);
  }
});

test('palettes: every unlock survives, default is still apple red', () => {
  assert.deepEqual(Object.keys(PALETTES), ['apple', 'pink', 'blue', 'yellow', 'mint', 'violet', 'gold', 'snow', 'rainbow']);
  for (const [k, p] of Object.entries(PALETTES)) {
    for (const f of ['body', 'inner', 'leg', 'cheek']) assert.ok(p[f], `${k}.${f}`);
    assert.ok(dopakichiSVG(k).includes('</svg>'), k);
  }
  assert.ok(PALETTES.apple.body.startsWith('#'));
  assert.equal(artFile(), ART.body);
  assert.equal(artFile('blue'), 'img/pingping-blue.webp');
  assert.equal(artFile('blue', true), 'img/pingping-plate-blue.webp');
  for (const k of Object.keys(PALETTES)) for (const plate of [false, true]) {
    assert.ok(readFileSync(new URL('../app/' + artFile(k, plate), import.meta.url)).length > 8000, artFile(k, plate));
  }
});

test('costumes: eight pieces, each seated with a numeric offset', () => {
  assert.deepEqual(Object.keys(COSTUMES), ['cap', 'hachimaki', 'cape', 'crown', 'glasses', 'ribbon', 'headphones', 'wizard']);
  for (const [k, c] of Object.entries(COSTUMES)) {
    assert.equal(typeof c.dy, 'number', k);
    assert.ok(c.head || c.face || c.back, k);
    assert.ok(dopakichiSVG('apple', k).includes(`translate(0 ${c.dy + 13})`), k);
  }
  // Glasses follow the measured eye anchors, not the old symmetric ones.
  assert.ok(COSTUMES.glasses.face.includes(`cx="${G.eye.lx}"`) && COSTUMES.glasses.face.includes(`cy="${G.eye.ly}"`));
});

test('static svg: live face is drawn over the plate, viewBox holds tall hats', () => {
  const svg = dopakichiSVG('apple');
  assert.ok(svg.includes('href="img/pingping-plate-apple.webp"'));
  assert.equal((svg.match(/class="dk-iris"/g) || []).length, 2, 'two eye glints');
  const vb = svg.match(/viewBox="(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+)"/).slice(1).map(Number);
  assert.ok(vb[0] <= ART.box.x && vb[0] + vb[2] >= ART.box.x + ART.box.w);
  assert.ok(vb[1] <= ART.box.y && vb[1] + vb[3] >= -6);
  for (const k of ['wizard', 'crown']) {
    const v = dopakichiSVG('apple', k).match(/viewBox="(-?[\d.]+) (-?[\d.]+)/);
    assert.ok(Number(v[2]) < -180, `${k} has headroom`);
  }
});

test('sprite: a real bitmap, not an SVG that cannot fetch the art', () => {
  const saved = globalThis.Image;
  globalThis.Image = class { set src(v) { this._src = v; } get src() { return this._src; } };
  try {
    const img = dopakichiSprite('apple', 96);
    assert.ok(img.src.endsWith('img/pingping-apple.webp'), img.src);
    assert.equal(img.width, 96); assert.equal(img.height, 96);
    for (const k of Object.keys(PALETTES)) assert.ok(dopakichiSprite(k).src.endsWith(artFile(k)), k);
    assert.ok(!dopakichiSprite('blue').src.startsWith('data:'), 'no data-URI wrapper');
  } finally {
    if (saved === undefined) delete globalThis.Image; else globalThis.Image = saved;
  }
});

test('live rig: painted plate plus tracking eyes, no visible sticker limbs', () => withDom((dom) => {
  const layer = { appendChild() {}, ownerSVGElement: null };
  const d = new Dopakichi(layer, { scale: 1 });
  assert.ok(d.bodyArt.innerHTML.includes('href="img/pingping-plate-apple.webp"'));
  d.setFace('open', 'smile', true);
  d.hands[0].carry = '7';
  d.update(0.016, 1000);
  const l = d.eyeGs[0].getAttribute('transform');
  const r = d.eyeGs[1].getAttribute('transform');
  assert.ok(l.includes(`translate(${G.eye.lx} ${G.eye.ly})`), l);
  assert.ok(r.includes(`translate(${G.eye.rx} ${G.eye.ry})`), r);
  assert.equal(d.irises.length, 2);
  assert.equal(d.feet[0].style.display, 'none');
  assert.equal(d.arms[0].out.style.display, 'none');
  assert.equal(d.arms[0].hand.style.display, 'none');
  assert.notEqual(d.arms[0].digit.style.display, 'none');
  assert.ok(d.headG.getAttribute('transform').startsWith('rotate'));
  void dom;
}));

test('live rig: all faces and costumes render; palette swap keeps the costume', () => withDom(() => {
  const layer = { appendChild() {}, ownerSVGElement: null };
  const d = new Dopakichi(layer, { scale: 1, palette: 'blue' });
  d.setCostume('wizard');
  for (const eye of ['open', 'wide', 'happy', 'closed', 'x', 'swirl', 'star', 'heart', 'tight', 'wink']) {
    for (const mouth of ['smile', 'cat', 'grin', 'o', 'big', 'wobble', 'flat', 'puff']) d.setFace(eye, mouth);
  }
  d.setPalette('apple');
  assert.equal(d.costume, 'wizard');
  assert.equal(d.paletteName, 'apple');
  assert.ok(d.bodyArt.innerHTML.includes('img/pingping-plate-apple.webp'));
}));

test('live rig: action anchors and public helpers survive', () => {
  const proto = Dopakichi.prototype;
  for (const m of ['hop', 'clap', 'celebrate', 'hurt', 'point', 'reachPose', 'leapTo', 'carry', 'swipe', 'begin', 'freeHand', 'setFace', 'resetFace', 'setPalette', 'setCostume', 'lookAt', 'toScreen', 'restHand', 'place', 'update', 'destroy', 'makeHand']) {
    assert.equal(typeof proto[m], 'function', m);
  }
  const desc = Object.getOwnPropertyDescriptor(proto, 'headCenter');
  assert.ok(desc && typeof desc.get === 'function');
  withDom(() => {
    const d = live();
    d.place(10, 20);
    assert.deepEqual(d.toScreen(0, 0), { x: 10, y: 20 });
  });
  assert.equal(typeof startActors, 'function');
  assert.ok(INK.startsWith('#'));
});
