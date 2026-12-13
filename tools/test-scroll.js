/* test-scroll.js — the header collapses on scroll without a feedback loop.
 *
 * Reported (5.1.0, תוספות tab): scrolling to the end made the screen jump and
 * flicker. Collapsing the header gives the reader more height, which moves
 * scrollTop by itself (a clamp at the bottom, or a short text that then fits);
 * the old handler read that move as "scrolling up" and expanded again, forever.
 * jsdom has no layout, so the reader's geometry is simulated here: collapsing
 * grows clientHeight by exactly the header's height, and the browser's clamp
 * fires a scroll event.
 *
 * Run: node tools/test-scroll.js
 */
'use strict';
const path = require('path');
const fs = require('fs');
const ROOT = path.resolve(__dirname, '..');
const { JSDOM } = require(path.join(ROOT, 'references/hebcal-build/node_modules/jsdom'));

const dom = new JSDOM(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'),
  { runScripts: 'dangerously', url: 'file://' + ROOT + '/index.html' });
const win = dom.window, doc = win.document;
const errors = [];
win.addEventListener('error', e => errors.push(e.error && e.error.stack || e.message));
for (const f of ['vendor/hebcal.js', 'data/siddur-data.js', 'data/extras-data.js', 'data/locations.js', 'js/calendar.js', 'js/assembler.js', 'js/render.js', 'js/extras.js', 'js/app.js']) {
  const s = doc.createElement('script'); s.textContent = fs.readFileSync(path.join(ROOT, f), 'utf8');
  doc.body.appendChild(s);
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) pass++; else fail++;
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (!cond && extra ? '  → ' + extra : ''));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Simulated geometry. Badges 30px + tabs 54px, each with 16px of margins → the
// header gives back 116px when it collapses.
const BADGES = 30, TABS = 54, GAIN = BADGES + 16 + TABS + 16, BASE = 400;
let scrollHeight = 3000, top = 0;
const sc = doc.getElementById('reader-scroll');
const collapsed = () => doc.body.classList.contains('scrolled');
const clientHeight = () => BASE + (collapsed() ? GAIN : 0);
Object.defineProperty(doc.getElementById('hdr-badges'), 'offsetHeight', { get: () => BADGES });
Object.defineProperty(doc.getElementById('tabs'), 'offsetHeight', { get: () => TABS });
Object.defineProperty(sc, 'clientHeight', { get: clientHeight, configurable: true });
Object.defineProperty(sc, 'scrollHeight', { get: () => scrollHeight, configurable: true });
Object.defineProperty(sc, 'scrollTop', { get: () => top, set: v => { top = v; }, configurable: true });

let toggles = 0;
new win.MutationObserver(() => { toggles++; }).observe(doc.body, { attributes: true, attributeFilter: ['class'] });

// The reader scrolls to `to`; then, like a browser, clamp scrollTop to the new
// maximum if the layout change shrank it, firing another scroll event.
async function scrollTo(to) {
  top = to;
  sc.dispatchEvent(new win.Event('scroll'));
  await sleep(0);                       // let the MutationObserver run
  const max = Math.max(0, scrollHeight - clientHeight());
  if (top > max) { top = max; sc.dispatchEvent(new win.Event('scroll')); await sleep(0); }
}

setTimeout(async function () {
  console.log('load errors:', errors.length); errors.forEach(e => console.log('   ', e));

  console.log('\n── long text ──');
  await scrollTo(0);
  await scrollTo(200);
  check('scrolling down collapses the header', collapsed());
  await sleep(300);
  await scrollTo(150);
  check('scrolling up expands it again', !collapsed());
  await sleep(300);

  // Expanded near the end (the reader scrolled back up a little), then a step
  // down past where the collapsed reader can scroll: collapse → clamp.
  const maxExpanded = scrollHeight - BASE;
  await scrollTo(maxExpanded);          // collapses and clamps to the collapsed maximum
  await sleep(300);
  await scrollTo(top - 44);             // a little back up → expands
  await sleep(300);
  check('starts expanded near the end', !collapsed());
  toggles = 0;
  await scrollTo(maxExpanded - 100);
  check('…a step down at the end collapses it', collapsed());
  check('…and the clamp that follows does not expand it', collapsed() && toggles === 1, 'toggles=' + toggles);
  await sleep(300);
  // More wheel turns at the very end: scrollTop stays clamped at the maximum.
  const maxCollapsed = scrollHeight - BASE - GAIN;
  for (let i = 0; i < 5; i++) { await scrollTo(maxCollapsed + 40); await sleep(50); }
  check('wheel turns at the end: no flicker', collapsed() && toggles === 1, 'toggles=' + toggles);
  await sleep(300);
  await scrollTo(maxCollapsed - 60);
  check('scrolling up from the end still expands', !collapsed());

  console.log('\n── short text (fits once the header collapses) ──');
  await sleep(300);
  await scrollTo(0);
  scrollHeight = BASE + 80;             // 80px to scroll; collapsing would free 116px
  toggles = 0;
  await scrollTo(40);
  await scrollTo(80);
  check('does not collapse when the text would then fit', !collapsed() && toggles === 0, 'toggles=' + toggles);

  console.log('\n── no layout (old behaviour kept) ──');
  await sleep(300);
  Object.defineProperty(sc, 'clientHeight', { get: () => 0, configurable: true });
  Object.defineProperty(sc, 'scrollHeight', { get: () => 0, configurable: true });
  top = 0; sc.dispatchEvent(new win.Event('scroll'));
  top = 120; sc.dispatchEvent(new win.Event('scroll'));
  check('without layout information it collapses as before', collapsed());

  check('no runtime errors', errors.length === 0, errors[0]);
  console.log('\n=== SCROLL: ' + (fail === 0 ? 'PASS' : 'FAIL') + ' (' + pass + ' passed, ' + fail + ' failed) ===');
  process.exit(fail === 0 ? 0 : 1);
}, 400);
