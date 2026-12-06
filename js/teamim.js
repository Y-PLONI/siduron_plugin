/* teamim.js — הצגת פסוקי דזמרא עם טעמי המקרא.
 *
 * הפסוקים נשלפים מספריית אוצריא עצמה (library.getBookContent, הרשאה
 * library.content.read) ולא מוטמעים בתוסף. הספרים מפוענחים בהדרגה עד שנמצאו
 * הפסוקים הנדרשים, ורק הפסוקים האלה נשמרים במטמון באחסון
 * התוסף — כך שבפתיחות הבאות אין קריאות נוספות.
 *
 * ממשק:
 *   SiduronTeamim.setEnabled(bool)
 *   SiduronTeamim.isActive(nusach, service)  — האם יש מיפוי לשירות הזה
 *   SiduronTeamim.prefetch(nusach, service)  — Promise<boolean> (true = יש פסוקים שלא היו
 *                                              בעת הרינדור הקודם: נטענו מהספרייה, או מהמטמון
 *                                              השמור בפעם הראשונה בהפעלה — צריך לרנדר מחדש)
 *   SiduronTeamim.transform(nusach, service, segs) — מחזיר רשימת קטעים עם הטקסט המוחלף
 *
 * הטקסט נקרא עם rawDivineNames, כלומר שם ה' כפי שנשמר (יְהֹוָה) ולא לפי הגדרת
 * התצוגה של אוצריא — כך הגדרת "תצוגת שם ה'" של התוסף (applyDivineName) חלה גם
 * על הפסוקים, והמטמון אינו תלוי בהגדרה שהייתה בזמן הקריאה.
 */
(function (global) {
  'use strict';

  // The mapping fingerprint invalidates stored verses when the requested text changes.
  // Source titles and rawDivineNames are part of this contract; the SDK does not
  // expose a source revision through the existing content permission.
  var CACHE_KEY = 'teamimCacheV3';
  // V2 held the same cleaned verses (rawDivineNames) as a flat object; its
  // entries are imported once, so upgrading does not re-read the books.
  var V2_CACHE_KEY = 'teamimCacheV2';
  // Keys of earlier cache formats, now orphaned — dropped once a V3 cache exists.
  var LEGACY_CACHE_KEYS = [V2_CACHE_KEY, 'teamimCacheV1', 'teamimCache'];
  var CHUNK = 5000;
  var MAX_CHUNKS = 600;              // רשת ביטחון מפני לולאה אינסופית
  var MAX_LINE = 65536, MAX_VERSE = 8192, MAX_CACHE = 1048576;

  var enabled = false, contentAllowed = true;
  var suspended = false, epoch = 0, revision = 0;
  var cache = Object.create(null);   // 'ספר|פרק|פסוק' -> טקסט מנוקה
  var cacheSize = 0, cacheDirty = false;
  var saving = false, queuedSaveToken = null;
  var cachePromise = null, cacheReady = false;
  var legacyRemoved = false;
  // complete | partial | failed | denied. Only 'complete' is persisted: a
  // partial book (verses missing at EOF) is not rescanned in this session, but
  // the next session tries again, e.g. after the library itself was updated.
  var bookState = Object.create(null);
  var cursors = Object.create(null); // bounded streaming state, retained across cancellation
  var inflight = Object.create(null);
  var work = Promise.resolve();
  var mapping = null;
  var transformed = new WeakMap();

  function current(token) { return enabled && !suspended && token === epoch; }
  function cancel() { epoch++; }

  function remember(k, value) {
    if (!value || value.length > MAX_VERSE) return false;
    var old = cache[k] || '';
    if (old === value || cacheSize - old.length + value.length > MAX_CACHE) return false;
    cacheSize += value.length - old.length;
    cache[k] = value;
    cacheDirty = true;
    revision++;
    return true;
  }

  /* ───── Otzaria helpers ───── */
  function hasOtzaria() { return typeof global.Otzaria !== 'undefined' && global.Otzaria.call; }
  async function call(method, params) {
    if (!hasOtzaria()) return null;
    try { var r = await global.Otzaria.call(method, params || {}); return r && r.success ? r.data : null; }
    catch (e) { return null; }
  }

  // מחזיר true רק בטעינה הראשונה, כשבאחסון היו פסוקים — הרינדור הראשון של
  // התפילה קדם לה ולכן הוצג בלי טעמים.
  function parseStored(v) {
    if (typeof v === 'string') {
      try { v = v.length <= MAX_CACHE * 2 ? JSON.parse(v) : null; } catch (e) { v = null; }
    }
    return v && typeof v === 'object' ? v : null;
  }
  // Copy allowlisted verses only (never arbitrary keys supplied by storage).
  // Returns { changed, valid }.
  function importVerses(verses, info) {
    var changed = false, valid = true;
    Object.keys(info.wanted).forEach(function (k) {
      if (!Object.prototype.hasOwnProperty.call(verses, k)) return;
      var value = verses[k];
      if (typeof value !== 'string' || !value || value.length > MAX_VERSE) valid = false;
      else if (remember(k, value)) changed = true;
    });
    return { changed: changed, valid: valid };
  }
  function loadCache(token) {
    if (cacheReady) return Promise.resolve(false);
    if (cachePromise) return cachePromise;
    if (!current(token)) return Promise.resolve(false);
    cachePromise = (async function () {
      var v = parseStored(await call('storage.get', { key: CACHE_KEY }));
      var info = mappingInfo(), changed = false, wasDirty = cacheDirty, migrated = false;
      var hasV3 = !!(v && v.version === 3 && v.map === info.id && v.verses && typeof v.verses === 'object');
      if (hasV3) {
        changed = importVerses(v.verses, info).changed;
        Object.keys(info.books).forEach(function (b) {
          if (v.books && v.books[b] === 'complete' && info.books[b].every(function (k) { return !!cache[k]; })) {
            bookState[b] = 'complete';
          }
        });
      } else {
        // No current cache yet: carry over the verses of the previous format.
        var old = parseStored(await call('storage.get', { key: V2_CACHE_KEY }));
        if (old && !old.version) {
          var r = importVerses(old, info);
          changed = r.changed; migrated = r.changed;
        }
      }
      cacheDirty = wasDirty || migrated;     // reading valid storage is not a write; a migration is
      cacheReady = true;
      if (hasV3 && current(token)) removeLegacyCaches();
      else if (migrated && current(token)) saveCache();
      return changed;
    })();
    return cachePromise;
  }
  // Fire-and-forget storage.remove of the orphaned keys; any failure (no such key,
  // host not ready, an older host) is swallowed — the data is just dead weight.
  function removeLegacyCaches() {
    if (!hasOtzaria() || suspended || !enabled || legacyRemoved) return;
    legacyRemoved = true;
    LEGACY_CACHE_KEYS.forEach(function (k) {
      try {
        var p = global.Otzaria.call('storage.remove', { key: k });
        if (p && p.then) p.then(null, function () {});
      } catch (e) { /* ignore */ }
    });
  }
  // Fire-and-forget; never an unhandled rejection (the SDK rejects every call
  // before plugin.boot). A failure only costs a re-read of the books next time.
  function saveCache() {
    if (!hasOtzaria() || !enabled || suspended || !cacheDirty) return;
    // An older partial snapshot must never finish after a newer complete one.
    // Keep at most one write in flight and coalesce intervening changes into
    // one latest snapshot, only while its requesting view is still active.
    if (saving) { queuedSaveToken = epoch; return; }
    var states = Object.create(null), snapshot = Object.create(null);
    Object.keys(cache).forEach(function (k) { snapshot[k] = cache[k]; });
    Object.keys(bookState).forEach(function (b) {
      if (bookState[b] === 'complete') states[b] = 'complete';
    });
    cacheDirty = false;
    saving = true;
    function finish(ok) {
      saving = false;
      if (!ok) cacheDirty = true;
      else removeLegacyCaches();             // the V3 cache now exists: older formats are dead weight
      var token = queuedSaveToken;
      queuedSaveToken = null;
      if (token !== null && current(token)) saveCache();
    }
    try {
      Promise.resolve(global.Otzaria.call('storage.set', {
        key: CACHE_KEY, value: { version: 3, map: mappingInfo().id, verses: snapshot, books: states }
      })).then(function (r) { finish(!!r && r.success !== false); }, function () { finish(false); });
    } catch (e) { finish(false); }
  }

  /* ───── מספרים עבריים (גימטריה) ───── */
  var GEM = { 'א': 1, 'ב': 2, 'ג': 3, 'ד': 4, 'ה': 5, 'ו': 6, 'ז': 7, 'ח': 8, 'ט': 9, 'י': 10, 'כ': 20, 'ך': 20,
    'ל': 30, 'מ': 40, 'ם': 40, 'נ': 50, 'ן': 50, 'ס': 60, 'ע': 70, 'פ': 80, 'ף': 80, 'צ': 90, 'ץ': 90,
    'ק': 100, 'ר': 200, 'ש': 300, 'ת': 400 };
  function gematria(s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) { var v = GEM[s.charAt(i)]; if (v) n += v; }
    return n;
  }

  /* ───── ניקוי שורת פסוק מהמרקאפ של ספריית אוצריא ───── */
  function cleanVerse(raw) {
    var s = String(raw);
    s = s.replace(/^\s*\(([א-ת"'׳״]{1,5})\)\s*/, '');                       // (א)
    s = s.replace(/<span class="mam-spi-[a-z]+">[\s\S]*?<\/span>/g, '');      // {פ} {ס}
    s = s.replace(/<br\s*\/?>/gi, '');
    // כתיב וקרי: משאירים את הקרי בלבד
    s = s.replace(/<span class="mam-kq">\s*<span class="mam-kq-k">[\s\S]*?<\/span>\s*<span class="mam-kq-q">\[?([\s\S]*?)\]?<\/span>\s*<\/span>/g, '$1');
    s = s.replace(/&thinsp;/g, ' ').replace(/&nbsp;/g, ' ');
    s = s.replace(/<[^>]+>/g, '');                                            // כל תג שנותר (maqaf, small, b...)
    s = s.replace(/\s*׀\s*/g, ' ׀ ');
    s = s.replace(/׃/g, ':');
    s = s.replace(/\s+/g, ' ').trim();
    return s;
  }

  /* ───── פענוח טקסט ספר → פרקים ופסוקים ───── */
  var CH_RE = /^\s*(?:<h2[^>]*>)?\s*פרק\s+([א-ת"'׳״]+)\s*(?:<\/h2>)?\s*$/;
  function parseLine(title, line, wanted, cursor) {
    var m = CH_RE.exec(line);
    if (m) { cursor.chapter = gematria(m[1]); cursor.ord = 0; return 0; }
    if (!cursor.chapter || /^\s*<h\d/.test(line) || !line.trim()) return 0;
    cursor.ord++;
    var vm = /^\s*\(([א-ת"'׳״]{1,5})\)/.exec(line);
    var verse = vm ? gematria(vm[1]) : cursor.ord;
    var ck = title + '|' + cursor.chapter + '|' + verse;
    // Most verses in a book are not used. Avoid HTML, ketiv/qere and whitespace
    // cleaning altogether for those lines.
    if (wanted && !wanted[ck]) return 0;
    var cleaned = cleanVerse(line);
    if (!cleaned || cleaned.length > MAX_VERSE) return 0;
    remember(ck, cleaned);
    return 1;
  }
  function parseBook(title, text, wanted) {
    var lines = text.split(/\r?\n/);
    var cursor = { chapter: 0, ord: 0 }, count = 0;
    for (var i = 0; i < lines.length; i++) {
      count += parseLine(title, lines[i], wanted, cursor);
    }
    return count;
  }

  function complete(keys) { return keys.every(function (k) { return !!cache[k]; }); }

  /* Consume one RPC at a time. Only the unfinished line survives an RPC, and
   * the cursor can resume after suspend without re-reading the book's prefix. */
  async function readVerses(title, token) {
    var info = mappingInfo(), keys = info.books[title], wanted = info.wanted;
    var c = cursors[title] || (cursors[title] = { chapter: 0, ord: 0, pending: '', offset: 0, chunks: 0 });
    while (c.chunks < MAX_CHUNKS) {
      if (complete(keys)) { delete cursors[title]; return 'complete'; }
      if (!current(token) || !contentAllowed) return 'cancelled';
      // `bookId` is the book's title, as the host resolves it. The sturdier
      // `bookUid` ('id:N' / 'path:…') would have to come from library.listBooks /
      // library.findBook, which needs the extra `library.books.read` permission —
      // not requested, to keep this plugin's permission list short.
      var response;
      try {
        response = hasOtzaria() && await global.Otzaria.call('library.getBookContent', {
          bookId: title, offset: c.offset, limit: CHUNK, rawDivineNames: true
        });
      } catch (e) { response = { success: false, error: String(e && e.message || e) }; }
      if (!response || !response.success) {
        delete cursors[title];
        return /permission|denied/i.test(String(response && JSON.stringify(response.error))) ? 'denied' : 'failed';
      }
      var chunk = response.data;
      if (chunk && typeof chunk === 'object') {
        chunk = typeof chunk.content === 'string' ? chunk.content : chunk.text;
      }
      if (typeof chunk !== 'string') { delete cursors[title]; return 'failed'; }
      var eof = chunk.length < CHUNK;
      c.offset += chunk.length;                // UTF-16 units, exactly as requested by the SDK
      c.chunks++;
      var buffer = c.pending + chunk, from = 0, end;
      while ((end = buffer.indexOf('\n', from)) >= 0) {
        if (end - from > MAX_LINE) { delete cursors[title]; return 'failed'; }
        var matched = parseLine(title, buffer.slice(from, end).replace(/\r$/, ''), wanted, c);
        from = end + 1;
        if (matched && complete(keys)) { delete cursors[title]; return 'complete'; }
      }
      c.pending = buffer.slice(from);
      if (c.pending.length > MAX_LINE) { delete cursors[title]; return 'failed'; }
      if (eof) {
        if (c.pending) parseLine(title, c.pending.replace(/\r$/, ''), wanted, c);
        delete cursors[title];
        if (complete(keys)) return 'complete';
        // Some verses found: usable but incomplete. None at all: the book (or
        // its structure) is not what the mapping expects — a real failure.
        return keys.some(function (k) { return !!cache[k]; }) ? 'partial' : 'failed';
      }
    }
    delete cursors[title];
    return 'failed';                         // limit reached is not a successful EOF
  }

  /* ───── מיפוי: רשימת הפסוקים הנדרשת ───── */
  var REF_RE = /^(.+?)\s+(\d+):(\d+)(?:-(\d+))?$/;
  function expandRef(ref) {
    var m = REF_RE.exec(ref);
    if (!m) return [];
    var out = [], from = +m[3], to = m[4] ? +m[4] : from;
    for (var v = from; v <= to; v++) out.push({ book: m[1], chapter: +m[2], verse: v });
    return out;
  }
  function entriesFor(nusach, service) {
    var map = global.SIDURON_TEAMIM_MAP;
    return (map && map[nusach] && map[nusach][service]) || [];
  }
  function neededVerses(entries) {
    var list = [];
    entries.forEach(function (e) {
      e.lines.forEach(function (line) {
        line.forEach(function (it) { if (it.r) list = list.concat(expandRef(it.r)); });
      });
    });
    return list;
  }
  function key(v) { return v.book + '|' + v.chapter + '|' + v.verse; }

  // Compiled once from our small, immutable mapping. No repeated reference
  // expansion on every render, spinner query or prefetch.
  function mappingInfo() {
    if (mapping) return mapping;
    var map = global.SIDURON_TEAMIM_MAP || {}, raw = JSON.stringify(map), hash = 2166136261;
    for (var i = 0; i < raw.length; i++) { hash ^= raw.charCodeAt(i); hash = Math.imul(hash, 16777619); }
    var wanted = Object.create(null), books = Object.create(null), services = Object.create(null);
    Object.keys(map).forEach(function (nusach) {
      if (nusach === 'regions') return;
      Object.keys(map[nusach]).forEach(function (service) {
        var refs = neededVerses(entriesFor(nusach, service)), unique = Object.create(null), keys = [];
        refs.forEach(function (v) {
          var k = key(v);
          if (!unique[k]) { unique[k] = true; keys.push(k); }
          if (!wanted[k]) { wanted[k] = true; (books[v.book] || (books[v.book] = [])).push(k); }
        });
        services[nusach + '/' + service] = keys;
      });
    });
    mapping = { id: (hash >>> 0).toString(16), wanted: wanted, books: books, services: services };
    return mapping;
  }

  /* ───── API ───── */
  function stripMarks(s) { return String(s || '').replace(/\u05BE/g, ' ').replace(/[\u0591-\u05C7]/g, '').replace(/\s+/g, ' ').trim(); }

  function prefetch(nusach, service) {
    if (!enabled || suspended) return Promise.resolve(false);
    var entries = entriesFor(nusach, service);
    if (!entries.length) return Promise.resolve(false);
    var k = nusach + '/' + service, token = epoch, before = revision;
    if (inflight[k] && inflight[k].token === token) return inflight[k].promise;
    var record = { token: token, promise: null };
    // A new view can request the same book while an old RPC is completing.
    // Serialize those jobs, but let obsolete queued jobs finish without I/O.
    record.promise = work.then(async function () {
      try {
        if (!current(token)) return false;
        await loadCache(token);
        if (!current(token)) return revision !== before;
        var info = mappingInfo(), books = [];
        (info.services[k] || []).forEach(function (ck) {
          var b = ck.split('|')[0];
          if (!cache[ck] && books.indexOf(b) < 0) books.push(b);
        });
        for (var i = 0; i < books.length; i++) {
          if (!current(token) || !contentAllowed) break;
          var b = books[i];
          // EOF with missing verses is a known partial result, not a reason to
          // rescan the entire book after the next render. Retry is explicit.
          if (bookState[b]) continue;
          var state = await readVerses(b, token);
          if (state !== 'cancelled' && current(token)) { bookState[b] = state; cacheDirty = true; }
        }
        if (current(token)) saveCache();
        return revision !== before;
      } finally { if (inflight[k] === record) delete inflight[k]; }
    });
    work = record.promise.catch(function () {});
    inflight[k] = record;
    return record.promise;
  }

  // האם טעינה של השירות הזה עדיין רצה ויש בה מה להמתין לו (המטמון עוד לא נקרא, או
  // שחסרים פסוקים) — לחיווי "טוען טעמים…".
  function isLoading(nusach, service) {
    var record = inflight[nusach + '/' + service];
    if (!enabled || suspended || !record || record.token !== epoch) return false;
    if (!cacheReady) return true;
    if (!contentAllowed) return false;
    return (mappingInfo().services[nusach + '/' + service] || []).some(function (k) { return !cache[k]; });
  }

  // פסוקי הקטע מתוך המטמון; null אם חסר פסוק כלשהו (אז נשאר הטקסט המקורי).
  function buildLines(entry, originalText) {
    // פיצול למשפטים אחרי ':' או '.' — בלי lookbehind, שאינו נתמך ב-WebKit ישן
    // (שגיאת תחביר שם הייתה מונעת את טעינת הקובץ כולו).
    var origSentences = String(originalText).split(/\n+/).join(' ').replace(/([:.])\s+/g, '$1\n').split('\n');
    var out = [];
    for (var li = 0; li < entry.lines.length; li++) {
      var parts = [];
      var line = entry.lines[li];
      for (var ii = 0; ii < line.length; ii++) {
        var it = line[ii];
        if (it.r) {
          var vs = expandRef(it.r);
          if (!vs.length) return null;
          for (var vi = 0; vi < vs.length; vi++) {
            var t = cache[key(vs[vi])];
            if (!t) return null;
            parts.push(t);
          }
        } else if (it.k) {
          var found = null;
          for (var si = 0; si < origSentences.length; si++) {
            if (stripMarks(origSentences[si]).indexOf(it.k) === 0) { found = origSentences[si]; break; }
          }
          if (found == null) return null;
          parts.push(found);
        }
      }
      out.push(parts.join(' '));
    }
    return out.join('\n');
  }

  // ההחלפה חלה רק בתוך אזור פסוקי דזמרא (בין הכותרות), כדי שלא תיגע בקטעים
  // זהים במקומות אחרים בתפילה (למשל "אשרי" שבסוף שחרית).
  function transform(nusach, service, segs) {
    if (!enabled) return segs;
    var entries = entriesFor(nusach, service);
    if (!entries.length) return segs;
    var cached = transformed.get(segs), serviceKey = nusach + '/' + service;
    if (cached && cached.revision === revision && cached.key === serviceKey) return cached.value;
    var region = ((global.SIDURON_TEAMIM_MAP || {}).regions || {})[nusach + '/' + service];
    var inRegion = !region;
    var hasLn = entries.some(function (e) { return !!e.ln; });
    var anyChanged = false;
    var result = segs.map(function (s) {
      if (region && s.kind === 'header') {
        var h = stripMarks(s.text);
        if (h.indexOf(region.from) === 0) inRegion = true;
        else if (h.indexOf(region.to) === 0) inRegion = false;
      }
      if (!inRegion || s.kind !== 'text' || !s.text) return s;
      var plain = stripMarks(s.text);
      // 1) החלפת הקטע כולו (m = תחילת הקטע)
      for (var i = 0; i < entries.length; i++) {
        if (entries[i].m && plain.indexOf(entries[i].m) === 0) {
          var txt = buildLines(entries[i], s.text);
          if (txt == null || txt === s.text) return s;
          var copy = {}; for (var p in s) copy[p] = s[p];
          copy.text = txt;
          anyChanged = true;
          return copy;
        }
      }
      // 2) החלפת שורה אחת בתוך קטע (ln = תחילת השורה), למשל "הודו" שבתוך קטע ברוך שאמר
      if (!hasLn) return s;
      var lines = String(s.text).split('\n'), changed = false;
      for (var li = 0; li < lines.length; li++) {
        var lp = stripMarks(lines[li]);
        for (var ei = 0; ei < entries.length; ei++) {
          if (entries[ei].ln && lp.indexOf(entries[ei].ln) === 0) {
            var rep = buildLines(entries[ei], lines[li]);
            if (rep != null && rep !== lines[li]) { lines[li] = rep; changed = true; }
            break;
          }
        }
      }
      if (!changed) return s;
      var copy2 = {}; for (var q in s) copy2[q] = s[q];
      copy2.text = lines.join('\n');
      anyChanged = true;
      return copy2;
    });
    if (!anyChanged) result = segs;
    transformed.set(segs, { key: serviceKey, revision: revision, value: result });
    return result;
  }

  global.SiduronTeamim = {
    setEnabled: function (v) { v = !!v; if (enabled !== v) { enabled = v; cancel(); } },
    // Revocation stops the next library RPC without discarding valid verses
    // already stored locally or changing the user's display preference.
    setContentPermission: function (v) { v = !!v; if (contentAllowed !== v) { contentAllowed = v; cancel(); } },
    setSuspended: function (v) { v = !!v; if (suspended !== v) { suspended = v; if (v) cancel(); } },
    cancel: cancel,
    version: function () { return revision; },
    isEnabled: function () { return enabled; },
    // Books that yielded no verses (read error, permission, unexpected text).
    // A partial book still supplies most passages, so it is not reported.
    failedBooks: function () {
      return Object.keys(bookState).filter(function (b) { return bookState[b] === 'failed' || bookState[b] === 'denied'; });
    },
    retry: function () {
      cancel();
      Object.keys(bookState).forEach(function (b) { if (bookState[b] !== 'complete') delete bookState[b]; });
      cursors = Object.create(null);
    },
    isActive: function (nusach, service) { return entriesFor(nusach, service).length > 0; },
    prefetch: prefetch,
    isLoading: isLoading,
    transform: transform,
    // לבדיקות
    _cleanVerse: cleanVerse, _parseBook: parseBook, _cache: function () { return cache; },
    _reset: function () {
      cancel(); cache = Object.create(null); cacheSize = 0; cacheDirty = false;
      revision++; cacheReady = true; cachePromise = null; bookState = Object.create(null);
      cursors = Object.create(null); inflight = Object.create(null); transformed = new WeakMap();
    }
  };
})(typeof window !== 'undefined' ? window : this);
