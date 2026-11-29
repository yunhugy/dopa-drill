import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Contract test for wiring the modal focus controller into the app shell.
// main.js is a browser module (it touches the DOM at import time), so this test
// checks the wiring itself rather than running the module: the import exists,
// the controller is started once, it is created after the guide, and nothing
// drives it by hand on top of its observer.

const main = readFileSync(new URL('../app/js/main.js', import.meta.url), 'utf8');
const controller = readFileSync(new URL('../app/js/modal-focus.js', import.meta.url), 'utf8');

const lines = main.split('\n');
const lineOf = (needle) => lines.findIndex((l) => l.includes(needle));

test('main imports the modal focus controller', () => {
  assert.match(main, /import \{ createModalFocus \} from '\.\/modal-focus\.js';/);
});

test('the controller is created once with the app shell and started', () => {
  const created = main.match(/createModalFocus\(/g) || [];
  assert.equal(created.length, 1, 'exactly one controller instance');
  assert.match(main, /createModalFocus\(\{ app: \$\('#app'\) \}\)\.start\(\);/);
  assert.equal((main.match(/\.start\(\)/g) || []).length, 1, 'started exactly once');
});

test('the controller is created after the guide so guide keys stay first', () => {
  const guide = lineOf('const guide = createGuide(');
  const focus = lineOf('createModalFocus({ app:');
  assert.ok(guide > 0, 'guide is created in main');
  assert.ok(focus > guide, 'modal focus is wired after the guide');
});

test('the app does not drive the controller by hand on top of its observer', () => {
  // The controller's own observer watches `hidden`; calling open()/close() as
  // well would double-push the stack, so main must never hold the instance.
  assert.doesNotMatch(main, /modalFocus\.(open|close|sync|stop)\(/);
  assert.doesNotMatch(main, /createModalFocus\([^)]*\)\s*\.(open|close)\(/);
});

test('the controller still watches the hidden attribute it is driven by', () => {
  assert.match(controller, /new MutationObserver\(/);
  assert.match(controller, /attributeFilter: \['hidden', 'aria-hidden'\]/);
});

test('Escape is left to the app keydown chain', () => {
  // Only Tab is intercepted, and no Escape key name is even compared against.
  assert.match(controller, /if \(e\.key !== 'Tab'\) return;/);
  assert.doesNotMatch(controller, /'Escape'|"Escape"/);
});

test('every dialog main shows by flipping hidden is a dialog the controller can see', () => {
  // Modal roots in index.html carry role=dialog|alertdialog; the controller's
  // selector only matches those, so a new plain `.modal` would go untrapped.
  const html = readFileSync(new URL('../app/index.html', import.meta.url), 'utf8');
  const roots = [...html.matchAll(/<div class="modal" id="([^"]+)"([^>]*)>/g)];
  assert.ok(roots.length >= 7, `found ${roots.length} modal roots`);
  for (const [, id, rest] of roots) {
    assert.match(rest, /role="(dialog|alertdialog)"/, `#${id} needs a dialog role`);
    assert.match(rest, /aria-modal="true"/, `#${id} needs aria-modal`);
  }
});
