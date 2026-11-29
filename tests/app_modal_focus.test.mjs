import test from 'node:test';
import assert from 'node:assert/strict';
import { createModalFocus } from '../app/js/modal-focus.js';

// ---------------------------------------------------------------- DOM shim
// Small, honest stand-in for the parts the controller touches: attribute-backed
// `hidden`, an inert property that blurs and refuses focus, focus tracking,
// capture keydown listeners and an async MutationObserver queue.
function matchesCompound(el, sel) {
  const re = /([a-zA-Z][\w-]*)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]|:not\(([^)]*)\)/g;
  let m;
  while ((m = re.exec(sel))) {
    if (m[1]) { if (el.tag !== m[1].toLowerCase()) return false; }
    else if (m[2]) { if (!el.classList.contains(m[2])) return false; }
    else if (m[3]) {
      const v = el.attrs[m[3]];
      if (m[4] === undefined) { if (v === undefined) return false; }
      else if (v !== m[4]) return false;
    } else if (m[5] !== undefined) { if (matchesCompound(el, m[5])) return false; }
  }
  return true;
}
const matches = (el, sel) => sel.split(',').some((part) => matchesCompound(el, part.trim()));

let observers = [];
function flush() {
  const queue = observers.slice();
  for (const o of queue) { const q = o.queue; o.queue = []; if (q.length) o.cb(q); }
}
class FakeMutationObserver {
  constructor(cb) { this.cb = cb; this.queue = []; this.targets = []; observers.push(this); }
  observe(el) { this.targets.push(el); el._observers.push(this); }
  disconnect() { observers = observers.filter((o) => o !== this); for (const t of this.targets) t._observers = t._observers.filter((o) => o !== this); }
}

function makeDom() {
  const doc = { activeElement: null, listeners: [] };
  function el(tag, attrs = {}, children = []) {
    const node = {
      tag, attrs: { ...attrs }, children: [], parent: null, _observers: [], _inert: false,
      style: {}, classList: { _s: new Set((attrs.class || '').split(' ').filter(Boolean)), contains(c) { return this._s.has(c); } },
      get hidden() { return 'hidden' in node.attrs; },
      set hidden(v) { if (v) node.setAttribute('hidden', ''); else node.removeAttribute('hidden'); },
      get inert() { return node._inert; },
      set inert(v) {
        node._inert = !!v;
        if (v && doc.activeElement && node.contains(doc.activeElement)) doc.activeElement = doc.body;
      },
      get isConnected() { let n = node; while (n.parent) n = n.parent; return n === doc.body || n === doc; },
      setAttribute(k, v) {
        node.attrs[k] = String(v);
        for (const o of node._observers) o.queue.push({ target: node, attributeName: k });
      },
      getAttribute(k) { return node.attrs[k] === undefined ? null : node.attrs[k]; },
      removeAttribute(k) {
        delete node.attrs[k];
        for (const o of node._observers) o.queue.push({ target: node, attributeName: k });
      },
      append(...cs) { for (const c of cs) { c.parent = node; node.children.push(c); } return node; },
      contains(n) { if (!n) return false; if (n === node) return true; return node.children.some((c) => c.contains(n)); },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => { for (const c of n.children) { if (matches(c, sel)) out.push(c); walk(c); } };
        walk(node);
        return out;
      },
      focus() {
        let n = node.parent; let blocked = false;
        while (n) { if (n.inert) blocked = true; n = n.parent; }
        if (blocked) return false;
        doc.activeElement = node;
        return true;
      },
    };
    node.append(...children);
    return node;
  }
  doc.createElement = (tag) => el(tag);
  doc.body = el('body');
  doc.activeElement = doc.body;
  doc.getElementById = (id) => (doc.body.querySelectorAll(`[id="${id}"]`)[0] || null);
  doc.querySelectorAll = (sel) => doc.body.querySelectorAll(sel);
  doc.addEventListener = (type, fn, capture) => { doc.listeners.push({ type, fn, capture }); };
  doc.removeEventListener = (type, fn) => { doc.listeners = doc.listeners.filter((l) => !(l.type === type && l.fn === fn)); };
  doc.dispatch = (type, ev) => {
    const e = { type, defaultPrevented: false, key: '', shiftKey: false, preventDefault() { e.defaultPrevented = true; }, ...ev };
    for (const l of doc.listeners.filter((x) => x.type === type)) l.fn(e);
    return e;
  };
  doc.el = el;
  return doc;
}

// The real page: #app with the play screen buttons, then the dialogs as siblings.
function page() {
  const doc = makeDom();
  const app = doc.el('main', { id: 'app' });
  const startBtn = doc.el('button', { id: 'start' });
  const padBtn = doc.el('button', { id: 'pad-7' });
  app.append(startBtn, padBtn);
  const mkModal = (id, role = 'dialog', kids = 3) => {
    const m = doc.el('div', { id, class: 'modal', role, hidden: '' });
    for (let i = 0; i < kids; i++) m.append(doc.el('button', { id: `${id}-b${i}` }));
    return m;
  };
  const settings = mkModal('settings');
  const confirm = mkModal('confirm', 'alertdialog', 2);
  const dayLog = mkModal('day-log');
  doc.body.append(app, settings, confirm, dayLog);
  return { doc, app, startBtn, padBtn, settings, confirm, dayLog };
}

function open(doc, modal) { modal.hidden = false; flush(); return doc; }
function close(doc, modal) { modal.hidden = true; flush(); return doc; }

const origMO = globalThis.MutationObserver;
function withDom(fn) {
  globalThis.MutationObserver = FakeMutationObserver;
  observers = [];
  try { return fn(); } finally {
    if (origMO === undefined) delete globalThis.MutationObserver; else globalThis.MutationObserver = origMO;
    observers = [];
  }
}

// ---------------------------------------------------------------- tests
test('opening a dialog makes the background inert and focuses the dialog', () => withDom(() => {
  const { doc, app, startBtn, settings } = page();
  const focus = createModalFocus({ doc, app });
  focus.start();

  startBtn.focus();
  assert.equal(doc.activeElement, startBtn);
  open(doc, settings);

  assert.equal(app.inert, true, 'app shell is inert while a dialog is open');
  assert.equal(doc.activeElement, settings.children[0], 'focus moved into the dialog');
  assert.equal(startBtn.focus(), false, 'a background button refuses focus');
  assert.equal(doc.activeElement, settings.children[0], 'and focus did not move');
  assert.equal(focus.depth, 1);
}));

test('Tab and Shift+Tab cycle inside the dialog and never reach the page behind it', () => withDom(() => {
  const { doc, app, settings, startBtn } = page();
  const focus = createModalFocus({ doc, app });
  focus.start();
  startBtn.focus();
  open(doc, settings);
  const [b0, b1, b2] = settings.children;

  assert.equal(doc.activeElement, b0);
  b2.focus();
  let e = doc.dispatch('keydown', { key: 'Tab' });
  assert.equal(e.defaultPrevented, true);
  assert.equal(doc.activeElement, b0, 'Tab on the last control wraps to the first');

  e = doc.dispatch('keydown', { key: 'Tab', shiftKey: true });
  assert.equal(doc.activeElement, b2, 'Shift+Tab on the first control wraps to the last');

  b1.focus();
  e = doc.dispatch('keydown', { key: 'Tab' });
  assert.equal(e.defaultPrevented, false, 'a normal step is left to the browser');
  assert.equal(doc.activeElement, b1);

  // Focus escaped (e.g. a programmatic focus call): Tab pulls it back in.
  doc.activeElement = doc.body;
  doc.dispatch('keydown', { key: 'Tab' });
  assert.equal(doc.activeElement, b0);
}));

test('closing restores the inert state and the focus that opened the dialog', () => withDom(() => {
  const { doc, app, startBtn, settings } = page();
  const focus = createModalFocus({ doc, app });
  focus.start();
  startBtn.focus();
  open(doc, settings);
  close(doc, settings);

  assert.equal(app.inert, false, 'background is usable again');
  assert.equal(doc.activeElement, startBtn, 'focus returned to the trigger');
  assert.equal(focus.depth, 0);
  assert.equal(doc.listeners.filter((l) => l.type === 'keydown').length, 0, 'the Tab trap is detached');
}));

test('nested dialog: the confirm keeps the trap, then hands focus back down', () => withDom(() => {
  const { doc, app, startBtn, settings, confirm } = page();
  const focus = createModalFocus({ doc, app });
  focus.start();
  startBtn.focus();
  open(doc, settings);
  const insideSettings = settings.children[1];
  insideSettings.focus();
  open(doc, confirm);

  assert.equal(focus.depth, 2);
  assert.equal(doc.activeElement, confirm.children[0], 'the confirm takes focus');
  assert.equal(focus.active, confirm, 'the confirm is on top of the stack');
  // Tab stays inside the confirm, not in the settings below.
  confirm.children[confirm.children.length - 1].focus();
  doc.dispatch('keydown', { key: 'Tab' });
  assert.equal(doc.activeElement, confirm.children[0]);

  close(doc, confirm);
  assert.equal(focus.depth, 1);
  assert.equal(app.inert, true, 'the settings below still own the background');
  assert.equal(doc.activeElement, insideSettings, 'focus returns to the control that opened the confirm');
  assert.equal(focus.active, settings);

  close(doc, settings);
  assert.equal(app.inert, false);
  assert.equal(doc.activeElement, startBtn);
}));

test('a dialog opened while the first-run guide owns the app leaves it inert', () => withDom(() => {
  const { doc, app, settings, dayLog } = page();
  const focus = createModalFocus({ doc, app });
  focus.start();
  app.inert = true; // the guide sets this itself
  open(doc, settings);
  close(doc, settings);
  assert.equal(app.inert, true, 'the guide still owns the app after the dialog closes');

  // Opening a second dialog while inert works and restores the found state again.
  open(doc, dayLog);
  assert.equal(doc.activeElement, dayLog.children[0]);
  close(doc, dayLog);
  assert.equal(app.inert, true);
  app.inert = false;
}));

test('Escape is left to the existing app handlers', () => withDom(() => {
  const { doc, app, settings } = page();
  const focus = createModalFocus({ doc, app });
  focus.start();
  open(doc, settings);
  const e = doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(e.defaultPrevented, false, 'the controller never swallows Escape');
  assert.equal(focus.depth, 1, 'and does not close anything itself');
}));

test('repeated open/close never stacks keydown listeners', () => withDom(() => {
  const { doc, app, settings } = page();
  const focus = createModalFocus({ doc, app });
  focus.start();
  for (let i = 0; i < 5; i++) {
    open(doc, settings);
    assert.equal(doc.listeners.filter((l) => l.type === 'keydown').length, 1, 'one trap at a time');
    close(doc, settings);
  }
  assert.equal(doc.listeners.filter((l) => l.type === 'keydown').length, 0);
}));

test('a dialog with no focusable control still traps Tab on itself', () => withDom(() => {
  const doc = makeDom();
  const app = doc.el('main', { id: 'app' });
  const btn = doc.el('button', { id: 'start' });
  app.append(btn);
  const empty = doc.el('div', { id: 'skill-info', class: 'modal', role: 'dialog', hidden: '' });
  doc.body.append(app, empty);
  const focus = createModalFocus({ doc, app });
  focus.start();
  btn.focus();
  open(doc, empty);
  const e = doc.dispatch('keydown', { key: 'Tab' });
  assert.equal(e.defaultPrevented, true);
  assert.equal(focus.depth, 1);
  assert.equal(app.inert, true);
}));

test('stop() closes every dialog it opened and releases the app', () => withDom(() => {
  const { doc, app, startBtn, settings } = page();
  const focus = createModalFocus({ doc, app });
  focus.start();
  startBtn.focus();
  open(doc, settings);
  focus.stop();
  assert.equal(app.inert, false);
  assert.equal(doc.activeElement, startBtn);
  assert.equal(focus.depth, 0);
}));
