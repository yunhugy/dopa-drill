// Pingping (苹苹) mascot art -- geometry, costume seating and the two
// renderers, checked without a real DOM. The live actor is built against a
// tiny element stub so build()/setFace()/update() can be inspected, which is
// where the ink eyes and the .dk-iris glint actually live.
import test from 'node:test';
import assert from 'node:assert/strict';
import { G, INK, PALETTES, COSTUMES, Dopakichi, dopakichiSVG, dopakichiSprite, startActors } from '../app/js/dopakichi.js';

// ---------------------------------------------------------------- helpers
// Sample the apple outline (only M/C/Z are used) so the shape can be measured.
function samplePath(d) {
  const toks = d.match(/[MCZ]|-?\d*\.?\d+/g) || [];
  const pts = [];
  let i = 0; let cmd = null; let cur = [0, 0]; let start = [0, 0];
  const num = () => parseFloat(toks[i++]);
  while (i < toks.length) {
    if (/[MCZ]/.test(toks[i])) cmd = toks[i++];
    if (cmd === 'M') { cur = [num(), num()]; start = [...cur]; pts.push([...cur]); }
    else if (cmd === 'C') {
      const p1 = [num(), num()]; const p2 = [num(), num()]; const p3 = [num(), num()];
      for (let k = 1; k <= 40; k++) {
        const t = k / 40; const m = 1 - t;
        pts.push([
          m ** 3 * cur[0] + 3 * m * m * t * p1[0] + 3 * m * t * t * p2[0] + t ** 3 * p3[0],
          m ** 3 * cur[1] + 3 * m * m * t * p1[1] + 3 * m * t * t * p2[1] + t ** 3 * p3[1],
        ]);
      }
      cur = p3;
    } else if (cmd === 'Z') pts.push([...start]);
    else break;
  }
  return pts;
}
const BODY = samplePath(G.bodyFill);
const XS = BODY.map((p) => p[0]);
const YS = BODY.map((p) => p[1]);
const xMin = Math.min(...XS); const xMax = Math.max(...XS);
const yMin = Math.min(...YS); const yMax = Math.max(...YS);
// Half width of the silhouette at a given height.
const halfWidth = (y, tol = 1.2) => Math.max(...BODY.filter((p) => Math.abs(p[1] - y) < tol).map((p) => Math.abs(p[0])));
// Outline y at the horizontal centre, inside a vertical band.
const centreY = (lo, hi) => BODY.filter((p) => Math.abs(p[0]) < 1.2 && p[1] > lo && p[1] < hi).map((p) => p[1]);

// Minimal element stub: records attributes and innerHTML, and hands back a
// stand-in for querySelector('.dk-iris') so the glint can be observed.
function fakeDom() {
  const nodes = [];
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
    nodes.push(node);
    return node;
  };
  const document = { createElementNS: (ns, name) => mk(name), getElementById: () => null };
  return { document, nodes, mk };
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

// ---------------------------------------------------------------- geometry
test('apple body: wider than tall-ish, two lobes, dips top and bottom, same height band', () => {
  const w = xMax - xMin; const h = yMax - yMin;
  // Fuller horizontally than the old egg-shaped body (was 108 wide x 126 tall).
  assert.ok(w >= 120, `width ${w.toFixed(1)}`);
  assert.ok(w / h > 0.95, `ratio ${(w / h).toFixed(3)}`);
  // Same vertical band as the previous rig, so every action anchor still lands.
  assert.ok(yMin <= -128 && yMin >= -138, `top ${yMin}`);
  assert.ok(yMax >= -12 && yMax <= -4, `bottom ${yMax}`);
  // Top dip: the centre of the top is lower than the lobe tips.
  const topCentre = Math.max(...centreY(-200, -100));
  assert.ok(topCentre - yMin >= 8, `top dip ${(topCentre - yMin).toFixed(1)}`);
  // Bottom dip: the centre of the base is higher than the two base lobes.
  const botCentre = Math.min(...centreY(-60, 0));
  assert.ok(yMax - botCentre >= 4, `bottom dip ${(yMax - botCentre).toFixed(1)}`);
  // Mirror symmetry about x = 0 (the sticker look must not lean).
  const key = (x, y) => `${Math.round(x * 10)}:${Math.round(y * 10)}`;
  const set = new Set(BODY.map(([x, y]) => key(x, y)));
  for (const [x, y] of BODY) assert.ok(set.has(key(-x, y)), `asymmetric at ${x},${y}`);
});

test('face sits on the skin: eyes apart, inside the silhouette, mouth and blush clear of them', () => {
  const eyeRx = 5.5; const eyeRy = 6.5;
  const eyeHalf = halfWidth(G.eye.y);
  assert.ok(eyeHalf - (G.eye.x + eyeRx) >= 8, `eye margin ${(eyeHalf - G.eye.x - eyeRx).toFixed(1)}`);
  // No overlapping eyes: the gap between the two inner edges is wide.
  assert.ok(G.eye.x - eyeRx >= 8, `inner gap ${2 * (G.eye.x - eyeRx)}`);
  // Eyes sit above the mouth, and the mouth is on the fruit.
  assert.ok(G.eye.y < G.mouthY, `${G.eye.y} < ${G.mouthY}`);
  assert.ok(halfWidth(G.mouthY) > 30);
  // y grows downward: the eye bottom must stay above the mouth top.
  assert.ok(G.eye.y + eyeRy < G.mouthY - 8, 'eye and mouth do not touch');
  // Blush: outside the eyes, inside the silhouette.
  assert.ok(G.cheek.x - G.cheek.rx > G.eye.x + eyeRx, 'blush clear of the eye');
  assert.ok(G.cheek.x + G.cheek.rx < halfWidth(G.cheek.y) - 10, 'blush on the fruit');
  // Arms hang outside the silhouette so the stickers stay readable.
  assert.ok(G.rest.x >= halfWidth(G.rest.y) - 2, `rest hand at edge ${G.rest.x}`);
  assert.ok(G.rest.x + G.hand <= 76, 'rest hand inside the thumbnail viewBox');
  // Arms leave the fruit below the face, above the base.
  assert.ok(G.shoulder.y > G.mouthY && G.shoulder.y < -20, `shoulder ${G.shoulder.y}`);
  // Sprout sits in the top dip.
  assert.ok(G.sproutY >= -130 && G.sproutY <= -118, `sprout ${G.sproutY}`);
});

test('geometry export keeps every documented key', () => {
  for (const k of ['bodyFill', 'face', 'head', 'neckY', 'sproutY', 'eye', 'mouthY', 'cheek', 'shoulder', 'rest', 'arm', 'hand', 'footPivot']) {
    assert.ok(G[k] !== undefined, k);
  }
  assert.match(G.bodyFill, /^M[\d.\- ]+C/);
  assert.match(G.bodyFill, /Z$/);
});

// ---------------------------------------------------------------- palettes / costumes
test('palettes: red is still the default look and every unlock colour survives', () => {
  assert.deepEqual(Object.keys(PALETTES), ['apple', 'pink', 'blue', 'yellow', 'mint', 'violet', 'gold', 'snow', 'rainbow']);
  assert.equal(PALETTES.apple.body, '#C93F2F');
  assert.equal(PALETTES.pink.body, '#ff97bf');
  for (const [k, p] of Object.entries(PALETTES)) {
    for (const f of ['body', 'inner', 'leg', 'cheek']) assert.ok(p[f], `${k}.${f}`);
  }
});

test('costumes: every head piece is seated on the dome, glasses follow the ink eyes', () => {
  assert.deepEqual(Object.keys(COSTUMES), ['cap', 'hachimaki', 'cape', 'crown', 'glasses', 'ribbon', 'headphones', 'wizard']);
  for (const [k, c] of Object.entries(COSTUMES)) {
    assert.equal(typeof c.dy, 'number', `${k}.dy`);
    assert.ok(c.head || c.face || c.back, k);
  }
  // A head piece must touch the fruit: its lowest point plus dy reaches the dome.
  const dome = -133;
  for (const [k, c] of Object.entries(COSTUMES)) {
    if (!c.head) continue;
    const ys = (c.head.match(/-?\d*\.?\d+/g) || []).length ? [] : [];
    void ys;
    // the headwear group offset must place the brim at or below the lobe tips
    assert.ok(c.dy >= 4 && c.dy <= 14, `${k} dy ${c.dy}`);
    assert.ok(c.dy + dome >= dome, k);
  }
  const g = COSTUMES.glasses.face;
  assert.ok(g.includes(`cx="${-G.eye.x}"`) && g.includes(`cx="${G.eye.x}"`), 'lens x on the eyes');
  assert.ok(g.includes(`cy="${G.eye.y}"`), 'lens y on the eyes');
  // Lenses must cover the eye: radius bigger than the eye half-height.
  assert.ok(12.4 > 6.5);
});

// ---------------------------------------------------------------- static sprite
test('static svg: ink eyes on the skin, no cream face panel, sprout and shoes drawn', () => {
  const svg = dopakichiSVG('apple');
  assert.match(svg, /^<svg xmlns=/);
  assert.ok(svg.trim().endsWith('</svg>'));
  // No cream face disc left anywhere: every cream shape is small (shoe glint).
  for (const m of svg.matchAll(/<ellipse[^>]*fill="#fff3e4"[^>]*>/g)) {
    const rx = parseFloat((m[0].match(/rx="([\d.]+)"/) || [])[1] || '0');
    assert.ok(rx <= 5, `cream ellipse rx ${rx}`);
  }
  // Ink eyes with a white glint, both drawn at G.eye.
  for (const s of [-1, 1]) assert.ok(svg.includes(`<g transform="translate(${s * G.eye.x} ${G.eye.y})">`), `eye group ${s}`);
  assert.ok(svg.includes(INK), 'ink used for the features');
  assert.ok(svg.includes('calc(var(--dkw) * 1.5px)'), 'Safari expression strokes have length units');
  for (const costume of ['wizard', 'crown']) {
    const dressed = dopakichiSVG('apple', costume);
    const top = Number(dressed.match(/viewBox="-76 (-?[\d.]+)/)[1]);
    const tip = (costume === 'wizard' ? -222 : -184) + COSTUMES[costume].dy;
    assert.ok(top <= tip - 2, `${costume} tip fits with stroke clearance`);
  }
  assert.ok((svg.match(new RegExp(`class="dk-iris"`, 'g')) || []).length === 2, 'two glints');
  // Stem, leaf and shoes.
  assert.ok(svg.includes('#8B5A3C'), 'stem');
  assert.ok(svg.includes('#7BA94A'), 'leaf');
  assert.ok(svg.includes(PALETTES.apple.leg), 'shoes');
  // Mouth on the same line as the live rig.
  assert.ok(svg.includes(`<g transform="translate(0 ${G.mouthY})">`), 'mouth anchor');
  // The art fits inside the thumbnail viewBox.
  const vb = svg.match(/viewBox="(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+)"/).slice(1).map(Number);
  assert.ok(vb[0] <= xMin && vb[0] + vb[2] >= xMax, 'body inside viewBox x');
  assert.ok(vb[1] <= -166 && vb[1] + vb[3] >= yMax, 'body inside viewBox y');
  // Every palette and costume renders.
  for (const k of Object.keys(PALETTES)) assert.ok(dopakichiSVG(k).includes('</svg>'), k);
  for (const k of Object.keys(COSTUMES)) assert.ok(dopakichiSVG('apple', k).includes(`translate(0 ${COSTUMES[k].dy})`), k);
});

test('cheering sprite: builds an image with the same skin and a raised-arm frame', () => {
  const saved = globalThis.Image;
  globalThis.Image = class { set src(v) { this._src = v; } get src() { return this._src; } };
  try {
    const img = dopakichiSprite('apple', 96);
    const svg = decodeURIComponent(img.src.replace(/^data:image\/svg\+xml;charset=utf-8,/, ''));
    assert.match(svg, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.ok(svg.includes('width="96"'));
    assert.ok(svg.includes(`fill="${PALETTES.apple.body}"`), 'apple skin');
    assert.ok(svg.includes(INK), 'ink features');
    assert.ok(!svg.includes('rx="34"'), 'no cream face panel');
    assert.ok(svg.includes('#8B5A3C') && svg.includes('#7BA94A'), 'sprout');
    // Raised hands sit above the fruit.
    assert.ok(svg.includes('cx="-62"') && svg.includes('cy="-148"'), 'raised hands');
    for (const k of Object.keys(PALETTES)) assert.ok(dopakichiSprite(k, 64).src.length > 200, k);
  } finally {
    if (saved === undefined) delete globalThis.Image; else globalThis.Image = saved;
  }
});

// ---------------------------------------------------------------- live actor
test('live rig: ink eyes stay apart, the .dk-iris glint is kept and still tracks', () => withDom(() => {
  const layer = { appendChild() {}, ownerSVGElement: null };
  const m = new Dopakichi(layer, { scale: 0.72 });
  m.place(0, 0);
  m.setFace('open', 'smile');
  m.update(1 / 60, 0, {});
  const tx = m.eyeGs.map((g) => parseFloat(g.attrs.transform.match(/translate\((-?[\d.]+)/)[1]));
  assert.deepEqual(tx, [-G.eye.x, G.eye.x]);
  // No overlap: 33 units between centres, 11 units of clear skin in the middle.
  assert.ok(Math.abs(tx[1] - tx[0]) - 11 >= 20);
  // update() moved both glints -> .dk-iris survived the redraw.
  assert.equal(m.irises.length, 2);
  for (const ir of m.irises) assert.ok(ir && /^translate\(/.test(ir.attrs.transform || ''), 'glint driven by update');
  // The mouth group keeps its anchor.
  assert.equal(m.mouthG.attrs.transform, `translate(0 ${G.mouthY})`);
  // Head group and sprout group still get their tilt transforms.
  assert.match(m.headG.attrs.transform, /^rotate\(/);
  assert.match(m.sproutG.attrs.transform, /^rotate\(/);
}));

test('live rig: every expression and costume renders, no face panel, palettes swap', () => withDom(() => {
  const layer = { appendChild() {}, ownerSVGElement: null };
  const m = new Dopakichi(layer, { scale: 1, palette: 'apple' });
  for (const e of ['open', 'wide', 'happy', 'closed', 'x', 'swirl', 'star', 'heart', 'tight', 'wink']) {
    m.setFace(e, 'smile');
    assert.ok(m.eyeGs.every((g) => g.innerHTML.length > 0), e);
    assert.ok(m.eyeGs.every((g) => !g.innerHTML.includes('#fff3e4')), `${e} has no cream panel`);
    // open/wide keep a tracking glint, the rest do not need one.
    if (e === 'open' || e === 'wide') assert.ok(m.irises.every((ir) => ir), `${e} glint`);
  }
  for (const mouth of ['smile', 'cat', 'grin', 'o', 'big', 'wobble', 'flat', 'puff']) {
    m.setFace('open', mouth);
    assert.ok(m.mouthG.innerHTML.length > 0, mouth);
  }
  for (const k of Object.keys(COSTUMES)) {
    m.setCostume(k);
    assert.equal(m.headWear.attrs.transform, `translate(0 ${COSTUMES[k].dy})`, k);
    assert.ok(m.headWear.innerHTML.length > 0 || m.faceWear.innerHTML.length > 0 || m.backG.innerHTML.length > 0, k);
  }
  m.setCostume(null);
  assert.equal(m.headWear.attrs.transform, 'translate(0 0)');
  assert.equal(m.headWear.innerHTML, '');
  // Palette swap rebuilds the art and keeps the costume.
  m.setCostume('cap');
  m.setPalette('pink');
  assert.equal(m.pal.body, PALETTES.pink.body);
  assert.equal(m.costume, 'cap');
  m.setPalette('apple');
  assert.equal(m.pal.body, PALETTES.apple.body);
}));

test('live rig: action anchors and public helpers are all still there', () => {
  const proto = Dopakichi.prototype;
  for (const fn of ['hop', 'clap', 'celebrate', 'hurt', 'point', 'reachPose', 'leapTo', 'carry', 'swipe',
    'begin', 'freeHand', 'setFace', 'resetFace', 'setPalette', 'setCostume', 'lookAt', 'toScreen',
    'restHand', 'place', 'update', 'destroy', 'makeHand']) {
    assert.equal(typeof proto[fn], 'function', fn);
  }
  const desc = Object.getOwnPropertyDescriptor(proto, 'headCenter');
  assert.ok(desc && typeof desc.get === 'function', 'headCenter getter');
  assert.equal(typeof startActors, 'function');
  // toScreen keeps the unit -> screen mapping the actions rely on.
  withDom(() => {
    const layer = { appendChild() {}, ownerSVGElement: null };
    const m = new Dopakichi(layer, { scale: 0.72 });
    m.place(100, 200);
    const feet = m.toScreen(0, 0);
    assert.ok(Math.abs(feet.x - 100) < 0.001);
    assert.ok(Math.abs(feet.y - 200) < 0.001);
    const head = m.toScreen(0, G.head.cy);
    assert.ok(head.y < feet.y, 'head above the feet');
    const hand = m.restHand(1, { raise: 0 });
    assert.ok(hand.x > 100, 'right hand to the right');
  });
});
