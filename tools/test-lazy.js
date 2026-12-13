/* test-lazy.js — טעינת נתוני התפילה לפי דרישה (data/catalog.js, js/data-loader.js,
 * data/chunks/**, tools/split-data.js).
 *
 * Boots the REAL index.html in jsdom with real <script src> loading, and records
 * every script the page adds (works with any jsdom version: the dynamic loads are
 * observed at appendChild, not through jsdom's resource loader). It proves:
 *   - boot loads the small catalog and only the chunk of the prayer on screen —
 *     never the canonical corpora (they are build inputs, excluded from the package);
 *   - each kind of view (weekday, שבת, יום טוב, סליחות, עומר, בה"ב, תוספת) loads
 *     exactly its chunk(s), shows "טוען…" meanwhile, and renders once it arrives;
 *   - loading is idempotent, a failure shows "נסה שוב", and retry works;
 *   - the LRU keeps at most 6 resident chunks; an evicted view reloads and renders
 *     the same text;
 *   - a script that arrives after its timeout cannot overwrite a newer attempt;
 *   - a load that completes while the plugin is suspended paints on resume, and a
 *     load the reader walked away from never paints over the newer view;
 *   - tools/split-data.js --check: the committed chunks match the corpora.
 * The clock is frozen on a weekday (Wed 22 Jul 2026, 14:00).
 * Run: node tools/test-lazy.js
 */
'use strict';
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const { spawnSync } = require('child_process');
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

const INDEX = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const INDEX_URL = pathToFileURL(path.join(ROOT, 'index.html')).href;
const CATALOG = (() => { const c = { window: {} }; vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'data/catalog.js'), 'utf8'), c); return c.window.SIDURON_CATALOG; })();
const CANONICAL = ['siddur-data.js', 'services-data.js', 'shabbat-data.js', 'slichot-data.js', 'extras-data.js'];
const CLOCK = `var __RealDate = Date, __NOW = new Date(2026, 6, 22, 14, 0, 0);
  Date = class extends __RealDate { constructor(...a) { if (a.length) super(...a); else super(__NOW.getTime()); } static now() { return __NOW.getTime(); } };`;

/* opts.failing: Set of chunk keys whose script fails to load.
 * opts.hold:    Set of chunk keys whose script is held until release(key).
 * opts.host:    install a minimal Otzaria host (enables plugin.suspended/resumed). */
async function bootPage(opts) {
  opts = opts || {};
  const requests = [], held = {}, handlers = {};
  const dom = new JSDOM(INDEX, {
    runScripts: 'dangerously', resources: 'usable', url: INDEX_URL, virtualConsole: new VirtualConsole(),
    beforeParse(w) {
      w.eval(CLOCK);
      const append = w.Node.prototype.appendChild;
      w.Node.prototype.appendChild = function (node) {
        const key = node && node.tagName === 'SCRIPT' && node.getAttribute('data-lazy');
        if (key) {
          requests.push(key);
          if (opts.failing && opts.failing.has(key)) node.src = 'data/chunks/__missing__.js';
          if (opts.hold && opts.hold.has(key)) { held[key] = () => append.call(this, node); return node; }
        }
        return append.call(this, node);
      };
      if (opts.host) {
        w.Otzaria = {
          on(ev, fn) { handlers[ev] = fn; },
          call(m, p) {
            if (opts.calls) opts.calls.push([m, p]);
            if (m === 'plugin.setRestoreState') return Promise.resolve({ success: true, data: true });
            if (m === 'app.getGrantedPermissions') return Promise.resolve({ success: true, data: { permissions: [] } });
            return Promise.resolve({ success: true, data: null });
          },
        };
      }
    },
  });
  const win = dom.window, errs = [];
  win.addEventListener('error', e => errs.push(String(e.error && e.error.stack || e.message)));
  if (opts.host) { await until(() => !!handlers['plugin.boot']); handlers['plugin.boot']({ app: { platform: 'windows' }, permissions: [] }); }
  const booted = await until(() => win.SiduronApp && win.SiduronApp.state.service && win.document.querySelector('#content .prayer'), 60000);
  const staticScripts = Array.from(win.document.querySelectorAll('script[src]')).map(s => s.getAttribute('src'));
  return {
    dom, win, doc: win.document, requests, errs, booted, staticScripts, handlers,
    release(key) { const f = held[key]; delete held[key]; if (f) f(); },
  };
}
const content = P => P.doc.getElementById('content').innerHTML;
const rendered = P => /class="prayer/.test(content(P)) && !/state-loading/.test(content(P));
const count = (P, key) => P.requests.filter(r => r === key).length;
const lazyTags = P => P.doc.querySelectorAll('script[data-lazy]').length;
function resident(P) {   // chunk keys whose data is currently on the page
  return Object.keys(CATALOG.chunks).filter(k => P.win.SiduronData.loaded(k));
}
async function pick(P, iso, nusach, service) {
  const S = P.win.SiduronApp.state;
  if (nusach) S.nusach = nusach;
  await P.win.SiduronApp._internals.setCustomDate(iso);
  if (service) P.doc.getElementById('tab-' + service).click();
}

(async function () {
  console.log('\n── split-data ──');
  const sd = spawnSync(process.execPath, [path.join(ROOT, 'tools/split-data.js'), '--check'], { encoding: 'utf8' });
  check('tools/split-data.js --check: committed chunks match the corpora', sd.status === 0, (sd.stderr || sd.stdout).trim());
  check('the catalog lists the chunks', Object.keys(CATALOG.chunks).length > 50);
  check('every catalog chunk file exists', Object.values(CATALOG.chunks).every(c => fs.existsSync(path.join(ROOT, c.src))));
  const otzignore = fs.readFileSync(path.join(ROOT, '.otzignore'), 'utf8');
  check('the canonical corpora are excluded from the package', CANONICAL.every(f => otzignore.indexOf('/data/' + f) >= 0));

  console.log('\n── index.html ──');
  CANONICAL.forEach(f => check('index.html has no <script> for ' + f, INDEX.indexOf('data/' + f) < 0));
  const at = src => INDEX.indexOf('<script src="' + src + '"');
  check('catalog + loader come before the app', at('data/catalog.js') > 0 &&
    at('data/catalog.js') < at('js/data-loader.js') && at('js/data-loader.js') < at('js/app.js'));

  console.log('\n── boot (weekday) ──');
  const B = await bootPage();
  const S0 = B.win.SiduronApp.state;
  check('page booted and rendered a service', B.booted);
  const bootKey = 'weekday/' + S0.nusach + '/' + ({ maariv: 'arvit' }[S0.service] || S0.service);
  check('boot loads exactly the chunk on screen (' + bootKey + ')', B.requests.join() === bootKey, B.requests.join());
  check('…and no canonical corpus', CANONICAL.every(f => B.staticScripts.indexOf('data/' + f) < 0), B.staticScripts.join());
  ['SIDDUR_DATA', 'SIDURON_SHABBAT', 'SIDURON_YOMTOV', 'SIDURON_SLICHOT', 'SIDDUR_EXTRAS'].forEach(g =>
    check(g + ' is not defined on boot', B.win[g] === undefined));
  check('the loader removes its <script> after loading', lazyTags(B) === 0);
  for (const n of ['edot_mizrach', 'sfard', 'ashkenaz']) {
    for (const s of ['shacharit', 'mincha', 'maariv']) { await pick(B, '2026-07-21', n, s); await until(() => rendered(B)); }
  }
  check('weekday browsing (3 services x 3 nuschaot) loads only weekday chunks', B.requests.every(k => /^weekday\//.test(k)), B.requests.join());
  check('the LRU keeps at most 6 chunks resident', resident(B).length <= 6, resident(B).join());
  // Back to an evicted view: it is loaded again and renders the same text.
  const first = B.requests[1];
  const firstParts = first.split('/');
  const evicted = !B.win.SiduronData.loaded(first);
  check('an old chunk was evicted (' + first + ')', evicted, resident(B).join());
  await pick(B, '2026-07-21', firstParts[1], { arvit: 'maariv' }[firstParts[2]] || firstParts[2]);
  await until(() => rendered(B));
  const again = content(B);
  check('…and reopening it loads it again', count(B, first) === 2, count(B, first));
  await pick(B, '2026-07-21', 'ashkenaz', 'shacharit'); await until(() => rendered(B));
  await pick(B, '2026-07-21', firstParts[1], { arvit: 'maariv' }[firstParts[2]] || firstParts[2]); await until(() => rendered(B));
  check('…rendering the same text', content(B).replace(/ fade-in/g, '') === again.replace(/ fade-in/g, ''));
  check('no runtime errors', B.errs.length === 0, B.errs.join(' | '));
  B.win.close();

  // Each scenario: how to open the view, and the chunk keys it must load.
  const SCENARIOS = [
    { name: 'סליחות', open: P => pick(P, '2026-09-08', 'ashkenaz', 'slichot'), keys: k => /^slichot\/ashkenaz\//.test(k), title: /סליחות/ },
    { name: 'שבת', open: P => pick(P, '2026-11-21', 'sfard', 'shacharit'), keys: k => k === 'shabbat/sfard/shacharit', flag: 'shabbat' },
    { name: 'יום טוב (פסח)', open: P => pick(P, '2026-04-02', 'edot_mizrach', 'shacharit'), keys: k => k === 'yomtov/edot_mizrach/shacharit', flag: 'pesach' },
    { name: 'ספירת העומר', open: P => pick(P, '2026-04-15', 'ashkenaz', 'omer'), keys: k => k === 'omer', title: /עומר/ },
    { name: 'בה"ב', open: P => pick(P, '2026-04-27', 'sfard', 'shacharit'), keys: k => k === 'bahab/sfard', flag: 'bahab_sheni_kama' },
    { name: 'תוספת', open: async P => {
      await pick(P, '2026-07-21', 'sfard', 'extras');
      P.doc.querySelector('[data-extra="birkat_hamazon"]').click();
    }, keys: k => k === 'extras/birkat_hamazon/sfard' },
  ];
  for (const sc of SCENARIOS) {
    console.log('\n── ' + sc.name + ' ──');
    const P = await bootPage();
    check('booted', P.booted);
    const before = P.requests.length;
    await sc.open(P);
    check('opening the view shows the loading state at first', /state-loading/.test(content(P)));
    check('the service rendered once the chunk arrived', await until(() => rendered(P)));
    const loaded = P.requests.slice(before);
    const key = loaded.find(sc.keys);
    check('it loaded its chunk (' + (key || '?') + ') exactly once', !!key && count(P, key) === 1, loaded.join());
    check('…and nothing unrelated (no fallback / other corpora)', loaded.every(k => k === key || /^weekday\//.test(k)), loaded.join());
    if (sc.flag) check('the day has the flag ' + sc.flag, P.win.SiduronApp.state.dayFlags.flags.indexOf(sc.flag) >= 0);
    if (sc.title) check('the title is the service', sc.title.test(P.doc.getElementById('hdr-title').textContent));
    check('the rendered text is real (not empty)', content(P).length > 2000, content(P).length);
    const D = P.win.SiduronData;
    const p1 = D.load(key), p2 = D.load(key);
    await Promise.all([p1, p2]);
    check('loading again is idempotent: no second request, no leftover <script>', count(P, key) === 1 && lazyTags(P) === 0);
    check('loading an unknown key rejects', await D.load('nope').then(() => false, () => true));
    check('no runtime errors', P.errs.length === 0, P.errs.join(' | '));
    P.win.close();

    console.log('── ' + sc.name + ': failure + retry ──');
    const failing = new Set(Object.keys(CATALOG.chunks).filter(sc.keys));
    const F = await bootPage({ failing });
    check('failing page booted (only this view\'s chunk fails)', F.booted);
    await sc.open(F);
    check('a failed load shows the error state', await until(() => /state-error/.test(content(F))));
    check('…with the retry button', !!F.doc.querySelector('#content [data-retry]'));
    check('…and the failed <script> was removed', lazyTags(F) === 0);
    failing.clear();
    F.doc.querySelector('#content [data-retry]').onclick();
    check('retry loads the chunk and renders', await until(() => rendered(F)));
    F.win.close();
  }

  console.log('\n── moving on during a load ──');
  {
    const P = await bootPage({ hold: new Set(['shabbat/ashkenaz/shacharit']) });
    await pick(P, '2026-11-21', 'ashkenaz', 'shacharit');
    check('the Shabbat shacharit load is pending', /state-loading/.test(content(P)) && count(P, 'shabbat/ashkenaz/shacharit') === 1);
    P.doc.getElementById('tab-mincha').click();
    check('the newer view (mincha) renders', await until(() => rendered(P)) && P.win.SiduronApp.state.service === 'mincha');
    const minchaHtml = content(P);
    P.release('shabbat/ashkenaz/shacharit');
    await until(() => P.win.SiduronData.loaded('shabbat/ashkenaz/shacharit'));
    await wait(30);
    check('the late shacharit chunk does not paint over mincha', content(P) === minchaHtml && P.win.SiduronApp.state.service === 'mincha');
    P.win.close();
  }

  console.log('\n── a load that completes while suspended ──');
  {
    const P = await bootPage({ host: true, hold: new Set(['shabbat/sfard/mincha']) });
    check('booted with a host', P.booted);
    await pick(P, '2026-11-21', 'sfard', 'mincha');
    check('loading', /state-loading/.test(content(P)));
    P.handlers['plugin.suspended']();
    P.release('shabbat/sfard/mincha');
    await until(() => P.win.SiduronData.loaded('shabbat/sfard/mincha'));
    await wait(30);
    check('nothing is painted while suspended', !rendered(P));
    P.handlers['plugin.resumed']();
    check('…and the view paints on resume', await until(() => rendered(P)));
    const prayer = P.doc.querySelector('#content .prayer');
    P.handlers['plugin.suspended'](); P.handlers['plugin.resumed']();
    await wait(50);
    check('a resume with nothing interrupted keeps the painted view', P.doc.querySelector('#content .prayer') === prayer);
    check('no runtime errors', P.errs.length === 0, P.errs.join(' | '));
    P.win.close();
  }

  console.log('\n── גרסת עדות המזרח: תפילון / הסידור החכם ──');
  {
    const calls = [];
    const P = await bootPage({ host: true, calls });
    const S = P.win.SiduronApp.state;
    const txt = () => P.doc.getElementById('content').textContent.replace(/[֑-ׇ]/g, '');
    const navLabels = () => S.nav.map(n => n.label.replace(/[֑-ׇ]/g, ''));
    const after = (labels, a) => labels[labels.indexOf(a) + 1];
    const before = (labels, a) => labels[labels.indexOf(a) - 1];
    const row = P.doc.getElementById('row-em-version');
    await pick(P, '2026-12-14', 'sfard', 'shacharit'); await until(() => rendered(P));
    P.doc.getElementById('btn-settings').onclick();
    check('ספרד: אין בחירת גרסה', row.hidden === true);
    P.doc.querySelector('#set-nusach [data-val="edot_mizrach"]').click();
    await until(() => rendered(P) && S.nusach === 'edot_mizrach');
    check('עדות המזרח: בחירת הגרסה מוצגת, ברירת המחדל תפילון', row.hidden === false &&
      P.doc.querySelector('#set-em-version [data-val="tfilon"]').classList.contains('active'));
    check('תפילון (יום ב\'): מקטע החול של תפילון, עם תחנון של שני וחמישי', count(P, 'weekday/edot_mizrach/shacharit') >= 1 &&
      txt().indexOf('אנשי אמונה') >= 0 && count(P, 'fallback') === 0);
    P.doc.querySelector('#set-em-version [data-val="smart"]').click();
    check('הסידור החכם: נטען מקטע fallback ומוצג', await until(() => rendered(P) && count(P, 'fallback') === 1));
    const mon = navLabels();
    check('הסידור החכם (יום ב\'): וידוי וי"ג מידות ותחנון של שני וחמישי', mon.some(l => /וידוי/.test(l)) &&
      txt().indexOf('תמהנו מרעות') >= 0 && txt().indexOf('אנשי אמונה') < 0, mon.join(' | '));
    check('הסידור החכם (יום ב\'): ברכו לפני יוצר אור, ואין ברכו בסוף (יש קריאת התורה)',
      after(mon, 'חצי קדיש') === 'ברכו' && before(mon, 'עלינו לשבח') !== 'ברכו', mon.join(' | '));
    check('הבחירה נשמרת', calls.some(c => c[0] === 'storage.set' && c[1].key === 'emVersion' && c[1].value === 'smart'));
    await pick(P, '2026-12-15', null, 'shacharit'); await until(() => rendered(P));
    const tue = navLabels();
    check('הסידור החכם (יום ג\'): בלי תחנון של שני וחמישי, וברכו בסוף', txt().indexOf('תמהנו מרעות') < 0 &&
      before(tue, 'עלינו לשבח') === 'ברכו', tue.join(' | '));
    await pick(P, '2026-12-19', null, 'shacharit'); await until(() => rendered(P));
    check('שבת: אותה תפילת שבת בשתי הגרסאות (מקטע השבת)', count(P, 'shabbat/edot_mizrach/shacharit') === 1 &&
      count(P, 'fallback') === 1);
    await pick(P, '2026-12-14', null, 'mincha'); await until(() => rendered(P));
    check('הסידור החכם: גם מנחה ומעריב', count(P, 'weekday/edot_mizrach/mincha') === 0 && /מנחה/.test(P.doc.getElementById('hdr-title').textContent));
    P.doc.querySelector('#set-em-version [data-val="tfilon"]').click();
    await until(() => rendered(P) && S.emVersion === 'tfilon');
    check('חזרה לתפילון: מקטע מנחה של תפילון', await until(() => rendered(P) && count(P, 'weekday/edot_mizrach/mincha') === 1));
    P.doc.querySelector('#set-em-version [data-val="smart"]').click();
    P.doc.querySelector('#set-nusach [data-val="ashkenaz"]').click();
    await until(() => rendered(P) && S.nusach === 'ashkenaz');
    check('נוסח אחר עם "הסידור החכם" שמור: הגרסה אינה חלה עליו', count(P, 'weekday/ashkenaz/mincha') === 1 && row.hidden === true);
    check('no runtime errors', P.errs.length === 0, P.errs.join(' | '));
    P.win.close();
  }

  console.log('\n── loader unit: timeouts and late scripts ──');
  {
    const timers = [], appended = [];
    const doc = {
      currentScript: null,
      createElement() {
        const attrs = {};
        return { setAttribute(k, v) { attrs[k] = v; }, getAttribute(k) { return attrs[k] === undefined ? null : attrs[k]; }, parentNode: null };
      },
      head: { appendChild(s) { s.parentNode = this; appended.push(s); }, removeChild(s) { s.parentNode = null; } },
    };
    const ctx = { document: doc, Promise, Error, Object, String, setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout() {} };
    ctx.window = ctx;
    vm.createContext(ctx);
    ctx.SIDURON_CATALOG = { chunks: { a: { src: 'a.js', path: ['DATA_A'], bytes: 10 } } };
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/data-loader.js'), 'utf8'), ctx);
    const D = ctx.SiduronData;
    const first = D.load('a');
    const s1 = appended[0];
    timers[0]();                                      // the first attempt times out
    check('a timed-out load rejects', await first.then(() => false, () => true));
    const second = D.load('a');
    const s2 = appended[1];
    doc.currentScript = s1; D.register('a', { from: 'late' });   // the first script finally runs
    check('a script that runs after its timeout does not register', ctx.DATA_A === undefined);
    doc.currentScript = s2; D.register('a', { from: 'retry' }); doc.currentScript = null;
    s2.onload();
    await second;
    check('the retry\'s own script registers', ctx.DATA_A && ctx.DATA_A.from === 'retry');
    check('…and the chunk counts as loaded', D.loaded('a') === true);
  }

  console.log('\n=== LAZY: ' + (fail ? 'FAIL' : 'PASS') + ' (' + pass + ' passed, ' + fail + ' failed) ===');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
