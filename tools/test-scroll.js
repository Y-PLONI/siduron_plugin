/* test-scroll.js — the collapsing header must not jitter at the end of a prayer.
 *
 * jsdom has no layout, so the reader's geometry is emulated the way a browser
 * behaves: scrollTop is clamped to [0, scrollHeight − clientHeight], the reader
 * grows by the header's collapsible height while body.scrolled is set, and a
 * layout change that leaves scrollTop past the new end moves it back and fires
 * `scroll` — exactly what made the header expand and collapse in a loop.
 *
 *   - at the bottom: collapsing once, no expand/collapse loop on further wheel steps;
 *   - elastic overscroll past the end (macOS) does not toggle the header;
 *   - text barely longer than the header's height: the header stays expanded;
 *   - ordinary reading still works: down collapses, up expands, the top expands.
 * Run: node tools/test-scroll.js   (jsdom: `npm ci`, see tools/lib/jsdom.js)
 */
'use strict';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const ROOT = path.resolve(__dirname, '..');
const { JSDOM, VirtualConsole } = require('./lib/jsdom');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  (cond ? pass++ : fail++);
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || extra === undefined ? '' : '  → ' + extra));
}
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms) { const t = Date.now(); while (Date.now() - t < (ms || 20000)) { if (fn()) return true; await wait(10); } return false; }
const SETTLE = 320;   // > HEADER_SETTLE_MS in js/app.js

async function bootPage() {
  const dom = new JSDOM(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), {
    runScripts: 'dangerously', resources: 'usable', virtualConsole: new VirtualConsole(),
    url: pathToFileURL(path.join(ROOT, 'index.html')).href,
  });
  const win = dom.window;
  await until(() => win.document.querySelector('#content .prayer'), 30000);
  return win;
}

// Emulated browser geometry. `room` = how much taller the reader gets when the header collapses.
function emulate(win, opts) {
  const doc = win.document, body = doc.body, sc = doc.getElementById('reader-scroll');
  let height = opts.height;
  const base = opts.base, room = opts.room;
  let top = 0, toggles = 0, scrolled = body.classList.contains('scrolled');
  const client = () => base + (body.classList.contains('scrolled') ? room : 0);
  const max = () => Math.max(0, height - client());
  const fire = () => sc.dispatchEvent(new win.Event('scroll'));
  Object.defineProperty(sc, 'scrollHeight', { get: () => height, configurable: true });
  Object.defineProperty(sc, 'clientHeight', { get: client, configurable: true });
  Object.defineProperty(sc, 'scrollTop', {
    configurable: true, get: () => top,
    set: v => { const nv = Math.max(0, Math.min(v, max())); if (nv !== top) { top = nv; fire(); } },
  });
  [['hdr-badges', Math.round(room * 0.4)], ['tabs', room - Math.round(room * 0.4)]].forEach(([id, h]) => {
    Object.defineProperty(doc.getElementById(id), 'offsetHeight', {
      configurable: true, get: () => (body.classList.contains('scrolled') ? 0 : h),
    });
  });
  // The reader grew or shrank: a scrollTop past the new end is pulled back (with a scroll event).
  new win.MutationObserver(() => {
    const now = body.classList.contains('scrolled');
    if (now !== scrolled) { scrolled = now; toggles++; }
    if (top > max()) { top = max(); fire(); }
  }).observe(body, { attributes: true, attributeFilter: ['class'] });
  return {
    get top() { return top; }, get toggles() { return toggles; }, max,
    scrollTo(v) { sc.scrollTop = v; },
    // Elastic overscroll: the engine reports a position past the end, then returns.
    overscroll(v) { top = v; fire(); },
    // The text got shorter (a <details> closed): a position past the new end is pulled back.
    shrink(by) { height -= by; if (top > max()) { top = max(); fire(); } },
    collapsed: () => body.classList.contains('scrolled'),
  };
}
const tick = () => wait(0);   // let MutationObserver callbacks (microtasks) run

(async function () {
  console.log('\n══ הכותרת המתכווצת בסוף תפילה ══');
  {
    const win = await bootPage();
    const g = emulate(win, { height: 3000, base: 600, room: 100 });
    g.scrollTo(2400);                 // straight to the end while the header is expanded
    await tick(); await tick();
    check('גלילה עד הסוף: הכותרת מתכווצת', g.collapsed());
    check('הדפדפן מושך את scrollTop לסוף החדש — והכותרת לא נפתחת בגללו', g.collapsed() && g.top === g.max(), 'top=' + g.top + ' max=' + g.max());
    await wait(SETTLE);
    for (let i = 0; i < 12; i++) { g.scrollTo(g.top + 60); await tick(); await wait(20); }
    check('גלגלת למטה בסוף: אין לולאת כיווץ/הרחבה (שינוי אחד בלבד)', g.toggles === 1, 'toggles=' + g.toggles);
    g.overscroll(g.max() + 50); await tick(); g.overscroll(g.max()); await tick();
    check('גלילה אלסטית מעבר לסוף (macOS) אינה פותחת את הכותרת', g.collapsed() && g.toggles === 1, 'toggles=' + g.toggles);
    g.shrink(200); await tick();
    check('הטקסט התקצר בסוף (אקורדיון נסגר): המשיכה לסוף החדש אינה פותחת את הכותרת', g.collapsed() && g.toggles === 1 && g.top === g.max(), 'toggles=' + g.toggles);
    g.scrollTo(g.top - 60); await tick();
    check('גלילה למעלה מהסוף פותחת את הכותרת', !g.collapsed() && g.toggles === 2, 'toggles=' + g.toggles);
    await wait(SETTLE);
    g.scrollTo(g.top + 60); await tick();
    check('…וגלילה למטה שוב מכווצת', g.collapsed() && g.toggles === 3, 'toggles=' + g.toggles);
    await wait(SETTLE);
    g.scrollTo(1200); await tick(); await wait(SETTLE);
    g.scrollTo(1150); await tick();
    check('באמצע הטקסט: למעלה פותח', !g.collapsed());
    await wait(SETTLE);
    g.scrollTo(1300); await tick();
    check('באמצע הטקסט: למטה מכווץ', g.collapsed());
    await wait(SETTLE);
    g.scrollTo(20); await tick();
    check('קרוב לראש: תמיד פתוח', !g.collapsed());
    win.close();
  }
  {
    const win = await bootPage();
    const g = emulate(win, { height: 660, base: 600, room: 100 });   // 60px to scroll, 100px of header
    for (let i = 0; i < 6; i++) { g.scrollTo(g.top + 15); await tick(); await wait(20); }
    check('טקסט קצר (פחות מגובה הכותרת): הכותרת אינה מתכווצת ואינה מרצדת', !g.collapsed() && g.toggles === 0, 'toggles=' + g.toggles);
    win.close();
  }
  console.log('\n=== SCROLL: ' + (fail ? 'FAIL' : 'PASS') + ' (' + pass + ' passed, ' + fail + ' failed) ===');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
