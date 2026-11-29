// Generic modal focus management for the `aria-modal` dialogs in index.html.
//
// The dialogs (settings, confirm, skill info, trophy, bonus, hammer, day log) are
// plain <div class="modal" hidden> blocks that main.js shows by flipping `hidden`.
// Nothing made the background unfocusable and nothing kept Tab inside the dialog,
// so a keyboard/VoiceOver user could tab into the 15 buttons of the play screen
// behind an open settings sheet.
//
// This controller does not rewrite any open/close flow: it watches the `hidden`
// attribute of each dialog and, while at least one is visible,
//   * marks the app shell inert (background not focusable, not clickable),
//   * keeps Tab / Shift+Tab cycling inside the top-most dialog,
//   * moves focus into the dialog on open,
//   * restores focus to whatever opened it on close,
// and it leaves Escape alone, because main.js already has one Escape chain.
//
// Nesting rules: the stack is ordered like the DOM (later dialog = on top, which
// matches their z-order), a nested dialog opening does not steal the trap from
// the dialog below, and closing the nested one returns focus inside the lower
// dialog. The inert state that was found on open is restored on the last close,
// so a running first-run guide (which sets app.inert itself) is never re-enabled
// behind its back.

const FOCUSABLE = [
  'a[href]', 'area[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])', 'textarea:not([disabled])', 'iframe', 'object', 'embed',
  '[tabindex]:not([tabindex="-1"])', '[contenteditable="true"]',
].join(',');

export function createModalFocus({ doc = document, app = null, modals = null, inertTargets = null, observe = true } = {}) {
  const d = doc;
  const appEl = app || (d.getElementById ? d.getElementById('app') : null);
  const stack = [];           // [{ el, restoreTo }] in opening order
  let savedInert = new Map(); // inert value found when the first dialog opened
  let savedFocus = null;
  let listening = false;
  let observer = null;

  const list = () => (modals ? [...modals] : [...d.querySelectorAll('.modal[role="dialog"], .modal[role="alertdialog"]')]);
  const targets = () => {
    const out = inertTargets ? [...inertTargets] : [];
    if (appEl) out.push(appEl);
    return out.filter(Boolean);
  };
  const isVisible = (m) => !m.hidden && m.getAttribute('aria-hidden') !== 'true';
  const inStack = (m) => stack.some((s) => s.el === m);
  const top = () => stack[stack.length - 1] || null;

  function focusables(el) {
    return [...el.querySelectorAll(FOCUSABLE)].filter((n) => {
      if (n.disabled || n.hidden) return false;
      if (n.getAttribute('aria-hidden') === 'true') return false;
      const style = n.style || {};
      return style.display !== 'none' && style.visibility !== 'hidden';
    });
  }

  function activate(m) {
    stack.push({ el: m, restoreTo: (d.activeElement && d.activeElement !== d.body) ? d.activeElement : null });
    if (stack.length === 1) {
      savedInert = new Map(targets().map((t) => [t, !!t.inert]));
      savedFocus = d.activeElement || null;
      // Must happen after savedFocus is captured: inert blurs its own descendants.
      for (const t of targets()) if (!t.contains(m)) t.inert = true;
      d.addEventListener('keydown', onKeydown, true);
      listening = true;
    }
    const first = focusables(m)[0] || m;
    if (first.focus) first.focus({ preventScroll: true });
  }

  function deactivate(m) {
    const i = stack.findIndex((s) => s.el === m);
    if (i < 0) return;
    const [entry] = stack.splice(i, 1);
    if (stack.length) {
      // A nested dialog closed: the lower one keeps the trap and gets focus back.
      const below = top().el;
      const back = entry.restoreTo;
      const next = (back && below.contains(back)) ? back : (focusables(below)[0] || below);
      if (next.focus) next.focus({ preventScroll: true });
      return;
    }
    for (const [t, v] of savedInert) t.inert = v;
    savedInert = new Map();
    if (listening) { d.removeEventListener('keydown', onKeydown, true); listening = false; }
    const back = savedFocus;
    savedFocus = null;
    if (back && back.focus && back.isConnected !== false) back.focus({ preventScroll: true });
  }

  function onKeydown(e) {
    if (e.key !== 'Tab') return; // Escape stays with the existing app handlers.
    const entry = top();
    if (!entry) return;
    const m = entry.el;
    const items = focusables(m);
    if (!items.length) { e.preventDefault(); if (m.focus) m.focus({ preventScroll: true }); return; }
    const first = items[0]; const last = items[items.length - 1];
    const active = d.activeElement;
    if (!m.contains(active)) { e.preventDefault(); (e.shiftKey ? last : first).focus({ preventScroll: true }); return; }
    if (e.shiftKey && active === first) { e.preventDefault(); last.focus({ preventScroll: true }); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus({ preventScroll: true }); }
  }

  // Reconcile the stack with what is actually on screen. Called by the observer,
  // and usable directly when the caller prefers to push changes itself.
  function sync() {
    for (const m of list()) {
      const visible = isVisible(m);
      if (visible && !inStack(m)) activate(m);
      else if (!visible && inStack(m)) deactivate(m);
    }
    return stack.map((s) => s.el);
  }

  function start() {
    if (!observer && observe && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => sync());
      for (const m of list()) observer.observe(m, { attributes: true, attributeFilter: ['hidden', 'aria-hidden'] });
    }
    return sync();
  }

  function stop() {
    if (observer) { observer.disconnect(); observer = null; }
    for (const { el } of [...stack].reverse()) deactivate(el);
  }

  return {
    start,
    stop,
    sync,
    open: (el) => { if (el && !inStack(el)) activate(el); return stack.length; },
    close: (el) => { deactivate(el); return stack.length; },
    get active() { return top() ? top().el : null; },
    get depth() { return stack.length; },
    get listening() { return listening; },
    focusables,
  };
}
