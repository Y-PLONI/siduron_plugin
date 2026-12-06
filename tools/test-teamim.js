/* test-teamim.js — פסוקי דזמרא עם טעמים (js/teamim.js) מול host מדומה.
 *
 * ספרים סינתטיים (CRLF, כתיב/קרי, תגיות, שורות שנחתכות בין קריאות) מוגשים דרך
 * library.getBookContent, ונבדקים:
 *   - הקריאה ההדרגתית מפיקה בדיוק את מה שפענוח הספר כולו (_parseBook) מפיק,
 *     ונעצרת כשנמצאו כל הפסוקים הדרושים (פחות קריאות מקריאת הספר כולו);
 *   - מטמון V3: נשמר, ופתיחה חוזרת אינה קוראת מהספרייה כלל;
 *   - ספר חלקי (חסרים פסוקים): לא מדווח כ"נכשל", לא נשמר כמצב, ונקרא שוב
 *     בהפעלה הבאה; ספר בלי אף פסוק — "נכשל";
 *   - מעבר מ-teamimCacheV2: הפסוקים מיובאים בלי קריאה מהספרייה, נשמרים כ-V3,
 *     ו-V2 נמחק רק אחרי ש-V3 נשמר בהצלחה;
 *   - שלילת הרשאה / השהיה עוצרות את הקריאה הבאה, והמשך מהקורסור.
 * Run: node tools/test-teamim.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');

let pass = 0, fail = 0;
function check(label, ok, extra) {
  if (ok) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + extra : '')); }
}
function section(t) { console.log('\n══ ' + t + ' ══'); }

/* ── synthetic books ── */
function heb(n) {   // teamim.js sums letter values, so any spelling with the right sum parses
  let s = '';
  for (const [v, c] of [[100, 'ק'], [90, 'צ'], [80, 'פ'], [70, 'ע'], [60, 'ס'], [50, 'נ'], [40, 'מ'], [30, 'ל'],
    [20, 'כ'], [10, 'י'], [9, 'ט'], [8, 'ח'], [7, 'ז'], [6, 'ו'], [5, 'ה'], [4, 'ד'], [3, 'ג'], [2, 'ב'], [1, 'א']]) {
    while (n >= v) { s += c; n -= v; }
  }
  return s;
}
// opts.skip(chapter, verse) → omit that verse; opts.noChapters → no "פרק" headers at all.
function makeBook(title, opts) {
  opts = opts || {};
  const out = ['<h1>' + title + '</h1>'];
  for (let c = 1; c <= 150; c++) {
    if (!opts.noChapters) out.push('<h2>פרק ' + heb(c) + '</h2>');
    for (let v = 1; v <= 176; v++) {
      if (opts.skip && opts.skip(c, v)) continue;
      let t = '(' + heb(v) + ') בָּרְכוּ ' + c + ' ' + v;
      if ((c + v) % 11 === 0) t += ' <span class="mam-kq"><span class="mam-kq-k">כתיב</span> <span class="mam-kq-q">[קרי]</span></span>';
      if ((c * v) % 13 === 0) t += ' אֶת&thinsp;׀ <small>ה׳</small>';
      out.push(t + ' ׃');
    }
  }
  return out.join(title.length % 2 ? '\r\n' : '\n');
}

/* ── one plugin page: a fresh teamim.js with a shared fake storage ── */
function page(store, host) {
  host = host || {};
  const ctx = { console: { warn() {}, log() {} } };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'data/teamim-map.js'), 'utf8'), ctx);
  const log = { reads: 0, chars: 0, offsets: {}, sets: [], removes: [] };
  ctx.Otzaria = {
    call(m, p) {
      if (m === 'storage.get') return Promise.resolve({ success: true, data: store[p.key] === undefined ? null : store[p.key] });
      if (m === 'storage.set') {
        log.sets.push(p.key);
        if (host.failSet) return Promise.resolve({ success: false, error: { message: 'disk full' } });
        store[p.key] = JSON.parse(JSON.stringify(p.value));
        return Promise.resolve({ success: true });
      }
      if (m === 'storage.remove') { log.removes.push(p.key); delete store[p.key]; return Promise.resolve({ success: true }); }
      if (m === 'library.getBookContent') {
        log.reads++;
        (log.offsets[p.bookId] = log.offsets[p.bookId] || []).push(p.offset);
        if (host.onRead) host.onRead(p);
        if (host.deny) return Promise.resolve({ success: false, error: { category: 'permission', message: 'permission denied' } });
        const text = (host.books && host.books[p.bookId]) || makeBook(p.bookId);
        const s = text.slice(p.offset, p.offset + p.limit);
        log.chars += s.length;
        return Promise.resolve({ success: true, data: { content: s } });
      }
      return Promise.resolve({ success: false });
    },
  };
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/teamim.js'), 'utf8'), ctx);
  const T = ctx.SiduronTeamim;
  T.setEnabled(true);
  return { T, log, ctx };
}
const wait = ms => new Promise(r => setTimeout(r, ms));
const sorted = o => Object.keys(o).sort().map(k => k + '=' + o[k]).join('\n');

(async () => {
  section('קריאה הדרגתית = פענוח הספר כולו');
  const store = {};
  const A = page(store);
  const changed = await A.T.prefetch('ashkenaz', 'shacharit');
  const cache = A.T._cache(), keys = Object.keys(cache);
  const books = Array.from(new Set(keys.map(k => k.split('|')[0])));
  check('the prefetch reports new verses', changed === true);
  check('verses were found in every mapped book', keys.length > 50 && books.length >= 2, keys.length + ' / ' + books.length);
  // Reference: parse each whole book with the same parser, keep the same keys.
  const wanted = {}; keys.forEach(k => { wanted[k] = true; });
  const R = page({});
  books.forEach(b => R.T._parseBook(b, makeBook(b), wanted));
  check('streamed verses are identical to whole-book parsing (CRLF, tags, split lines)', sorted(cache) === sorted(R.T._cache()));
  const wholeChars = books.reduce((n, b) => n + makeBook(b).length, 0);
  check('it stops once the needed verses are in (reads less than the books)', A.log.chars < wholeChars, A.log.chars + ' / ' + wholeChars);
  check('no failed books', A.T.failedBooks().length === 0, A.T.failedBooks().join(','));
  check('nothing is loading after it settled', A.T.isLoading('ashkenaz', 'shacharit') === false);

  section('מטמון V3');
  await wait(10);
  const v3 = store.teamimCacheV3;
  check('the cache is saved as V3', !!v3 && v3.version === 3 && typeof v3.map === 'string' && Object.keys(v3.verses).length === keys.length);
  check('complete books are recorded', books.every(b => v3.books[b] === 'complete'));
  const B = page(store);
  check('a new page reports the stored verses', await B.T.prefetch('ashkenaz', 'shacharit') === true);
  check('…without reading the library at all', B.log.reads === 0, B.log.reads);
  check('…and has the same verses', sorted(B.T._cache()) === sorted(cache));
  const segs = [{ kind: 'text', text: 'x' }];
  check('transform of an unrelated segment list returns it unchanged', B.T.transform('ashkenaz', 'shacharit', segs) === segs);

  section('ספר חלקי וספר שנכשל');
  const partialBook = books[0], failedBook = books[1];
  const missing = keys.filter(k => k.split('|')[0] === partialBook).slice(-1)[0].split('|');
  const host = { books: {
    [partialBook]: makeBook(partialBook, { skip: (c, v) => c === +missing[1] && v === +missing[2] }),
    [failedBook]: makeBook(failedBook, { noChapters: true }),
  } };
  const pStore = {};
  const P = page(pStore, host);
  await P.T.prefetch('ashkenaz', 'shacharit');
  await wait(10);
  check('a book without one verse is not reported as failed', P.T.failedBooks().indexOf(partialBook) < 0, P.T.failedBooks().join(','));
  check('a book that yielded no verse is reported as failed', P.T.failedBooks().indexOf(failedBook) >= 0, P.T.failedBooks().join(','));
  const readsBefore = P.log.reads;
  await P.T.prefetch('ashkenaz', 'shacharit');
  check('in the same session neither book is rescanned', P.log.reads === readsBefore, P.log.reads - readsBefore);
  check('only complete books are persisted', !pStore.teamimCacheV3.books[partialBook] && !pStore.teamimCacheV3.books[failedBook]);
  const P2 = page(pStore);                       // next session: the library was fixed meanwhile
  await P2.T.prefetch('ashkenaz', 'shacharit');
  check('the next session reads the partial book again…', (P2.log.offsets[partialBook] || []).length > 0);
  check('…and now completes it', P2.T._cache()[missing.join('|')] !== undefined && P2.T.failedBooks().length === 0);
  P.T.retry();
  check('retry clears failed/partial states', P.T.failedBooks().length === 0);

  section('מעבר מ-teamimCacheV2');
  const v2 = {}; keys.forEach(k => { v2[k] = cache[k]; });
  v2['זיוף|1|1'] = 'לא ברשימה';                  // keys outside the mapping are never imported
  const mStore = { teamimCacheV2: v2, teamimCacheV1: { a: 1 } };
  const M = page(mStore);
  await M.T.prefetch('ashkenaz', 'shacharit');
  await wait(10);
  check('V2 verses are imported without reading the library', M.log.reads === 0, M.log.reads);
  check('…only mapped keys', M.T._cache()['זיוף|1|1'] === undefined && Object.keys(M.T._cache()).length === keys.length);
  check('…saved as V3', !!mStore.teamimCacheV3 && Object.keys(mStore.teamimCacheV3.verses).length === keys.length);
  check('…and the legacy keys are removed after that save', !mStore.teamimCacheV2 && !mStore.teamimCacheV1);
  const fStore = { teamimCacheV2: JSON.parse(JSON.stringify(v2)) };
  const F = page(fStore, { failSet: true });
  await F.T.prefetch('ashkenaz', 'shacharit');
  await wait(10);
  check('a failed V3 save keeps V2 (nothing is lost)', !!fStore.teamimCacheV2 && F.log.removes.length === 0, F.log.removes.join(','));

  section('הרשאה והשהיה');
  const D = page({}, { deny: true });
  await D.T.prefetch('ashkenaz', 'shacharit');
  check('a permission error marks the books failed (for the settings hint and retry)', D.T.failedBooks().length > 0);
  let S;
  const sHost = { onRead() { if (sHost.reads === 2) S.T.setSuspended(true); sHost.reads++; }, reads: 0 };
  S = page({}, sHost);
  await S.T.prefetch('ashkenaz', 'shacharit');
  const firstBook = Object.keys(S.log.offsets)[0], seen = S.log.offsets[firstBook].slice();
  check('suspension stops the reading at the next RPC', S.log.reads === 3, S.log.reads);
  S.T.setSuspended(false);
  await S.T.prefetch('ashkenaz', 'shacharit');
  const resumed = S.log.offsets[firstBook].slice(seen.length);
  check('…and resuming continues from the cursor, not from the start', resumed.length > 0 && resumed[0] > 0 && resumed[0] === seen[seen.length - 1] + 5000, resumed[0]);
  check('…to the same verses', sorted(S.T._cache()) === sorted(cache));
  let C;
  const cHost = { onRead() { C.T.setContentPermission(false); } };
  C = page({}, cHost);
  await C.T.prefetch('ashkenaz', 'shacharit');
  check('revoking the content permission stops after the in-flight RPC', C.log.reads === 1, C.log.reads);

  console.log('\n=== TEAMIM: ' + (fail ? 'FAIL' : 'PASS') + ' (' + pass + ' passed, ' + fail + ' failed) ===');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
