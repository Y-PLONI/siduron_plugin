/* app.js — Siduron v2 orchestration.
 *
 * Wires the Otzaria SDK to the flag engine (calendar.js) → assembler
 * (assembler.js) → renderer (render.js), and drives the UI: service tabs,
 * the halachic header with flag badges, the profile/settings panel, the
 * zmanim panel, jump-to-section, font size, and divine-name display.
 *
 * The Hebrew date comes from Otzaria's selected date; all halachic flags
 * (omer, parsha, tal/geshem, yaaleh-veyavo, …) are computed locally with
 * @hebcal/core, since the SDK does not expose them.
 */
(function () {
  'use strict';

  var STATE = {
    nusach: 'edot_mizrach',     // edot_mizrach | sfard | ashkenaz
    emVersion: 'tfilon',        // עדות המזרח, תפילות החול: tfilon (תפילון) | smart (הסידור החכם)
    gender: 'male',             // male | female
    isInIsrael: true,           // derived from the city chosen in Otzaria (not a manual toggle)
    city: null,                 // selected city name (from Otzaria's calendar), or null
    country: null,              // its country (Hebrew), or null
    withMinyan: true,
    teamim: false,              // פסוקי דזמרא עם טעמי המקרא (אשכנז)
    purimDate: 'fourteenth',    // fourteenth | fifteenth | both
    divineName: 'yy',           // source | hashem | yy | yedovid (see applyDivineName)
    fontSize: 22,
    fontFamily: '',             // '' = follow Otzaria's font; else a specific family
    textWidth: '760',           // content max-width in px, or 'full'
    themeFont: '',              // Otzaria's typography.fontFamily (captured from theme)
    themeFontSize: 0,           // Otzaria's typography.fontSize — seeds the size on first run only
    platform: '',               // host OS (from plugin.boot): windows|linux|macos|android|ios
    pluginVersion: '',          // from plugin.boot (payload.plugin.version) — for the report
    appVersion: '',             // Otzaria's version (payload.app.version) — for the report
    permissions: null,          // granted permissions (from plugin.boot), or null when unknown
    service: null,              // current service id
    extra: null,                // current extra id (within the תוספות view)
    date: null,                 // JS Date — the halachic day being shown (today, rolled over at שקיעה, unless customDate)
    customDate: null,           // 'YYYY-MM-DD' the user picked in the plugin; null = always today. Never persisted.
    liveCivil: '',              // civil day (toDateString) the "today" state was computed for
    liveSunset: null,           // today's שקיעה (minutes) used for that computation
    dayFlags: null,
    times: null,                // Otzaria's getDailyTimes for that day
    timesStatus: 'unloaded',   // unloaded | available | unavailable (null is a known result)
    dayAdvanced: false,         // the day already rolled over at שקיעה (or it is the small hours before עלות השחר)
    maarivDate: null,           // the day whose entering night ערבית belongs to
    maarivFlags: null,
    nav: [],
  };

  var SERVICES = [
    { id: 'shacharit', he: 'שחרית', template: function (n) { return 'shacharit_' + n; } },
    { id: 'mincha', he: 'מנחה', template: function () { return 'mincha'; } },
    { id: 'maariv', he: 'מעריב', template: function (n) { return 'maariv_' + n; } },
    { id: 'omer', he: 'ספירת העומר', template: function (n) { return 'sefirat_haomer_' + n; },
      showIf: function () { var f = STATE.maarivFlags || STATE.dayFlags; return !!f && f.omerDay != null; } },
    { id: 'slichot', he: 'סליחות',
      showIf: function () { var S = window.SiduronServices; return !!(S && STATE.dayFlags && S.hasSlichot(STATE.nusach, STATE.dayFlags)); } },
    { id: 'extras', he: 'תוספות', extras: true },
  ];

  // App service id → Tfilon (weekday) service key (js/services.js). Services not
  // listed here (e.g. omer) fall through to the smart-siddur assembler.
  var SERVICE_TO_TFILON = { shacharit: 'shacharit', mincha: 'mincha', maariv: 'arvit' };

  // Which SIDURON_SHABBAT service to show, given the flags the service is
  // rendered against (see flagsForService — ערבית gets the flags of the day its
  // night enters, so the test is simply "is that day שבת"):
  //   • מעריב → the Shabbat night service (קבלת שבת + ערבית) when the entering
  //     day is שבת. On מוצאי שבת the entering day is Sunday → null → weekday
  //     Tfilon, which adds אתה חוננתנו/הבדלה via the motzaei_shabbat flag.
  //   • שחרית / מנחה → the Shabbat service on שבת itself.
  // Returns null when the service isn't a Shabbat one (→ weekday Tfilon).
  function shabbatServiceKey(serviceId, dayFlags) {
    var flags = (dayFlags && dayFlags.flags) || [];
    var isShabbat = flags.indexOf('shabbat') >= 0;
    if (serviceId === 'maariv') return isShabbat ? 'maariv' : null;
    if (serviceId === 'shacharit') return isShabbat ? 'shacharit' : null;
    if (serviceId === 'mincha') return isShabbat ? 'mincha' : null;
    return null;
  }

  // Full Yom-Tov of the שלש רגלים (festival amidah + musaf + hallel). NOT חול
  // המועד (weekday amidah + insertions) and NOT ראש השנה/יום כיפור (separate
  // machzorim). חוה"מ סוכות also carries the `sukkot` flag, so exclude when a
  // chol-hamoed flag is set. Takes precedence over Shabbat — the festival amidah
  // already folds in the בשבת rubrics for a festival that falls on Shabbat.
  function yomtovServiceKey(serviceId, dayFlags) {
    var f = (dayFlags && dayFlags.flags) || [];
    function has(x) { return f.indexOf(x) >= 0; }
    var cholHamoed = has('chol_hamoed_pesach') || has('chol_hamoed_sukkot');
    var fullYT = (has('pesach') || has('shavuot') || has('sukkot') ||
                  has('shemini_atzeret') || has('simchat_torah')) && !cholHamoed;
    if (!fullYT) return null;
    if (serviceId === 'shacharit' || serviceId === 'mincha' || serviceId === 'maariv') return serviceId;
    return null;
  }

  var NUSACHIM = [
    { id: 'edot_mizrach', he: 'עדות המזרח' },
    { id: 'sfard', he: 'ספרד' },
    { id: 'ashkenaz', he: 'אשכנז' },
  ];
  // Two versions of the עדות המזרח weekday services (שחרית/מנחה/מעריב): the
  // Tfilon corpus (data/chunks/weekday, the default) or the smart-siddur
  // templates assembled by js/assembler.js (data/chunks/fallback). שבת and יום
  // טוב come from the Otzaria library in both, so they are not affected.
  var EM_VERSIONS = [['tfilon', 'תפילון'], ['smart', 'הסידור החכם']];

  // Flag → badge {label, cls}. Only "display-worthy" flags surface.
  var FLAG_BADGES = {
    shabbat: ['שבת', 'b-blue'], rosh_chodesh: ['ראש חודש', 'b-blue'],
    chanukah: ['חנוכה', 'b-amber'], purim: ['פורים', 'b-amber'],
    pesach: ['פסח', 'b-green'], chol_hamoed_pesach: ['חול המועד פסח', 'b-green'],
    sukkot: ['סוכות', 'b-green'], chol_hamoed_sukkot: ['חול המועד סוכות', 'b-green'],
    hoshana_raba: ['הושענא רבה', 'b-green'], shemini_atzeret: ['שמיני עצרת', 'b-green'],
    simchat_torah: ['שמחת תורה', 'b-green'], shavuot: ['שבועות', 'b-green'],
    rosh_hashanah: ['ראש השנה', 'b-purple'], yom_kippur: ['יום כיפור', 'b-purple'],
    aseret_yemei_teshuva: ['עשי״ת', 'b-purple'], fast_day: ['תענית', 'b-red'],
    tisha_beav: ['תשעה באב', 'b-red'], omer_period: ['ספירת העומר', 'b-teal'],
    tu_bishvat: ['ט״ו בשבט', 'b-green'], lag_baomer: ['ל״ג בעומר', 'b-amber'],
    isru_chag: ['אסרו חג', 'b-green'], pesach_sheni: ['פסח שני', 'b-green'],
    tu_bav: ['ט״ו באב', 'b-green'], yom_kippur_katan: ['יום כיפור קטן', 'b-purple'],
  };
  // Order badges appear in.
  var BADGE_ORDER = ['shabbat', 'rosh_hashanah', 'yom_kippur', 'aseret_yemei_teshuva',
    'pesach', 'chol_hamoed_pesach', 'shavuot', 'sukkot', 'chol_hamoed_sukkot',
    'hoshana_raba', 'shemini_atzeret', 'simchat_torah', 'rosh_chodesh', 'chanukah',
    'purim', 'fast_day', 'tisha_beav', 'tu_bishvat', 'lag_baomer', 'tu_bav',
    'pesach_sheni', 'isru_chag', 'yom_kippur_katan', 'omer_period'];

  /* ────────────── Inline icons (currentColor, decorative — the button carries the name) ────────────── */
  function svgIcon(cls, inner) {
    return '<svg class="icon ' + cls + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + inner + '</svg>';
  }
  var ICON_CLOSE = svgIcon('icon-sm', '<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>');
  // Points to the start of the line: the back direction (mirrored in RTL by CSS).
  var ICON_BACK = svgIcon('icon-flip', '<polyline points="15 6 9 12 15 18"/>');

  // Put a loading/empty/error state (SiduronRender.stateHtml) into `el`; a [data-retry]
  // button in it runs onRetry.
  function showState(el, kind, title, opts, onRetry) {
    if (!el || liveSuspended) return;
    // A loading/error replacement is no longer the previously committed view.
    if (el.id === 'content') renderedViewKey = '';
    el.innerHTML = window.SiduronRender.stateHtml(kind, title, Object.assign({ retry: !!onRetry }, opts));
    var b = el.querySelector('[data-retry]');
    if (b && onRetry) b.onclick = onRetry;
  }

  /* ────────────── Otzaria SDK helpers ────────────── */
  function hasOtzaria() { return typeof window.Otzaria !== 'undefined' && window.Otzaria.call; }
  async function call(method, params) {
    if (!hasOtzaria() || liveSuspended) return null;
    try { var r = await window.Otzaria.call(method, params || {}); return r && r.success ? r.data : null; }
    catch (e) { return null; }
  }
  // Like call(), but keeps the host's error instead of swallowing it — for
  // actions whose failure the user must see. Resolves to { data } or { error }.
  async function callWithError(method, params) {
    try {
      var r = await window.Otzaria.call(method, params || {});
      return r && r.success ? { data: r.data } : { error: (r && r.error) || { message: 'unknown' } };
    } catch (e) { return { error: e }; }
  }
  // Flatten a host error ({ code, message }, a thrown Error or a string) into
  // one string the error-message mappers can pattern-match.
  function rpcErrorText(err) {
    return err && typeof err === 'object'
      ? [err.code, err.message].filter(Boolean).join(' ')
      : String(err || '');
  }
  async function storageGet(key) { var v = await call('storage.get', { key: key }); return v; }
  // Fire-and-forget, but never an unhandled rejection (the SDK rejects every call
  // before plugin.boot) — a failure is only logged, the setting stays in memory.
  var storedValues = Object.create(null), deferredWrites = Object.create(null);
  var storageWrites = Object.create(null);
  function storageSet(key, value) {
    if (!hasOtzaria()) return;
    var active = storageWrites[key];
    // One write per key may be in flight. Keep only the latest choice behind
    // it, so an older slow RPC can never overwrite a newer preference.
    if (active) {
      if (active.value === value) delete deferredWrites[key];
      else deferredWrites[key] = value;
      return;
    }
    if (storedValues[key] === value) { delete deferredWrites[key]; return; }
    deferredWrites[key] = value;
    flushStorageWrite(key);
  }
  // Not gated on suspension: this finishes a choice the reader already made, it
  // is not background work. The host does not evict a hidden tab while one of
  // its requests is still running (SDK README, "פינוי ושחזור"), so a value queued
  // behind a write that is in flight when the tab is hidden is written right after
  // it — instead of waiting for plugin.resumed, which never comes if the tab is
  // evicted meanwhile (the gap left open in #4).
  function flushStorageWrite(key) {
    if (storageWrites[key] || !hasOtzaria() ||
        !Object.prototype.hasOwnProperty.call(deferredWrites, key)) return;
    var value = deferredWrites[key];
    delete deferredWrites[key];
    if (storedValues[key] === value) return;
    storageWrites[key] = { value: value };
    function finish(ok, err) {
      delete storageWrites[key];
      if (ok) storedValues[key] = value;
      else {
        delete storedValues[key];
        console.warn('[siduron] storage.set(' + key + ') failed:', err);
      }
      flushStorageWrite(key);
    }
    try {
      Promise.resolve(window.Otzaria.call('storage.set', { key: key, value: value })).then(function (r) {
        finish(!r || r.success !== false, r && r.error);
      }, function (err) { finish(false, err); });
    } catch (e) { finish(false, e); }
  }

  /* ────────────── Restore state (plugin.setRestoreState) ────────────── */
  // The host may evict this tab's WebView after it has been hidden for a while and
  // reload the page on return; plugin.boot then carries the last state saved here
  // as payload.restore.state. Saved on every change of the open view (not only on
  // suspend): { schemaVersion: 1, service, extra, day }. `day` is the civil day it
  // was saved on — a restored view from a previous day is dropped, so the plugin
  // still opens on the prayer that fits the time of day. Never holds the picked
  // custom date (that choice is deliberately not persisted).
  var RESTORE_SCHEMA = 1;
  var restoredView = null;          // { service, extra } validated from plugin.boot, or null
  var lastRestoreSig = '';
  function saveRestoreState() {
    if (!hasOtzaria() || liveSuspended || !STATE.service) return;
    var state = { schemaVersion: RESTORE_SCHEMA, service: STATE.service,
      extra: STATE.service === 'extras' ? (STATE.extra || null) : null, day: localIso(new Date()) };
    var sig = JSON.stringify(state);
    if (sig === lastRestoreSig) return;
    lastRestoreSig = sig;
    call('plugin.setRestoreState', { state: state }).then(function (r) {
      if (r === null) lastRestoreSig = '';      // failed / host not ready — try again at the next change
    });
  }
  // Validate payload.restore.state; anything unexpected → null (a normal first open).
  function parseRestoreState(restore) {
    try {
      var st = restore && restore.state;
      if (!st || typeof st !== 'object' || st.schemaVersion !== RESTORE_SCHEMA) return null;
      if (typeof st.service !== 'string' || !serviceById(st.service)) return null;
      if (st.day !== localIso(new Date())) return null;
      var extra = null;
      if (st.service === 'extras' && typeof st.extra === 'string' && window.SiduronExtras) {
        var list = window.SiduronExtras.list();
        for (var i = 0; i < list.length; i++) if (list[i].id === st.extra) extra = st.extra;
      }
      return { service: st.service, extra: extra };
    } catch (e) { return null; }
  }

  /* ────────────── Theme ────────────── */
  // Every value from the host payload goes into a CSS custom property, so each
  // one is validated first: a malformed payload leaves the :root fallback in place.
  var COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
  var COLOR_PREFIX = '--color-';
  // theme.colorScheme roles → --color-<kebab-case>.
  var COLOR_ROLES = ['primary', 'onPrimary', 'primaryContainer', 'onPrimaryContainer',
    'secondary', 'onSecondary', 'secondaryContainer', 'onSecondaryContainer',
    'tertiary', 'onTertiary', 'tertiaryContainer', 'onTertiaryContainer',
    'surface', 'onSurface', 'onSurfaceVariant', 'surfaceContainerLowest', 'surfaceContainerLow',
    'surfaceContainer', 'surfaceContainerHigh', 'surfaceContainerHighest',
    'error', 'onError', 'errorContainer', 'onErrorContainer', 'outline', 'outlineVariant',
    'inverseSurface', 'onInverseSurface', 'inversePrimary', 'shadow', 'scrim'];
  // theme.surfaces → --surface-<kebab-case>.
  // A CSS font-family list: names, quotes, commas — nothing that could end the declaration.
  var UI_FONT_LIST_RE = /^[A-Za-z0-9 ,'._-]{1,300}$/;
  var UI_FONT_FALLBACK = "system-ui, 'Segoe UI', 'Noto Sans Hebrew', sans-serif";
  var SURFACE_KEYS = { reader: 'reader', panel: 'panel', card: 'card', topBar: 'top-bar' };
  var SPACING_KEYS = ['2xs', 'xs', 'sm', 'smd', 'md', 'lg', 'xl'];
  function kebab(k) { return k.replace(/[A-Z]/g, function (c) { return '-' + c.toLowerCase(); }); }
  function numIn(v, lo, hi) { return typeof v === 'number' && isFinite(v) && v >= lo && v <= hi; }
  function applyTheme(theme) {
    if (liveSuspended) { pendingTheme = theme; return; }
    if (!theme || !theme.colorScheme) return;
    var cs = theme.colorScheme, r = document.documentElement;
    function setColor(name, v) { if (typeof v === 'string' && COLOR_RE.test(v)) r.style.setProperty(name, v); }
    function setPx(name, v, lo, hi) { if (numIn(v, lo, hi)) r.style.setProperty(name, v + 'px'); }
    COLOR_ROLES.forEach(function (k) { setColor(COLOR_PREFIX + kebab(k), cs[k]); });
    // Optional since 0.9.99 — an older host omits these and the :root fallbacks stay.
    var sf = theme.surfaces;
    if (sf && typeof sf === 'object') {
      Object.keys(SURFACE_KEYS).forEach(function (k) { setColor('--surface-' + SURFACE_KEYS[k], sf[k]); });
    }
    setPx('--radius', theme.radius, 0, 32);
    var dn = theme.density;
    if (dn && typeof dn === 'object') {
      setPx('--field-h', dn.fieldHeight, 32, 64);
      setPx('--top-bar-height', dn.topBarHeight, 40, 80);
    }
    var sp = theme.spacing;
    if (sp && typeof sp === 'object') SPACING_KEYS.forEach(function (k) { setPx('--space-' + k, sp[k], 0, 64); });
    // Subtle / border / field-fill tints are derived in CSS (color-mix) from the roles above.
    document.body.classList.toggle('dark', theme.mode === 'dark');
    if (theme.typography) {
      var tp = theme.typography;
      // UI font (buttons, menus, fields — never the reading font): Otzaria's own
      // system stack (uiFont) when sent, else the plugin-facing uiFontFamily.
      // An older host sends neither and the :root stack stays.
      if (typeof tp.uiFont === 'string' && UI_FONT_LIST_RE.test(tp.uiFont)) r.style.setProperty('--font-ui', tp.uiFont);
      else if (typeof tp.uiFontFamily === 'string' && FONT_NAME_RE.test(tp.uiFontFamily)) {
        r.style.setProperty('--font-ui', "'" + tp.uiFontFamily + "', " + UI_FONT_FALLBACK);
      }
      if (numIn(tp.fontSize, 8, 72)) STATE.themeFontSize = Math.round(tp.fontSize);
      if (numIn(tp.lineHeight, 1, 3)) r.style.setProperty('--line-height', String(tp.lineHeight));
      // Remember Otzaria's chosen font so "default" follows the rest of the app.
      if (typeof tp.fontFamily === 'string' && FONT_NAME_RE.test(tp.fontFamily)) { STATE.themeFont = tp.fontFamily; applyFont(); }
    }
  }

  /* ────────────── Hebrew date / numerals ────────────── */
  function hebNum(n) {
    n = parseInt(n, 10); if (!n || n < 1) return '';
    var ones = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט'];
    var tens = ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ'];
    var huns = ['', 'ק', 'ר', 'ש', 'ת', 'תק', 'תר', 'תש', 'תת', 'תתק'];
    n = n % 1000; var s = huns[Math.floor(n / 100)]; n = n % 100;
    if (n === 15) s += 'טו'; else if (n === 16) s += 'טז';
    else s += tens[Math.floor(n / 10)] + ones[n % 10];
    return s;
  }
  function gershize(s) {
    if (!s) return ''; if (s.length === 1) return s + '׳';
    return s.slice(0, -1) + '״' + s.slice(-1);
  }

  /* ────────────── Divine-name display ────────────── */
  // Consonant skeleton of the Tetragrammaton, allowing nikud/te'amim (Unicode
  // Mn marks) between and after each letter — mirrors Otzaria's _holyName regex.
  var TETRA_RE = /י\p{Mn}*ה\p{Mn}*ו\p{Mn}*ה\p{Mn}*/gu;
  var MARK_RE = /\p{Mn}/u;          // a single combining (nikud/te'amim) mark
  var HEB_LETTER_RE = /[א-ת]/;
  // Otzaria's guard (_hasThreeContiguousHebrewLettersBeforeMatch): a skeleton
  // match is the Name only when it is NOT buried inside a longer word — i.e.
  // fewer than 3 contiguous Hebrew letters precede it (marks skipped). This
  // still lets 1–2 letter prefixes through (לה׳, כה׳, ובה׳) while sparing words
  // like "וַיַּגְבִּיהוּהוּ" where יהוה appears mid-word.
  function hasThreeLettersBefore(text, start) {
    var n = 0;
    for (var i = start - 1; i >= 0; i--) {
      var ch = text.charAt(i);
      if (MARK_RE.test(ch)) { continue; }          // skip nikud/te'amim
      if (HEB_LETTER_RE.test(ch)) { if (++n >= 3) { return true; } continue; }
      break;                                        // space/tag/punctuation → word boundary
    }
    return false;
  }
  // How the Name is displayed. Siddurim rarely print ה׳ — they print two yods
  // (יְיָ) or ידוד, vocalised — so those are offered too, and the vowels/te'amim
  // of the source are carried over letter by letter instead of being dropped:
  //   יְהֹוָה → יְיָ   (yod keeps the שוא, the second yod takes the ו's קמץ)
  //   יְהֹוָה → יְדֹוָד (each ה becomes ד, keeping its own marks)
  var DIVINE_NAMES = [
    ['yy', 'יְיָ'], ['yedovid', 'יְדֹוָד'], ['hashem', 'ה׳'], ['source', 'יהוה'],
  ];
  // Split a Tetragrammaton match into letter+marks groups.
  function letterGroups(m) { return m.match(/[א-ת]\p{Mn}*/gu) || []; }
  function marksOf(group) { return group ? group.slice(1) : ''; }
  function renderDivineName(m, mode) {
    var g = letterGroups(m);
    if (g.length < 4) return 'ה׳';            // defensive: unexpected shape
    if (mode === 'yedovid') return g[0] + 'ד' + marksOf(g[1]) + g[2] + 'ד' + marksOf(g[3]);
    if (mode === 'yy') return g[0] + 'י' + marksOf(g[2]);
    return 'ה׳';
  }
  // Much of the corpus (esp. the Shabbat texts from seforim.db) already writes the
  // Name abbreviated as a plain ה׳ / ה' instead of the full skeleton, which the
  // regex above never sees — so in every non-"source" mode it used to stay ה'.
  // Convert those too, but only when it is clearly the Name: not a number/letter
  // ("פרק ה'", "יום ה'", "אות ה'") and not part of a letter list ("ד' ה' ו'").
  var ABBR_RE = /(^|[^א-ת֑-ׇ])([ובלכמש]{0,2})ה([׳'])(?![א-ת])/g;
  var NOT_NAME_BEFORE = { 'פרק': 1, 'יום': 1, 'אות': 1, 'סימן': 1, 'סעיף': 1, 'שער': 1, 'חלק': 1,
    'פסוק': 1, 'מזמור': 1, 'דף': 1, 'עמוד': 1, 'מספר': 1, 'כרך': 1, 'הלכה': 1, 'אותיות': 1,
    // "ליל ה'" (ליל חמישי) וציטוטי מקרא "תהלים ה'", "שמות כד, ה'".
    'ליל': 1, 'לילות': 1, 'תהלים': 1, 'תהילים': 1, 'בראשית': 1, 'שמות': 1, 'ויקרא': 1, 'במדבר': 1,
    'דברים': 1, 'יהושע': 1, 'שופטים': 1, 'שמואל': 1, 'מלכים': 1, 'ישעיה': 1, 'ישעיהו': 1,
    'ירמיה': 1, 'ירמיהו': 1, 'יחזקאל': 1, 'יואל': 1, 'עמוס': 1, 'עובדיה': 1, 'יונה': 1,
    'מיכה': 1, 'נחום': 1, 'חבקוק': 1, 'צפניה': 1, 'זכריה': 1, 'מלאכי': 1, 'משלי': 1,
    'איוב': 1, 'איכה': 1, 'קהלת': 1, 'אסתר': 1, 'דניאל': 1, 'נחמיה': 1 };
  // "ה' בדים", "ה' פעמים" — a count of things, not the Name.
  var COUNT_NOUN_AFTER = /^\s*(?:בדים|בדי|פעמים|ימים|ימי|שנים|שעות|דקות|ספרים|חומשי|מינים|ברכות|פסוקים|קולות|הקפות|תעניות|עינויים|אצבעות|עולמות|דברים|אותיות|תיבות|גבורות|סעיפים|פרקים|מזמורים|הושענות|ערבות)(?![א-ת])/;
  var HEB_MONTH_AFTER = /^\s*ב(?:ניסן|אייר|איר|סיון|סיוון|תמוז|אב|אלול|תשרי|חשון|חשוון|מרחשון|כסלו|טבת|שבט|אדר)(?![א-ת])/;
  // Is `w` a Hebrew numeral written in letters ("כד", "קיט", "ה")? Non-increasing values.
  function isNumeralWord(w) {
    if (!w || w.length > 4) return false;
    var vals = { 'א': 1, 'ב': 2, 'ג': 3, 'ד': 4, 'ה': 5, 'ו': 6, 'ז': 7, 'ח': 8, 'ט': 9, 'י': 10,
      'כ': 20, 'ל': 30, 'מ': 40, 'נ': 50, 'ס': 60, 'ע': 70, 'פ': 80, 'צ': 90, 'ק': 100, 'ר': 200,
      'ש': 300, 'ת': 400 };
    var prev = 1e9;
    for (var i = 0; i < w.length; i++) {
      var v = vals[w.charAt(i)];
      if (!v || v > prev) return false;
      prev = v;
    }
    return true;
  }
  function isNotNameWord(w) {
    return !!(NOT_NAME_BEFORE[w] || NOT_NAME_BEFORE[w.replace(/^[ובלכמש]/, '')]);
  }
  function abbrIsNumeral(str, offset) {
    var before = str.slice(Math.max(0, offset - 40), offset).replace(/<[^>]*>/g, ' ');
    var after = str.slice(offset + 2, offset + 60).replace(/<[^>]*>/g, ' ').replace(/[֑-ׇ]/g, '');
    if (/[א-ת][׳']\s*$/.test(before)) return true;                  // "ד' ה'" — a letter list
    if (/\($/.test(before) && /^\s*\)/.test(after)) return true;    // "(ה')" — a bare letter in parens
    if (HEB_MONTH_AFTER.test(after)) return true;                   // "ה' באייר" — a date
    if (COUNT_NOUN_AFTER.test(after)) return true;                  // "ה' בדים" — five of something
    // Verse citation "שמות כד, ה'" / "תהלים קיט, ה'": [book/section] [numeral][,:] ה'
    var cm = /([א-ת֑-ׇ]+)\s+([א-ת֑-ׇ]{1,4})\s*[,:]\s*$/.exec(before);
    if (cm) {
      var book = cm[1].replace(/[֑-ׇ]/g, ''), num = cm[2].replace(/[֑-ׇ]/g, '');
      if (isNotNameWord(book) && isNumeralWord(num)) return true;
    }
    if (/\d\s*[,:]\s*$/.test(before)) return true;                  // "24, ה'"
    var m = /([א-ת֑-ׇ]+)\s*$/.exec(before);
    if (!m) return false;
    return isNotNameWord(m[1].replace(/[֑-ׇ]/g, ''));
  }
  function renderAbbrName(mode, pointed) {
    if (mode === 'yy') return pointed ? 'יְיָ' : 'יי';
    if (mode === 'yedovid') return pointed ? 'יְדֹוָד' : 'ידוד';
    return 'ה׳';
  }
  function applyDivineName(html) {
    var mode = STATE.divineName;
    if (mode === 'source' || !html) return html;
    html = html.replace(TETRA_RE, function (m, offset, str) {
      return hasThreeLettersBefore(str, offset) ? m : renderDivineName(m, mode);
    });
    return html.replace(ABBR_RE, function (m, pre, prefix, _ap, offset, str) {
      var at = offset + pre.length;
      if (abbrIsNumeral(str, at + prefix.length)) return m;
      // Vocalised surroundings → give the pointed form; unvocalised → plain letters.
      var ctx = str.slice(Math.max(0, offset - 14), offset + m.length + 14).replace(/<[^>]*>/g, '');
      return pre + prefix + renderAbbrName(mode, MARK_RE.test(ctx));
    });
  }
  // Plain-text variant for UI strings built outside the prayer HTML (nav list,
  // titles, extras menu).
  function divineText(s) { return applyDivineName(String(s == null ? '' : s)); }

  /* ────────────── Location (from Otzaria's selected city) ────────────── */
  // We no longer ask the user "are you in Israel?" — we read the city they
  // picked in Otzaria's calendar (settings key 'key-selected-city') and derive
  // both the display label and ארץ-ישראל/חו״ל from it, mirroring the host's own
  // city→country table (data/locations.js). Falls back to Israel when unknown
  // (e.g. standalone preview, or a city missing from the table).
  var ISRAEL_COUNTRY = 'ארץ ישראל';
  // calendar.getCities (0.9.97) lists the cities the host's calendar knows with
  // their country and `inIsrael` — the host's own answer, so it can't drift from
  // data/locations.js (kept as the fallback). The list is static: fetched once.
  var hostCities = null;
  async function hostCityInfo(name) {
    if (!hostCities) {
      var list = await call('calendar.getCities');
      if (Array.isArray(list) && list.length) hostCities = list;
    }
    if (!hostCities) return null;
    for (var i = 0; i < hostCities.length; i++) {
      var c = hostCities[i];
      if (c && c.name === name && typeof c.inIsrael === 'boolean') return c;
    }
    return null;
  }
  async function readLocation(current) {
    var city = await call('settings.get', { key: 'key-selected-city' });
    if (!current()) return null;
    if (typeof city !== 'string' || !city) city = null;
    var info = city ? await hostCityInfo(city) : null;
    if (!current()) return null;
    if (info) return { city: city, country: typeof info.country === 'string' ? info.country : null,
      isInIsrael: info.inIsrael };
    var byCity = (window.SIDURON_LOCATIONS && window.SIDURON_LOCATIONS.byCity) || {};
    var country = city ? (byCity[city] || null) : null;
    return { city: city, country: country, isInIsrael: country ? country === ISRAEL_COUNTRY : true };
  }
  // Short, human label for the day-times strip, e.g. "בני ברק, ישראל".
  function locationLabel() {
    if (!STATE.city) return '';
    var country = STATE.country === ISRAEL_COUNTRY ? 'ישראל' : STATE.country;
    return country ? STATE.city + ', ' + country : STATE.city;
  }

  /* ────────────── Date + flags ────────────── */
  // The day shown is the HALACHIC day: it rolls over at שקיעה (refreshDate does
  // this itself from today's zmanim — Otzaria's calendar selection is ignored), so
  // from sunset on Thursday the day is already Friday. שחרית/מנחה of that day are the
  // coming morning and afternoon, which is exactly what we want — but ערבית is
  // said at the START of a halachic day, so the night we're standing in belongs
  // to the day the host already advanced to.
  //
  //   Thursday 20:00 → host says Friday → ערבית = ערבית of Friday (יום חול)
  //   Friday   20:00 → host says שבת    → ערבית = קבלת שבת + ערבית לשבת
  //   Saturday 20:00 → host says Sunday → ערבית = מוצאי שבת (אתה חוננתנו, הבדלה)
  //
  // Before שקיעה (and for a date the user picked in the calendar) the day has not
  // rolled over yet, so the *next* nightfall opens the following day — that is
  // how a printed siddur lists ערבית, and it keeps "מעריב" on Friday afternoon
  // showing קבלת שבת rather than the night that already passed.
  // Returns the date whose entering night ערבית belongs to.
  function maarivDateFor(hostDate, advanced) {
    var d = new Date(hostDate.getTime());
    if (!advanced) d.setDate(d.getDate() + 1);
    return d;
  }
  // Did the host's day already roll over at שקיעה? True when the reported day is
  // tomorrow *and* the wall clock is at/after sunset. `times` is the host's
  // getDailyTimes map (its שקיעה is for the reported day — a minute or two off
  // the current day's, hence the small tolerance).
  function hostDayAdvanced(hostDate, times, now) {
    var civilToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var host = new Date(hostDate.getFullYear(), hostDate.getMonth(), hostDate.getDate());
    var diffDays = Math.round((host - civilToday) / 86400000);
    // After midnight, before עלות השחר: the host's day rolled over at last evening's
    // שקיעה and the calendar date has since caught up (diff 0) — still the night.
    if (diffDays === 0) return nowMinutes(now) < alotMinutes(times);
    if (diffDays !== 1) return false;
    var sunset = minutesOfDay(times && (times.shkiah || times.sunset || times.seaLevelSunset));
    var nowM = now.getHours() * 60 + now.getMinutes();
    if (sunset == null) return nowM >= 17 * 60;      // no times → assume evening
    return nowM >= sunset - 5;
  }
  function nowMinutes(now) { return now.getHours() * 60 + now.getMinutes(); }
  // At/after שקיעה (same 5-minute tolerance as hostDayAdvanced; 17:00 when the
  // host gave no times).
  function pastSunset(now, sunsetMin) {
    return sunsetMin == null ? nowMinutes(now) >= 17 * 60 : nowMinutes(now) >= sunsetMin - 5;
  }
  // עלות השחר in minutes: the host's own time when present, else sunrise − 72
  // (the usual 72-minute approximation), else a flat 05:00 so the night/day
  // boundary still exists in a standalone preview without times.
  function alotMinutes(times) {
    var t = times || {};
    var a = minutesOfDay(t.alotHaShachar || t.alos72Zmanis || t.alos72Degrees || t.alotHashachar);
    if (a != null) return a;
    var sr = minutesOfDay(t.sunrise || t.netz || t.seaLevelSunrise);
    return sr != null ? Math.max(0, sr - 72) : 5 * 60;
  }
  function minutesOfDay(v) {
    if (!v) return null;
    var m = String(v).match(/(\d{1,2}):(\d{2})/);
    return m ? (+m[1] * 60 + +m[2]) : null;
  }

  // The plugin always works on TODAY (the system clock), never on the date that
  // happens to be selected in Otzaria's calendar. After שקיעה the halachic day is
  // tomorrow (see maarivDateFor). Another day is only shown when the user picks it
  // here (STATE.customDate) — and that choice is never saved, so reopening the
  // plugin always starts on today.
  function localIso(d) {
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function noonOf(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0); }
  function parseIso(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    return m ? new Date(+m[1], +m[2] - 1, +m[3], 12, 0, 0) : null;
  }
  function timesFor(d) { return call('calendar.getDailyTimes', { date: localIso(d) }); }

  // Keep one acquisition in flight and one request for the latest state. A burst
  // shares the same completion, and stale replies never partially update STATE.
  var refreshRevision = 0, refreshPending = false, refreshPromise = null, refreshAcquiring = false;
  var refreshView = false, refreshPickNow = false, refreshKeepScroll = true;
  function refreshDate() {
    refreshRevision++;
    refreshPending = true;
    if (liveSuspended) return Promise.resolve(null);
    if (!refreshPromise) {
      refreshPromise = Promise.resolve().then(drainRefresh).then(function (result) {
        refreshPromise = null;
        // A request may arrive in the microtask between the drain returning
        // and this completion. Keep it attached to the same waiting callers.
        if (refreshPending && !liveSuspended) return refreshDate();
        return result;
      }, function (err) { refreshPromise = null; throw err; });
    }
    return refreshPromise;
  }
  async function drainRefresh() {
    var committed = false;
    while (refreshPending && !liveSuspended) {
      refreshPending = false;
      refreshAcquiring = true;
      try { committed = await doRefreshDate(refreshRevision) || committed; }
      finally { refreshAcquiring = false; }
    }
    if (liveSuspended || !committed) return null;
    renderHeader();
    renderZmanim();
    if (refreshView) {
      var keep = refreshKeepScroll;
      if (refreshPickNow && !STATE.customDate) STATE.service = pickServiceByTime(STATE.times);
      refreshView = false; refreshPickNow = false; refreshKeepScroll = true;
      if (STATE.service) openService(STATE.service, keep);
      else renderTabs();
      buildSettings();
    }
    return STATE.dayFlags;
  }
  async function doRefreshDate(revision) {
    var requestedDate = STATE.customDate;
    function current() { return !liveSuspended && revision === refreshRevision && requestedDate === STATE.customDate; }
    var location = await readLocation(current);
    if (!location || !current()) return false;
    var now = new Date(), custom = parseIso(requestedDate), date, times, civil = '', sunset = null;
    if (custom) {
      date = custom;
      times = await timesFor(custom);
      if (!current()) return false;
    } else {
      var today = noonOf(now);
      var t0 = await timesFor(today);
      if (!current()) return false;
      date = today; times = t0; civil = now.toDateString();
      sunset = minutesOfDay(t0 && (t0.shkiah || t0.sunset || t0.seaLevelSunset));
      if (pastSunset(now, sunset)) {
        var tomorrow = new Date(today.getTime()); tomorrow.setDate(tomorrow.getDate() + 1);
        var t1 = await timesFor(tomorrow);
        if (!current()) return false;
        if (hostDayAdvanced(tomorrow, t1, now)) { date = tomorrow; times = t1; }
      }
    }
    STATE.city = location.city; STATE.country = location.country; STATE.isInIsrael = location.isInIsrael;
    STATE.date = date; STATE.times = times;
    STATE.timesStatus = times && typeof times === 'object' ? 'available' : 'unavailable';
    STATE.liveCivil = civil; STATE.liveSunset = sunset;
    setPrayerDays(now);
    return true;
  }

  // Pick (iso 'YYYY-MM-DD') or clear (null/'') a day other than today.
  function setCustomDate(iso) {
    var next = parseIso(iso) ? iso : null;
    if (STATE.customDate === next && (next || !liveStale(new Date()))) return refreshPromise || Promise.resolve(STATE.dayFlags);
    STATE.customDate = next;
    invalidateView();
    refreshView = true; refreshPickNow = !next; refreshKeepScroll = false;
    return refreshDate();
  }

  // Today moves on by itself: at midnight, at שקיעה (the halachic day becomes
  // tomorrow) and at עלות השחר (the small hours stop being "the night"). Checked
  // every minute and whenever the plugin comes back to the foreground.
  function liveStale(now) {
    if (STATE.customDate || !STATE.liveCivil || !STATE.date) return false;
    if (now.toDateString() !== STATE.liveCivil) return true;
    var showingTomorrow = STATE.date.toDateString() !== now.toDateString();
    if (pastSunset(now, STATE.liveSunset) !== showingTomorrow) return true;
    return STATE.dayAdvanced && !showingTomorrow && nowMinutes(now) >= alotMinutes(STATE.times);
  }
  var liveBusy = false;
  function liveTick() {
    if (liveSuspended || liveBusy || !liveStale(new Date())) return;
    liveBusy = true;
    refreshAndRerender().then(function () { liveBusy = false; }, function () { liveBusy = false; });
  }
  // The once-a-minute check that rolls the day over. Start/stop are idempotent
  // (the host may call them repeatedly): plugin.suspended stops the timer — the
  // plugin must not poll while its tab is hidden — and plugin.boot /
  // plugin.resumed start it again. `liveSuspended` keeps a late boot from
  // restarting it inside a suspension.
  var liveTimer = null, liveReady = false, liveSuspended = false;
  function startLive() {
    if (liveTimer !== null || !liveReady || liveSuspended) return;
    liveTimer = setInterval(liveTick, 60000);
  }
  function stopLive() {
    if (liveTimer !== null) { clearInterval(liveTimer); liveTimer = null; }
    liveBusy = false;
  }
  var lifecycleRevision = 0, pendingTheme = null, divineNameDirty = false;
  function onSuspended() {
    liveSuspended = true;
    lifecycleRevision++;
    stopLive();
    if (kivunTimer !== null) { clearTimeout(kivunTimer); kivunTimer = null; }
    kivunSeq++;
    if (refreshPromise) { refreshRevision++; refreshPending = true; }
    // Only work that suspension cancels (a pending chunk load or te'amim read)
    // needs a repaint on resume. A finished view stays exactly as it is, so
    // returning to the tab keeps the reader's selection and expanded sections.
    var interrupted = !!(pendingView || pendingTeamim);
    invalidateView();
    if (interrupted) viewDirty = true;
    var TZ = window.SiduronTeamim;
    if (TZ && TZ.setSuspended) TZ.setSuspended(true);
    // A preference that is still waiting is written now (see flushStorageWrite).
    Object.keys(deferredWrites).forEach(flushStorageWrite);
  }
  function onResumed() {
    liveSuspended = false;
    var TZ = window.SiduronTeamim;
    if (TZ && TZ.setSuspended) TZ.setSuspended(false);
    Object.keys(deferredWrites).forEach(flushStorageWrite);
    if (pendingTheme) { var theme = pendingTheme; pendingTheme = null; applyTheme(theme); }
    if (!liveReady) { boot(); return; }
    startLive();
    if (divineNameDirty) { divineNameDirty = false; onHostDivineNameChanged(); }
    if (refreshPending || liveStale(new Date())) refreshAndRerender();
    else if (viewDirty && STATE.service) { openService(STATE.service, true); buildSettings(); }
  }

  // Recompute the day flags for the header/day services and for ערבית.
  function setPrayerDays(now) {
    var ctx = userContext();
    STATE.dayFlags = window.SiduronCalendar.flagsFor(STATE.date, ctx);
    // A day the user picked by hand has no "now": the night is never advanced.
    STATE.dayAdvanced = STATE.customDate ? false : hostDayAdvanced(STATE.date, STATE.times, now || new Date());
    STATE.maarivDate = maarivDateFor(STATE.date, STATE.dayAdvanced);
    STATE.maarivFlags = STATE.dayAdvanced
      ? STATE.dayFlags
      : window.SiduronCalendar.flagsFor(STATE.maarivDate, ctx);
  }

  // Flags a given service is rendered against: ערבית follows the night it enters.
  function flagsForService(serviceId) {
    return (serviceId === 'maariv' || serviceId === 'omer') ? (STATE.maarivFlags || STATE.dayFlags) : STATE.dayFlags;
  }

  // "מעריב · ליל שבת" — names the night, so the day model is visible rather than
  // guessed at (especially right after שקיעה, when the date has just rolled over).
  function maarivNightLabel() {
    var f = (STATE.maarivFlags && STATE.maarivFlags.flags) || [];
    function has(x) { return f.indexOf(x) >= 0; }
    if (has('yom_kippur')) return 'ליל יום כיפור';
    if (has('rosh_hashanah')) return 'ליל ראש השנה';
    if (has('shabbat')) return 'ליל שבת';
    if (has('pesach') && !has('chol_hamoed_pesach')) return 'ליל פסח';
    if (has('shavuot')) return 'ליל שבועות';
    if (has('sukkot') && !has('chol_hamoed_sukkot')) return 'ליל סוכות';
    if (has('shemini_atzeret')) return 'ליל שמיני עצרת';
    if (has('simchat_torah')) return 'ליל שמחת תורה';
    if (has('motzaei_shabbat')) return 'מוצאי שבת';
    return '';
  }

  // Set both the in-content title and the compact header title (shown on scroll).
  function setTitle(t) {
    t = divineText(t);
    var a = document.getElementById('hdr-title'); if (a) a.textContent = t;
    var b = document.getElementById('hdr-svc'); if (b) b.textContent = t;
  }

  function userContext() {
    return {
      nusach: STATE.nusach, gender: STATE.gender, isInIsrael: STATE.isInIsrael,
      withMinyan: STATE.withMinyan, purimDate: STATE.purimDate,
    };
  }

  function renderHeader() {
    if (liveSuspended) return;
    var df = STATE.dayFlags, hd = df && df.hd;
    var dateEl = document.getElementById('hdr-date');
    if (hd) {
      // hebcal renders the full Hebrew date with gershayim, e.g. "כ״ט סיון תשפ״ו".
      var s;
      try { s = hd.renderGematriya(true); } catch (e) { s = ''; }
      if (!s) s = gershize(hebNum(hd.getDate())) + ' ' + hd.getMonthName();
      dateEl.textContent = s;
    } else dateEl.textContent = '';

    // Flag badges.
    var bEl = document.getElementById('hdr-badges');
    var flags = df ? df.flags : [];
    var html = '';
    for (var i = 0; i < BADGE_ORDER.length; i++) {
      var f = BADGE_ORDER[i];
      if (flags.indexOf(f) >= 0 && FLAG_BADGES[f]) {
        html += '<span class="badge ' + FLAG_BADGES[f][1] + '">' + FLAG_BADGES[f][0] + '</span>';
      }
    }
    if (df && df.omerDay != null) {
      html += '<span class="badge b-teal">עומר: יום ' + df.omerDay + '</span>';
    }
    if (df && df.upcomingParshah && df.upcomingParshah.he) {
      html += '<span class="badge b-ghost">' + df.upcomingParshah.he + '</span>';
    }
    bEl.innerHTML = html || '<span class="badge b-ghost">יום חול</span>';
    // A hand-picked day must never be mistaken for today: say so, one tap returns.
    if (STATE.customDate) {
      var back = document.createElement('button');
      back.type = 'button';
      back.className = 'badge b-red badge-btn';
      back.id = 'hdr-custom';
      back.title = 'חזרה להיום';
      back.innerHTML = 'תאריך שנבחר · חזרה להיום ' + ICON_CLOSE;
      back.onclick = function () { setCustomDate(null); };
      bEl.insertBefore(back, bEl.firstChild);
    }

    // Tal/Geshem hint.
    var seasonEl = document.getElementById('hdr-season');
    if (df) {
      var season = flags.indexOf('mashiv_haruach') >= 0 ? 'משיב הרוח ומוריד הגשם' : 'מוריד הטל';
      var tu = flags.indexOf('tal_umatar') >= 0 ? ' · ותן טל ומטר' : '';
      seasonEl.textContent = season + tu;
    }
  }

  // Keys are the host's zman ids (calendar.getDailyTimes returns them as-is — see
  // kZmanimRegistry in Otzaria's zmanim_helpers.dart). Several ids per row are
  // alternatives; the first one the host returned wins.
  var ZMAN_ORDER = [
    ['עלות השחר', ['alos72Zmanis', 'alos72Degrees']],
    ['משיכיר', ['misheyakir11', 'misheyakir10point2']],
    ['הנץ החמה', ['sunrise']],
    ['סו״ז ק״ש מג״א', ['sofZmanShmaMGA72Degrees', 'sofZmanShmaMGA72Zmanis']],
    ['סו״ז ק״ש גר״א', ['sofZmanShmaGRA']],
    ['סו״ז תפילה גר״א', ['sofZmanTfilaGRA']],
    ['חצות', ['chatzos']],
    ['מנחה גדולה', ['minchaGedolaGRA']],
    ['מנחה קטנה', ['minchaKetanaGRA', 'minchaKetana']],
    ['פלג המנחה', ['plagGRA']],
    ['שקיעה', ['sunset', 'seaLevelSunset']],
    ['צאת הכוכבים', ['tzeitGeonim8point5']],
  ];
  // Location strip above the times — surfaces which city the times were
  // computed for, so a wrong city in Otzaria can't silently skew the zmanim.
  function renderLocationStrip() {
    var place = locationLabel();
    if (!place) return '';
    return '<div class="zmanim-loc" title="המיקום נקבע לפי העיר שנבחרה באוצריא">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6-5.3-6-10a6 6 0 0 1 12 0c0 4.7-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/></svg>' +
      '<span>' + window.SiduronRender.esc(place) + '</span></div>';
  }
  function renderZmanim() {
    if (liveSuspended) return;
    var el = document.getElementById('zmanim-body');
    if (!el) return;
    var loc = renderLocationStrip();
    var times = STATE.times;
    if (!times || typeof times !== 'object') { el.innerHTML = loc + window.SiduronRender.stateHtml('empty', 'זמני היום אינם זמינים'); return; }
    var html = '';
    for (var i = 0; i < ZMAN_ORDER.length; i++) {
      var lbl = ZMAN_ORDER[i][0], keys = ZMAN_ORDER[i][1], val = null;
      for (var k = 0; k < keys.length; k++) if (times[keys[k]] != null) { val = times[keys[k]]; break; }
      if (val == null) continue;
      html += '<div class="zman"><span class="z-name">' + lbl + '</span><span class="z-val">' + window.SiduronRender.esc(String(val)) + '</span></div>';
    }
    el.innerHTML = loc + (html ? '<div class="panel-card">' + html + '</div>' : window.SiduronRender.stateHtml('empty', 'זמני היום אינם זמינים'));
  }

  /* ────────────── Service tabs + rendering ────────────── */
  // The prayer switcher is a tablist: one view (#content) shows the selected service,
  // so the buttons are tabs (aria-selected, roving tabindex, arrow keys) and #content
  // is their tabpanel. Keep buttons while availability is unchanged, updating
  // selection in place so focus stays on the same controls.
  function onTabKeydown(e) {
    var k = e.key;
    if (k !== 'ArrowLeft' && k !== 'ArrowRight' && k !== 'Home' && k !== 'End') return;
    var tabs = Array.prototype.slice.call(this.querySelectorAll('[role="tab"]'));
    var i = tabs.indexOf(document.activeElement);
    if (i < 0 || !tabs.length) return;
    var rtl = document.documentElement.getAttribute('dir') === 'rtl';
    var next = i;
    if (k === 'Home') next = 0;
    else if (k === 'End') next = tabs.length - 1;
    else {
      var step = (k === 'ArrowRight') === rtl ? -1 : 1;   // RTL: ArrowLeft goes forward
      next = (i + step + tabs.length) % tabs.length;
    }
    e.preventDefault();
    tabs[next].focus();
    tabs[next].click();
  }
  var tabAvailability = '';
  function renderTabs() {
    if (liveSuspended) return;
    var visible = SERVICES.filter(function (s) { return !s.showIf || s.showIf(); });
    var availability = visible.map(function (s) { return s.id; }).join('|');
    var rebuild = availability !== tabAvailability;
    var hosts = [[document.getElementById('tabs'), 'tab'], [document.getElementById('mini-tabs'), 'mini-tab']];
    hosts.forEach(function (h) {
      var host = h[0];
      if (!host) return;
      var hadFocus = host.contains(document.activeElement);
      if (rebuild) {
        host.innerHTML = '';
        host.setAttribute('role', 'tablist');
        host.onkeydown = onTabKeydown;
        visible.forEach(function (s) {
          var b = document.createElement('button');
          b.type = 'button'; b.id = h[1] + '-' + s.id; b.className = h[1];
          b.setAttribute('role', 'tab'); b.textContent = s.he;
          b.onclick = function () { selectService(s.id); };
          host.appendChild(b);
        });
      }
      var anyActive = visible.some(function (s) { return STATE.service === s.id; });
      visible.forEach(function (s, i) {
        var b = host.children[i], active = STATE.service === s.id;
        if (b.getAttribute('aria-selected') !== String(active)) {
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        }
        // Roving tabindex: exactly one tab stop, the selected tab (or the first
        // one while nothing is selected yet).
        var stop = active || (!anyActive && i === 0) ? 0 : -1;
        if (b.tabIndex !== stop) b.tabIndex = stop;
      });
      var cur = host.querySelector('[aria-selected="true"]');
      if (rebuild && hadFocus) (cur || host.firstChild || host).focus();
    });
    tabAvailability = availability;
    var panel = document.getElementById('content');
    if (panel && STATE.service && panel.getAttribute('aria-labelledby') !== 'tab-' + STATE.service) {
      panel.setAttribute('aria-labelledby', 'tab-' + STATE.service);
    }
  }

  function serviceById(id) { for (var i = 0; i < SERVICES.length; i++) if (SERVICES[i].id === id) return SERVICES[i]; return null; }

  function selectService(id) {
    // A manual choice made during an earlier "return to today" acquisition
    // takes precedence over that request's automatic time-of-day selection.
    refreshPickNow = false;
    openService(id);
  }

  var viewGeneration = 0, requestedViewKey = '', renderedViewKey = '';
  var pendingView = null, pendingTeamim = null, viewDirty = false;
  function invalidateView() {
    viewGeneration++;
    requestedViewKey = '';
    pendingView = null; pendingTeamim = null;
    var TZ = window.SiduronTeamim;
    if (TZ && TZ.cancel) TZ.cancel();
  }
  function currentViewKey() {
    return JSON.stringify([viewSignature(), STATE.nusach, STATE.emVersion, STATE.gender, STATE.withMinyan,
      STATE.purimDate, STATE.divineName, STATE.teamim]);
  }
  function ownsView(generation, key) {
    return generation === viewGeneration && key === requestedViewKey && key === currentViewKey();
  }

  // The "הסידור החכם" version of עדות המזרח: a weekday service that no שבת / יום
  // טוב route takes over, assembled from the smart-siddur templates.
  function smartSiddurRoute(id, yomtovSvc, shabbatSvc) {
    var S = window.SiduronServices;
    if (STATE.nusach !== 'edot_mizrach' || STATE.emVersion !== 'smart' || !SERVICE_TO_TFILON[id]) return false;
    if (!window.SiduronAssembler || !S) return false;
    if (yomtovSvc && S.hasYomtov(STATE.nusach, yomtovSvc)) return false;
    if (shabbatSvc && S.hasShabbat(STATE.nusach, shabbatSvc)) return false;
    return true;
  }

  // One owner per requested view, including while a shared chunk/verse request
  // is pending. Cache completion can populate data for future views but only the
  // current owner may replace DOM, hide its spinner or display a retry action.
  function openService(id, keepScroll, force) {
    var svc = serviceById(id);
    if (!svc || (svc.showIf && !svc.showIf())) { svc = serviceById('shacharit'); keepScroll = false; }
    if (!svc) return;
    id = svc.id;
    STATE.service = id;
    if (!svc.extras) STATE.extra = null;
    // Hidden, or before the first day model exists (boot opens the view once
    // it does): remember the request and paint later.
    if (liveSuspended || !STATE.dayFlags) { viewDirty = true; return; }
    // A background refresh may still be reading the host (each RPC can take up
    // to the host timeout). The committed STATE stays consistent meanwhile, so
    // the reader's choice is shown now; the refresh re-validates it afterwards
    // and repaints only if the day it commits changes the view.
    if (refreshPending || refreshAcquiring) refreshView = true;
    var key = currentViewKey(), TZ = window.SiduronTeamim;
    if (key !== requestedViewKey) { invalidateView(); requestedViewKey = key; }
    var generation = viewGeneration;
    var renderKey = key + '|' + (TZ && TZ.version ? TZ.version() : 0);
    if (!force && !viewDirty && (renderedViewKey === renderKey || (pendingView && pendingView.key === key))) return;
    viewDirty = false;
    storageSet('service', id);
    saveRestoreState();
    renderTabs();

    var contentEl = document.getElementById('content'), S = window.SiduronServices;
    var flags = flagsForService(id), tfilonSvc = SERVICE_TO_TFILON[id];
    var yomtovSvc = yomtovServiceKey(id, flags), shabbatSvc = shabbatServiceKey(id, flags);
    var smart = smartSiddurRoute(id, yomtovSvc, shabbatSvc);
    var keys = [];
    if (S) {
      if (smart) {
        // The smart-siddur corpus is the `fallback` chunk (catalog), or inline (tests/preview).
        keys = window.SiduronData && window.SiduronData.has('fallback') ? ['fallback'] : [];
      } else if (svc.extras) {
        var E = window.SiduronExtras;
        var extraKey = STATE.extra && E && E.dataKey && E.dataKey(STATE.extra, STATE.nusach);
        if (extraKey) keys = [extraKey];
      } else if (S.requiredData) {
        keys = S.requiredData(STATE.nusach, id, flags, { weekday: tfilonSvc, yomtov: yomtovSvc, shabbat: shabbatSvc });
      } else {
        var lazyKey = id === 'slichot' ? 'slichot' : (yomtovSvc || shabbatSvc ? 'shabbat' : null);
        if (lazyKey) keys = [lazyKey];
      }
      if (S.retainData) S.retainData(keys);
      var missing = keys.filter(function (dataKey) { return !S.dataLoaded(dataKey); });
      if (missing.length) { loadLazyThenOpen(svc, missing, keepScroll, generation, key); return; }
    }
    if (svc.extras) {
      renderExtrasView(keepScroll);
      renderedViewKey = renderKey;
      return;
    }

    var result, showTeamimLoading = false;
    try {
      if (id === 'slichot') {
        result = S.renderSlichot(STATE.nusach, flags);
      } else if (yomtovSvc && S && S.hasYomtov(STATE.nusach, yomtovSvc)) {
        result = S.renderYomtov(STATE.nusach, yomtovSvc, flags);
      } else if (shabbatSvc && S && S.hasShabbat(STATE.nusach, shabbatSvc)) {
        result = S.renderShabbat(STATE.nusach, shabbatSvc, flags);
      } else if (smart) {
        result = window.SiduronRender.render(window.SiduronAssembler.assemble(svc.template(STATE.nusach), userContext(), flags));
      } else if (tfilonSvc && S && S.has(STATE.nusach, tfilonSvc)) {
        if (TZ && STATE.teamim && TZ.isActive(STATE.nusach, tfilonSvc)) {
          var teamimPromise = TZ.prefetch(STATE.nusach, tfilonSvc);
          showTeamimLoading = TZ.isLoading(STATE.nusach, tfilonSvc);
          if (!pendingTeamim || pendingTeamim.promise !== teamimPromise || pendingTeamim.generation !== generation) {
            var teamimWait = { promise: teamimPromise, generation: generation };
            pendingTeamim = teamimWait;
            teamimPromise.then(function (changed) {
              if (pendingTeamim !== teamimWait || !ownsView(generation, key)) return;
              pendingTeamim = null;
              if (liveSuspended) { viewDirty = true; return; }
              if (changed && STATE.teamim) openService(id, true, !TZ.version);
              else hideTeamimLoading();
              buildSettings();
            }, function () {
              if (pendingTeamim !== teamimWait || !ownsView(generation, key)) return;
              pendingTeamim = null;
              if (liveSuspended) { viewDirty = true; return; }
              hideTeamimLoading(); buildSettings();
            });
          }
        }
        result = S.render(STATE.nusach, tfilonSvc, flags);
      } else {
        var templateId = svc.template(STATE.nusach);
        var segs = window.SiduronAssembler.assemble(templateId, userContext(), flags);
        result = window.SiduronRender.render(segs);
      }
    } catch (e) {
      renderedViewKey = '';
      console.warn('[siduron] failed to assemble the service:', e);
      showState(contentEl, 'error', 'לא ניתן היה להציג את התפילה',
        { message: 'נסו שוב, או בחרו תפילה אחרת. אם זה חוזר — הפעילו מחדש את התוסף.' },
        function () { if (ownsView(generation, key)) openService(id, keepScroll, true); });
      return;
    }
    STATE.nav = result.nav;
    var night = id === 'maariv' ? maarivNightLabel() : '';
    setTitle(night ? svc.he + ' · ' + night : svc.he);
    var sc = document.getElementById('reader-scroll');
    var contentTop = keepScroll ? contentEl.scrollTop : 0;
    var readerTop = keepScroll && sc ? sc.scrollTop : 0;
    contentEl.innerHTML = '<div class="prayer' + (keepScroll ? '' : ' fade-in') + '">' + applyDivineName(result.html) + '</div>';
    renderedViewKey = renderKey;
    contentEl.scrollTop = contentTop;
    if (sc) sc.scrollTop = readerTop;
    if (showTeamimLoading) {
      var ind = document.createElement('div');
      ind.id = 'teamim-loading'; ind.className = 'state-inline';
      ind.innerHTML = window.SiduronRender.stateHtml('loading', 'טוען טעמים…');
      contentEl.insertBefore(ind, contentEl.firstChild);
    }
    renderNavList();
  }
  function loadLazyThenOpen(svc, keys, keepScroll, generation, key) {
    var contentEl = document.getElementById('content');
    STATE.nav = []; renderNavList(); setTitle(svc.he);
    showState(contentEl, 'loading', 'טוען…');
    var wait = { key: key, generation: generation };
    pendingView = wait;
    Promise.all(keys.map(function (dataKey) { return window.SiduronServices.loadData(dataKey); })).then(function () {
      if (pendingView !== wait || !ownsView(generation, key)) return;
      pendingView = null;
      if (liveSuspended) { viewDirty = true; return; }
      openService(svc.id, keepScroll, true);
    }, function (e) {
      if (pendingView !== wait || !ownsView(generation, key)) return;
      pendingView = null; renderedViewKey = '';
      if (liveSuspended) { viewDirty = true; return; }
      console.warn('[siduron] failed to load prayer data:', e);
      showState(contentEl, 'error', 'לא ניתן היה לטעון את התפילה',
        { message: 'קובץ הנתונים לא נטען. נסו שוב; אם זה חוזר — הפעילו מחדש את התוסף.' },
        function () { if (ownsView(generation, key)) openService(svc.id, keepScroll, true); });
    });
  }
  function hideTeamimLoading() {
    if (liveSuspended) return;
    var ind = document.getElementById('teamim-loading');
    if (ind && ind.parentNode) ind.parentNode.removeChild(ind);
  }

  /* ────────────── Extras (תוספות) view ────────────── */
  function renderExtrasView(keepScroll) {
    if (liveSuspended) { viewDirty = true; return; }
    var contentEl = document.getElementById('content');
    var sc = document.getElementById('reader-scroll');
    // keepScroll: a background re-render of the same view — stay where the reader is.
    var contentTop = keepScroll ? contentEl.scrollTop : 0;
    var readerTop = keepScroll && sc ? sc.scrollTop : 0;
    var restoreScroll = function () { contentEl.scrollTop = contentTop; if (sc) sc.scrollTop = readerTop; };
    restoreScroll();
    saveRestoreState();

    if (!window.SiduronExtras) {
      showState(contentEl, 'error', 'התוספות לא נטענו', {}, function () { renderExtrasView(); });
      return;
    }

    if (!STATE.extra) {
      // Menu of extras.
      setTitle('תוספות וברכות');
      STATE.nav = [];
      renderNavList();
      contentEl.innerHTML = '<div class="extras-menu fade-in">' + applyDivineName(window.SiduronExtras.renderMenu()) + '</div>';
      restoreScroll();
      var cards = contentEl.querySelectorAll('[data-extra]');
      for (var i = 0; i < cards.length; i++) {
        cards[i].onclick = function () { STATE.extra = this.getAttribute('data-extra'); selectService('extras'); };
      }
      return;
    }
    // A specific extra.
    var item = null, list = window.SiduronExtras.list();
    for (var k = 0; k < list.length; k++) if (list[k].id === STATE.extra) item = list[k];
    setTitle(item ? item.title : 'תוספת');
    var result = window.SiduronExtras.renderExtra(STATE.extra, STATE.nusach, STATE.dayFlags);
    STATE.nav = result.nav || [];
    contentEl.innerHTML =
      '<button class="extras-back" id="extras-back">' + ICON_BACK + '<span>חזרה לרשימת התוספות</span></button>' +
      '<div class="prayer fade-in">' + applyDivineName(result.html) + '</div>';
    restoreScroll();
    var back = document.getElementById('extras-back');
    if (back) back.onclick = function () { STATE.extra = null; selectService('extras'); };
    renderNavList();
  }

  function rerender() {
    if (liveSuspended) { viewDirty = true; return; }
    setPrayerDays(new Date());
    renderHeader();
    if (STATE.service) openService(STATE.service);
    else renderTabs();
  }

  function refreshAndRerender() {
    refreshView = true;
    return refreshDate();
  }
  // Everything the open view is rendered from besides the user's own settings:
  // the service, whether its tab is still offered, the location, and the day
  // flags (without the hebcal date object — only its plain fields).
  function viewSignature() {
    function sig(f) {
      return f && [f.flags, f.omerDay, f.sukkotDay, f.pesachDay, f.chanukahDay, f.chagYt1Weekday,
        f.upcomingParshah, f.year, f.month, f.day];
    }
    var svc = serviceById(STATE.service);
    return JSON.stringify([STATE.service, STATE.extra, STATE.isInIsrael,
      !svc || !svc.showIf || !!svc.showIf(), sig(STATE.dayFlags), sig(STATE.maarivFlags)]);
  }

  /* ────────────── Jump-to-section ────────────── */
  var navSignature = '';
  function panelIsOpen(id) {
    var p = document.getElementById(id);
    return !!p && p.classList.contains('open');
  }
  function renderNavList(force) {
    if (liveSuspended || (!force && !panelIsOpen('panel-nav'))) return;
    var signature = JSON.stringify([STATE.nav, STATE.divineName]);
    if (signature === navSignature) return;
    navSignature = signature;
    var el = document.getElementById('nav-body');
    if (!el) return;
    var focused = document.activeElement, hadFocus = el.contains(focused);
    var focusedAnchor = hadFocus && focused.getAttribute('data-anchor');
    var focusedLabel = hadFocus && focused.textContent;
    function restoreNavFocus() {
      // Replacing a focused button otherwise sends focus to BODY, outside the
      // modal. Never move focus that was on another control or another panel.
      if (!hadFocus || !panelIsOpen('panel-nav')) return;
      var items = el.querySelectorAll('.nav-item'), sameLabel = null, sameAnchor = null, exact = null;
      for (var j = 0; j < items.length; j++) {
        var labelMatches = items[j].textContent === focusedLabel;
        var anchorMatches = items[j].getAttribute('data-anchor') === focusedAnchor;
        if (labelMatches && !sameLabel) sameLabel = items[j];
        if (anchorMatches) sameAnchor = items[j];
        if (labelMatches && anchorMatches) exact = items[j];
      }
      var target = exact || sameLabel || sameAnchor || items[0] || document.querySelector('#panel-nav .panel-title');
      if (target) target.focus();
    }
    if (!STATE.nav.length) {
      el.innerHTML = window.SiduronRender.stateHtml('empty', 'אין קטעים');
      restoreNavFocus();
      return;
    }
    el.innerHTML = '<div class="panel-card">' + STATE.nav.map(function (n) {
      return '<button class="nav-item" data-anchor="' + n.anchor + '">' + window.SiduronRender.esc(divineText(n.label)) + '</button>';
    }).join('') + '</div>';
    var btns = el.querySelectorAll('.nav-item');
    for (var i = 0; i < btns.length; i++) {
      btns[i].onclick = function () {
        var a = this.getAttribute('data-anchor');
        var target = document.getElementById(a);
        closeAllPanels();
        if (target) {
          // expand a parent accordion if collapsed.
          var det = target.closest('details');
          if (det && !det.open) det.open = true;
          if (target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      };
    }
    restoreNavFocus();
  }

  /* ────────────── Service auto-selection by time ────────────── */
  function pickServiceByTime(times) {
    var now = new Date();
    // Otzaria already rolled the day over at שקיעה → it is night, and the service
    // being said now is ערבית (of the day that just began).
    if (STATE.dayAdvanced) return 'maariv';
    // Otherwise only meaningful when the reported day is today.
    var sameDay = STATE.date && now.toDateString() === STATE.date.toDateString();
    if (!sameDay || !times) return 'shacharit';
    function mins(v) { return minutesOfDay(v); }
    var nowM = nowMinutes(now);
    var chatzot = mins(times.chatzot || times.chatzos);
    var sunset = mins(times.shkiah || times.sunset || times.seaLevelSunset);
    // שקיעה → עלות השחר = מעריב (the small hours after midnight included).
    if (nowM < alotMinutes(times)) return 'maariv';
    if (chatzot != null && nowM < chatzot) return 'shacharit';
    if (sunset != null && nowM < sunset) return 'mincha';
    if (chatzot == null && sunset == null) return nowM < 12 * 60 ? 'shacharit' : (nowM < 17 * 60 ? 'mincha' : 'maariv');
    return 'maariv';
  }
  // Is the host showing "now" — today, or the day it already rolled to at שקיעה?
  // False when the user picked another date in the calendar: then the time of day
  // says nothing about which prayer they want and the saved choice is kept.
  function isLiveDay(now) {
    now = now || new Date();
    if (STATE.customDate) return false;
    if (STATE.dayAdvanced) return true;
    return !!STATE.date && now.toDateString() === STATE.date.toDateString();
  }

  /* ────────────── Settings panel ────────────── */
  // Build a connected segmented control (single-select), like SegmentedSettingsTile.
  // opts: array of [value, label]. onPick(value) is called on selection.
  function buildSegment(elId, opts, current, onPick) {
    var el = document.getElementById(elId);
    if (!el) return;
    var signature = JSON.stringify(opts);
    if (el._optionsSignature !== signature) {
      el.innerHTML = opts.map(function (o) {
        return '<button type="button" data-val="' + o[0] + '">' + o[1] + '</button>';
      }).join('');
      el._optionsSignature = signature;
    }
    el.querySelectorAll('[data-val]').forEach(function (b) {
      var selected = b.getAttribute('data-val') === current;
      b.classList.toggle('active', selected);
      b.setAttribute('aria-pressed', String(selected));
      b.onclick = function () {
        var value = this.getAttribute('data-val');
        if (value !== current) onPick(value);
      };
    });
  }

  function buildSelect(elId, opts, current, onPick) {
    var el = document.getElementById(elId);
    if (!el) return;
    var signature = JSON.stringify(opts);
    if (el._optionsSignature !== signature) {
      el.innerHTML = opts.map(function (o) { return '<option value="' + o[0] + '">' + o[1] + '</option>'; }).join('');
      el._optionsSignature = signature;
    }
    el.value = current;
    el.onchange = function () { if (this.value !== current) onPick(this.value); };
  }

  var settingsSignature = '';
  function buildSettings(force) {
    if (liveSuspended || (!force && !panelIsOpen('panel-settings'))) return;
    var signature = JSON.stringify([STATE.nusach, STATE.emVersion, STATE.gender, STATE.purimDate, STATE.fontFamily,
      STATE.textWidth, STATE.customDate, localIso(new Date()), STATE.city, STATE.country, STATE.platform,
      STATE.permissions, STATE.divineName, STATE.withMinyan, STATE.teamim, STATE.fontSize,
      window.SiduronTeamim && window.SiduronTeamim.failedBooks()]);
    if (settingsSignature === signature) return;
    settingsSignature = signature;
    // Nusach
    buildSegment('set-nusach', NUSACHIM.map(function (n) { return [n.id, n.he]; }), STATE.nusach,
      function (v) { STATE.nusach = v; storageSet('nusach', v); buildSettings(); rerender(); });
    // Version of עדות המזרח — offered only while that nusach is selected.
    var emRow = document.getElementById('row-em-version');
    if (emRow) emRow.hidden = STATE.nusach !== 'edot_mizrach';
    buildSegment('set-em-version', EM_VERSIONS, STATE.emVersion,
      function (v) { STATE.emVersion = v; storageSet('emVersion', v); buildSettings(); rerender(); });
    // Gender
    buildSegment('set-gender', [['male', 'זכר'], ['female', 'נקבה']], STATE.gender,
      function (v) { STATE.gender = v; storageSet('gender', v); buildSettings(); rerender(); });
    // Purim date (walled cities)
    buildSegment('set-purim', [['fourteenth', 'י״ד'], ['fifteenth', 'ט״ו'], ['both', 'שניהם']], STATE.purimDate,
      function (v) { STATE.purimDate = v; storageSet('purimDate', v); buildSettings(); rerender(); });
    // Font family (first = default: follow Otzaria). Dropdown — long labels.
    buildSelect('set-font', FONT_CHOICES, STATE.fontFamily,
      function (v) { STATE.fontFamily = v; storageSet('fontFamily', v); applyFont(); buildSettings(); });
    // Text width.
    buildSegment('set-width', [['600', 'צר'], ['760', 'בינוני'], ['920', 'רחב'], ['full', 'מלא']], STATE.textWidth,
      function (v) { STATE.textWidth = v; storageSet('textWidth', v); applyWidth(); buildSettings(); });
    // Day to pray for: today by default; any other day only on request.
    var dateIn = document.getElementById('set-date');
    if (dateIn) {
      dateIn.value = STATE.customDate || localIso(new Date());
      dateIn.onchange = function () { if (this.value) setCustomDate(this.value); };
    }
    var dateTodayBtn = document.getElementById('set-date-today');
    if (dateTodayBtn) {
      dateTodayBtn.hidden = !STATE.customDate;
      dateTodayBtn.onclick = function () { setCustomDate(null); };
    }
    var dateNote = document.getElementById('set-date-note');
    if (dateNote) {
      dateNote.textContent = STATE.customDate
        ? 'מוצג יום אחר מהיום — הבחירה לא נשמרת, ובפתיחה הבאה התוסף חוזר להיום'
        : 'היום (עובר ליום הבא בשקיעה). לבחירת יום אחר — בחרו תאריך';
      dateNote.classList.toggle('warn', !!STATE.customDate);
    }
    // Location (read-only — derived from the city chosen in Otzaria).
    var locEl = document.getElementById('set-location');
    if (locEl) {
      var place = locationLabel();
      locEl.textContent = place
        ? place + ' · נקבע לפי העיר שנבחרה באוצריא'
        : 'נקבע לפי העיר שנבחרה באוצריא';
    }
    // Desktop shortcut — only meaningful on desktop hosts. plugin.boot tells us
    // which permissions were actually GRANTED (not merely declared in the
    // manifest), so a missing grant is called out before the user clicks and
    // gets a bare failure.
    var shortcutCard = document.getElementById('card-shortcut');
    if (shortcutCard) shortcutCard.hidden = !isDesktop();
    var shortcutBtn = document.getElementById('set-shortcut');
    if (shortcutBtn) shortcutBtn.onclick = createShortcut;
    var shortcutNote = document.getElementById('set-shortcut-note');
    if (shortcutNote) {
      shortcutNote.textContent = shortcutPermissionGranted()
        ? 'פתיחת התוסף ישירות משולחן העבודה'
        : 'נדרשת הרשאה: הגדרות → כלים → סידורון → ניהול הרשאות → "יצירת קיצור דרך"';
      shortcutNote.classList.toggle('warn', !shortcutPermissionGranted());
    }
    // Divine-name display (ה׳ / יְיָ / יְדֹוָד / as written).
    buildSegment('set-divine', DIVINE_NAMES, STATE.divineName, function (v) {
      STATE.divineName = v; storageSet('divineName', v);
      followHostDivineName = false;      // an explicit choice stops following Otzaria's setting
      buildSettings();
      if (STATE.service) openService(STATE.service);
    });
    // Toggles
    setToggle('set-minyan', STATE.withMinyan, function (v) { STATE.withMinyan = v; storageSet('withMinyan', v); buildSettings(); rerender(); });
    // פסוקי דזמרא עם טעמים — שחרית של ימי חול בנוסח אשכנז בלבד (בשלב זה);
    // שבת ויום טוב מוצגים מ-SIDURON_SHABBAT / יום טוב, שאין להם מיפוי.
    setToggle('set-teamim', STATE.teamim, function (v) {
      STATE.teamim = v; storageSet('teamim', v);
      if (window.SiduronTeamim) { window.SiduronTeamim.setEnabled(v); if (v) window.SiduronTeamim.retry(); }
      buildSettings();
      if (STATE.service) openService(STATE.service);
    });
    var tn = document.getElementById('set-teamim-note');
    if (tn) {
      var tOk = !STATE.permissions || STATE.permissions.indexOf('library.content.read') >= 0;
      var failed = window.SiduronTeamim ? window.SiduronTeamim.failedBooks() : [];
      var msg = 'הפסוקים נלקחים מספריית אוצריא · שחרית של ימי חול, נוסח אשכנז בלבד';
      if (STATE.teamim && STATE.nusach !== 'ashkenaz') msg = 'פעיל בנוסח אשכנז בלבד — הנוסח הנוכחי יוצג ללא טעמים';
      else if (STATE.teamim && !tOk) msg = 'נדרשת הרשאה: הגדרות → כלים → סידורון → ניהול הרשאות → "תוכן ספרים"';
      else if (STATE.teamim && failed.length) msg = 'לא ניתן היה לטעון מאוצריא את: ' + failed.join(', ') + ' — הטקסט מוצג ללא טעמים';
      tn.textContent = msg;
      tn.classList.toggle('warn', STATE.teamim && (!tOk || failed.length > 0 || STATE.nusach !== 'ashkenaz'));
    }
    var fv = document.getElementById('fs-val'); if (fv) fv.textContent = String(STATE.fontSize);
    buildReportCard();
  }
  function setToggle(id, on, onChange) {
    var el = document.getElementById(id); if (!el) return;
    el.classList.toggle('on', !!on);
    el.setAttribute('aria-checked', on ? 'true' : 'false');
    el.onclick = function () {
      var v = !el.classList.contains('on');
      el.classList.toggle('on', v);
      el.setAttribute('aria-checked', v ? 'true' : 'false');
      onChange(v);
    };
  }

  /* ────────────── Font size ────────────── */
  var FS_MIN = 16, FS_MAX = 36;      // the SDK's usual reader range (DESIGN_GUIDE)
  function applyFontSize(px) {
    px = Math.max(FS_MIN, Math.min(FS_MAX, parseInt(px, 10) || 22));
    STATE.fontSize = px;
    document.documentElement.style.setProperty('--font-size-base', px + 'px');
    var v = document.getElementById('fs-val'); if (v) v.textContent = String(px);
  }
  function changeFont(d) {
    var next = Math.max(FS_MIN, Math.min(FS_MAX, STATE.fontSize + d));
    if (next === STATE.fontSize) return;
    applyFontSize(next); storageSet('fontSize', STATE.fontSize);
  }

  /* ────────────── Font family ────────────── */
  // Built-in serif fallbacks appended so the prayer text always renders nicely.
  var FONT_NAME_RE = /^[A-Za-z0-9 _-]{1,64}$/;
  // Reading fonts offered in settings: only families Otzaria bundles and registers as
  // @font-face in every plugin WebView (DESIGN_GUIDE), picked for prayer text.
  var FONT_CHOICES = [['', 'ברירת מחדל'], ['FrankRuhlCLM', 'פרנק רוהל'], ['TaameyDavidCLM', 'טעמי דוד'],
    ['KeterYG', 'כתר'], ['NotoSerifHebrew', 'נוטו סריף עברית'], ['Shofar', 'שופר'], ['TaameyAshkenaz', 'טעמי אשכנז']];
  var FONT_FALLBACK = "'David', 'Noto Serif Hebrew', serif";
  function applyFont() {
    var fam = STATE.fontFamily || STATE.themeFont || 'FrankRuhlCLM';
    document.documentElement.style.setProperty('--font-main', "'" + fam + "', " + FONT_FALLBACK);
  }

  /* ────────────── Text width ────────────── */
  function applyWidth() {
    var w = STATE.textWidth === 'full' ? '100%' : (parseInt(STATE.textWidth, 10) || 760) + 'px';
    document.documentElement.style.setProperty('--content-width', w);
  }

  /* ────────────── Desktop shortcut (shortcut.create) ────────────── */
  // Shortcuts are a desktop-only host capability; the host builds a safe
  // deep-link (otzaria://open/plugin/<id>) and shows its own confirm dialog,
  // so the plugin only supplies a label.
  function isDesktop() {
    return ['windows', 'linux', 'macos'].indexOf(STATE.platform) >= 0;
  }
  // plugin.boot carries the granted-permission list; when it's missing (older
  // host, standalone preview) assume granted rather than nagging.
  function shortcutPermissionGranted() {
    if (!STATE.permissions) return true;
    return STATE.permissions.indexOf('ui.create_shortcut') >= 0;
  }
  // A fresh grant list (plugin.permissions_changed, or asked again on resume —
  // see updateKivunButton). When library.content.read was given since the last
  // list, the te'amim books that failed on it are tried again — no restart.
  function setGrantedPermissions(granted) {
    var hadContent = !STATE.permissions || STATE.permissions.indexOf('library.content.read') >= 0;
    STATE.permissions = granted;
    if (window.SiduronTeamim && window.SiduronTeamim.setContentPermission) {
      window.SiduronTeamim.setContentPermission(granted.indexOf('library.content.read') >= 0);
    }
    if (granted.indexOf('library.content.read') < 0) hideTeamimLoading();
    buildSettings();
    if (hadContent || granted.indexOf('library.content.read') < 0) return;
    // A paused read can resume its cursor; only known failures/partial books
    // need the explicit retry that discards their old terminal state.
    if (window.SiduronTeamim && window.SiduronTeamim.failedBooks().length) window.SiduronTeamim.retry();
    buildSettings();
    if (STATE.teamim && STATE.service) openService(STATE.service, true, true);
  }
  // The SDK error's `category` ('permission', 'not_found', 'unsupported', … — see
  // the SDK README's error section), or '' for a thrown Error / string / older host
  // that doesn't send one. The message regexes below stay as the fallback.
  function errCategory(err) {
    return err && typeof err === 'object' && typeof err.category === 'string' ? err.category : '';
  }
  // The host's own text as a short trailing line (the full text goes to the console):
  // a wrong guess in the mappers below can then never hide the real cause.
  function errDetail(msg) {
    if (!msg) return '';
    console.warn('[siduron] host error:', msg);
    return '\n(' + (msg.length > 120 ? msg.slice(0, 117) + '…' : msg) + ')';
  }
  // Turn the host's RPC error into something a user can act on. The bridge
  // returns codes like `permission_denied`, `error.unsupported: target folder
  // not found` or `error.internal: USERPROFILE not set`; blaming the permission
  // for every one of them (as this used to) sent people to re-grant a permission
  // that was already granted while the real cause — no Desktop folder, a
  // OneDrive-redirected desktop, an app too old for the API — stayed hidden.
  function shortcutErrorMessage(err) {
    var msg = rpcErrorText(err), cat = errCategory(err);
    var detail = errDetail(msg);
    // Specific causes first: a Desktop-folder failure must not be reported as a
    // permission problem just because the message also mentions the shortcut API.
    if (/target folder not found|folder not found|USERPROFILE|HOME not set|desktop.{0,20}(not found|missing)|PathNotFound|ENOENT|cannot find the path/i.test(msg)) {
      return 'לא נמצאה תיקיית שולחן העבודה (לא קשור להרשאות). ' +
        'צרו תיקיית "Desktop" בתיקיית המשתמש ונסו שוב, או צרו קיצור ידנית עם הכתובת ' +
        'otzaria://open/plugin/com.moshenahari.siduron' + detail;
    }
    if (/rate_limited|rate limit/i.test(msg)) return 'יותר מדי בקשות ברצף. המתינו רגע ונסו שוב.' + detail;
    if (cat === 'unsupported' || /unknown action|unknown domain|unknown method|not ready|not implemented|method not found/i.test(msg)) {
      return 'הגרסה של אוצריא אצלכם אינה תומכת עדיין ביצירת קיצורי דרך. עדכנו את אוצריא ונסו שוב.' + detail;
    }
    if (cat === 'permission' || /permission[_ ]denied|not granted|ui\.create_shortcut/i.test(msg)) {
      return 'אין הרשאה ליצירת קיצור דרך. אשרו "יצירת קיצור דרך" בהגדרות → כלים → סידורון → ניהול הרשאות.' + detail;
    }
    return 'לא ניתן היה ליצור קיצור דרך.' + detail;
  }
  async function createShortcut() {
    var btn = document.getElementById('set-shortcut');
    if (btn) btn.disabled = true;
    // Deliberately NOT via call(): that helper swallows the host's error and
    // returns null, which is exactly what hid the real failure from users.
    var out = await callWithError('shortcut.create', { label: 'סידורון', location: 'desktop' });
    var res = out.data, err = out.error;
    if (btn) btn.disabled = false;
    if (res && res.created) {
      call('ui.showSuccess', { message: 'נוצר קיצור דרך לסידורון בשולחן העבודה.' });
    } else if (res && res.created === false) {
      // User dismissed the host's confirm dialog — nothing to do.
    } else if (!err) {
      // The host answered success without a `created` flag (older build) — it did
      // not fail, so don't report a failure.
      call('ui.showSuccess', { message: 'הבקשה ליצירת קיצור דרך נשלחה לאוצריא.' });
    } else {
      call('ui.showError', { message: shortcutErrorMessage(err) });
    }
  }

  /* ────────────── דיווח על תקלה (feedback.report) ────────────── */
  // Otzaria 0.9.97+, no permission: the host shows its own dialog with the full
  // text and the reply address, and sends it to otzaria.org, which forwards it
  // to the plugin's developer ('sent' / 'queued' offline / 'cancelled'). The SDK
  // carries text only (≤ 5000 chars) — no screenshot or attachment — so the
  // state a screenshot would show is described in words instead.
  var REPORT_TYPES = [['bug', 'תקלה'], ['content', 'טעות בנוסח'], ['other', 'אחר']];
  var REPORT_MAX = 5000;
  var reportType = 'bug', reportDiag = true, reportBusy = false;
  function labelOf(list, id) {
    for (var i = 0; i < list.length; i++) if ((list[i].id || list[i][0]) === id) return list[i].he || list[i][1];
    return id;
  }
  // The section heading the reader is looking at: the last one above the top of the reader.
  function visibleSection() {
    var sc = document.getElementById('reader-scroll');
    var heads = document.querySelectorAll('#content .s-section');
    if (!sc || !heads.length) return '';
    var top = sc.getBoundingClientRect().top + 8, found = heads[0];
    for (var i = 0; i < heads.length; i++) {
      if (heads[i].getBoundingClientRect().top <= top) found = heads[i]; else break;
    }
    return found.textContent.trim();
  }
  function hebrewDate(df) {
    try { return df && df.hd ? df.hd.renderGematriya(true) : ''; } catch (e) { return ''; }
  }
  // What a screenshot would have shown, in plain words (no personal data beyond
  // the city chosen in Otzaria — and the user sees all of it before sending).
  function reportDiagnostics() {
    var now = new Date(), svc = serviceById(STATE.service);
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    var view = svc ? svc.he : '—';
    if (STATE.service === 'extras' && STATE.extra && window.SiduronExtras) {
      var list = window.SiduronExtras.list();
      for (var i = 0; i < list.length; i++) if (list[i].id === STATE.extra) view += ' · ' + list[i].title;
    }
    var nusach = labelOf(NUSACHIM, STATE.nusach) + (STATE.nusach === 'edot_mizrach' ? ' (' + labelOf(EM_VERSIONS, STATE.emVersion) + ')' : '');
    var flags = (STATE.dayFlags && STATE.dayFlags.flags || []).filter(function (f) { return !/^(gender_|day_|with_minyan|in_israel|not_in_israel)/.test(f); });
    var lines = [
      '— פרטי מצב (נוספו אוטומטית) —',
      'סידורון ' + (STATE.pluginVersion || '?') + ' · אוצריא ' + (STATE.appVersion || '?') + ' · ' + (STATE.platform || '?'),
      'שעון המערכת: ' + localIso(now) + ' ' + p2(now.getHours()) + ':' + p2(now.getMinutes()) +
        (STATE.customDate ? ' · יום שנבחר ידנית: ' + STATE.customDate : ''),
      'היום ההלכתי: ' + hebrewDate(STATE.dayFlags) + (STATE.date ? ' (' + localIso(STATE.date) + ')' : '') +
        (STATE.dayAdvanced ? ' · אחרי השקיעה' : '') +
        (STATE.service === 'maariv' && STATE.maarivDate ? ' · ערבית של ' + hebrewDate(STATE.maarivFlags) : ''),
      'תפילה: ' + view + ' · נוסח: ' + nusach + ' · ' + (STATE.gender === 'female' ? 'מתפללת' : 'מתפלל') +
        ' · ' + (STATE.withMinyan ? 'במניין' : 'ביחידות'),
      'מיקום: ' + (locationLabel() || 'לא ידוע') + ' · ' + (STATE.isInIsrael ? 'ארץ ישראל' : 'חו״ל'),
      'הקטע על המסך: ' + (visibleSection() || '—'),
      'דגלים: ' + flags.join(' '),
      'תצוגה: שם ה׳ ' + STATE.divineName + ' · גופן ' + STATE.fontSize + ' · רוחב ' + STATE.textWidth +
        (STATE.teamim ? ' · טעמים' : ''),
    ];
    return lines.join('\n');
  }
  function reportDetails(text) {
    var diag = reportDiag ? '\n\n' + reportDiagnostics() : '';
    var room = REPORT_MAX - diag.length;
    return (text.length > room ? text.slice(0, room - 1) + '…' : text) + diag;
  }
  function reportErrorMessage(err) {
    var msg = rpcErrorText(err), cat = errCategory(err);
    if (cat === 'unsupported' || /unknown_method|unknown method|unknown action|not implemented/i.test(msg)) {
      return 'הגרסה של אוצריא אצלכם אינה תומכת עדיין בדיווח מתוך תוסף. עדכנו את אוצריא ונסו שוב.' + errDetail(msg);
    }
    if (/invalid_params/.test(msg)) return 'כתבו בקצרה מה קרה, ונסו שוב.';
    return 'הדיווח לא נשלח.' + errDetail(msg);
  }
  async function sendReport() {
    var field = document.getElementById('set-report-text'), btn = document.getElementById('set-report-send');
    var text = field ? field.value.trim() : '';
    if (!text) {
      if (field) field.focus();
      call('ui.showWarning', { message: 'כתבו בקצרה מה קרה — למשל באיזו תפילה ובאיזה קטע.' });
      return;
    }
    if (reportBusy) return;
    reportBusy = true;
    if (btn) btn.disabled = true;
    // Not via call(): its null hides why a report failed.
    var out = await callWithError('feedback.report', { details: reportDetails(text), reportType: reportType });
    reportBusy = false;
    if (btn) btn.disabled = false;
    if (out.error) { call('ui.showError', { message: reportErrorMessage(out.error) }); return; }
    if (out.data === 'cancelled') return;                 // closed in the host's dialog — keep the draft
    if (field) field.value = '';
    call('ui.showSuccess', { message: out.data === 'queued'
      ? 'הדיווח נשמר, ויישלח כשיהיה חיבור לרשת. תודה!'
      : 'הדיווח נשלח. תודה!' });
  }
  function buildReportCard() {
    var card = document.getElementById('card-report');
    if (card) card.hidden = !hasOtzaria();
    if (!card || card.hidden) return;
    buildSegment('set-report-type', REPORT_TYPES, reportType, function (v) { reportType = v; buildReportCard(); });
    setToggle('set-report-diag', reportDiag, function (v) { reportDiag = v; });
    var btn = document.getElementById('set-report-send');
    if (btn) btn.onclick = sendReport;
  }

  /* ────────────── כיוון תפילה (תוסף נפרד) ────────────── */
  // The header compass button opens the separate "כיוון תפילה" plugin via
  // plugin.openOther (permission plugin.open_other; it and plugin.listInstalled
  // exist from Otzaria 0.9.97 — the manifest's minAppVersion).
  // Not an otzaria://open/plugin/<id> link: those are clickable in plugin pages
  // only from 0.9.97+769 and give the page nothing back — openOther answers
  // with an error the click can explain (not installed / no permission).
  var KIVUN_ID = 'com.shiachrina.kivuntefila';
  var KIVUN_LABEL = 'כיוון תפילה';
  // The host answers `error.not_found` when the plugin isn't installed and
  // `permission_denied` (Permission denied: plugin.open_other) without the grant.
  function kivunErrorMessage(err) {
    var msg = rpcErrorText(err), cat = errCategory(err);
    if (cat === 'not_found' || /not_found/.test(msg)) {
      return 'תוסף "כיוון תפילה" אינו מותקן. ניתן להתקין אותו מחנות התוספים של אוצריא.';
    }
    if (cat === 'permission' || /permission_denied|open_other/.test(msg)) {
      return 'אין הרשאה לפתיחת תוסף אחר. אשרו "פתיחת תוסף אחר" בהגדרות → כלים → סידורון → ניהול הרשאות.';
    }
    return 'לא ניתן היה לפתוח את "כיוון תפילה"' + (msg ? ' (' + msg + ')' : '') + '.';
  }
  async function openKivunTefila() {
    var btn = document.getElementById('btn-kivun');
    if (btn) btn.disabled = true;                 // a double click opens it once
    var err = (await callWithError('plugin.openOther', { pluginId: KIVUN_ID })).error;
    if (btn) btn.disabled = false;
    if (!err) return;
    // Uninstalled since the last check — stop offering a button that can't work.
    if (btn && (errCategory(err) === 'not_found' || /not_found/.test(rpcErrorText(err)))) btn.hidden = true;
    call('ui.showError', { message: kivunErrorMessage(err) });
  }
  // The button starts hidden (index.html), so the many users without the plugin
  // never see it flash in. It is shown when the plugin is installed — or when
  // the host can't tell us, and then a click reports the real reason. A missing
  // grant keeps it visible with a hint; the grant list is asked fresh each time,
  // since plugin.boot's copy goes stale when the user toggles it (no reload).
  // There is no install/uninstall event, so the installed-list check (2 RPCs)
  // runs on boot and on plugin.resumed only, debounced (scheduleKivunUpdate) —
  // never on every focus/visibility flip. Permission changes arrive with their
  // own event (plugin.permissions_changed) carrying the new list, so they need no
  // RPC at all (applyGrantedPermissions). kivunSeq drops answers that arrive after
  // a newer check.
  // Nothing runs before boot(): until plugin.boot the SDK rejects every call
  // ("not ready"), which would read as "can't tell" and flash the button in.
  var kivunSeq = 0, kivunReady = false, kivunTimer = null;
  var KIVUN_DEBOUNCE_MS = 500;
  function scheduleKivunUpdate() {
    if (liveSuspended || !kivunReady) return;
    if (kivunTimer !== null) clearTimeout(kivunTimer);
    kivunTimer = setTimeout(function () { kivunTimer = null; updateKivunButton(); }, KIVUN_DEBOUNCE_MS);
  }
  // The button's tooltip names the missing "פתיחת תוסף אחר" grant.
  function setKivunLabel(granted) {
    var btn = document.getElementById('btn-kivun');
    if (!btn || liveSuspended) return;
    var label = !Array.isArray(granted) || granted.indexOf('plugin.open_other') >= 0
      ? KIVUN_LABEL
      : KIVUN_LABEL + ' — נדרשת הרשאה: "פתיחת תוסף אחר"';
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }
  // A new grant list (plugin.permissions_changed, or a fresh app.getGrantedPermissions).
  function applyGrantedPermissions(granted) {
    if (!Array.isArray(granted)) return;
    // An explicit permission event is newer than any outstanding resume poll.
    kivunSeq++;
    setGrantedPermissions(granted);   // keep the shortcut/te'amim hints fresh too
    setKivunLabel(granted);
  }
  async function updateKivunButton() {
    var btn = document.getElementById('btn-kivun');
    if (!btn || liveSuspended || !kivunReady || !hasOtzaria()) return;
    var seq = ++kivunSeq;
    var res = await Promise.all([call('plugin.listInstalled'), call('app.getGrantedPermissions')]);
    if (liveSuspended || seq !== kivunSeq) return;
    var list = res[0], granted = res[1] && res[1].permissions;
    // 0.9.97+743 lists plugins as { name, version } only — no pluginId to match,
    // so such a list counts as "can't tell", not as "not installed".
    var known = Array.isArray(list) &&
      (list.length === 0 || list.some(function (p) { return p && typeof p.pluginId === 'string'; }));
    btn.hidden = known && !list.some(function (p) { return p && p.pluginId === KIVUN_ID; });
    if (Array.isArray(granted)) setGrantedPermissions(granted);   // keep the shortcut/te'amim hints fresh too
    setKivunLabel(granted);
  }

  /* ────────────── Panels (modal dialogs) ────────────── */
  // The panels are role="dialog" aria-modal: opening moves focus inside, Tab/Shift+Tab
  // cycle within the open panel, and closing returns focus to the control that opened it.
  var PANEL_OPENERS = { 'panel-nav': 'btn-nav', 'panel-zmanim': 'btn-zmanim', 'panel-settings': 'btn-settings' };
  var panelOpener = null;           // the element to give focus back to on close
  var FOCUSABLE = 'button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';
  function openPanelEl() { return document.querySelector('.panel.open'); }
  function focusableIn(root) {
    return Array.prototype.filter.call(root.querySelectorAll(FOCUSABLE), function (el) {
      return !el.disabled && !el.closest('[hidden]');
    });
  }
  // Close without touching focus (togglePanel uses it to swap one panel for another).
  function hidePanels() {
    var open = document.querySelectorAll('.panel.open');
    for (var i = 0; i < open.length; i++) open[i].classList.remove('open');
    var bd = document.getElementById('backdrop'); if (bd) bd.classList.remove('open');
    return open.length > 0;
  }
  function closeAllPanels() {
    var wasOpen = hidePanels();
    var opener = panelOpener; panelOpener = null;
    if (wasOpen && opener && opener.isConnected && !opener.hidden && opener.focus) opener.focus();
  }
  function focusIntoPanel(p) {
    var body = p.querySelector('.panel-body');
    var first = (body && focusableIn(body)[0]) || p.querySelector('.panel-title');
    if (!first) return;
    first.focus();
    // A panel that only just became visible may not take focus in the same frame.
    if (!p.contains(document.activeElement)) setTimeout(function () { if (p.classList.contains('open')) first.focus(); }, 50);
  }
  function togglePanel(panelId) {
    var p = document.getElementById(panelId); if (!p || liveSuspended) return;
    var wasOpen = p.classList.contains('open');
    if (wasOpen) { closeAllPanels(); return; }
    var active = document.activeElement;
    var opener = (active && active !== document.body && !active.closest('.panel') && active) ||
      document.getElementById(PANEL_OPENERS[panelId]);
    hidePanels();
    p.classList.add('open'); document.getElementById('backdrop').classList.add('open');
    panelOpener = opener;
    focusIntoPanel(p);
  }
  // Escape closes; Tab stays inside the open panel.
  function onPanelKeydown(e) {
    if (e.key === 'Escape') { closeAllPanels(); return; }
    if (e.key !== 'Tab') return;
    var p = openPanelEl(); if (!p) return;
    var items = focusableIn(p);
    if (!items.length) { e.preventDefault(); return; }
    var first = items[0], last = items[items.length - 1], active = document.activeElement;
    if (!p.contains(active) || active === p.querySelector('.panel-title')) {
      e.preventDefault(); (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  }

  /* ────────────── Load / save settings ────────────── */
  // What each stored setting may hold — anything else (a hand-edited or
  // older-format value) is ignored and the default stays. Stored key names and
  // formats are unchanged, so existing users' data loads as before.
  function oneOf(list) { return function (v) { return list.indexOf(v) >= 0 ? v : undefined; }; }
  var STORED_SETTINGS = {
    nusach: oneOf(NUSACHIM.map(function (n) { return n.id; })),
    emVersion: oneOf(EM_VERSIONS.map(function (v) { return v[0]; })),
    gender: oneOf(['male', 'female']),
    withMinyan: function (v) { return typeof v === 'boolean' ? v : undefined; },
    teamim: function (v) { return v === true; },
    purimDate: oneOf(['fourteenth', 'fifteenth', 'both']),
    divineName: function (v) { return isDivineName(v) ? v : undefined; },
    fontSize: function (v) { return isFinite(parseInt(v, 10)) ? v : undefined; },   // clamped by applyFontSize
    // Goes into a CSS custom property → plain family-name characters only.
    // A family no longer offered ('David', 'TaameyFrankCLM', …) migrates to the default ('').
    fontFamily: function (v) {
      if (typeof v !== 'string' || !/^[A-Za-z0-9 _-]{0,64}$/.test(v)) return undefined;
      return FONT_CHOICES.some(function (c) { return c[0] === v; }) ? v : '';
    },
    textWidth: function (v) { v = String(v); return ['600', '760', '920', 'full'].indexOf(v) >= 0 ? v : undefined; },
    service: function (v) { return typeof v === 'string' && serviceById(v) ? v : undefined; },
  };
  async function loadSettings() {
    // 'isInIsrael' is intentionally absent — it's derived from Otzaria's
    // selected city (see readLocation), not stored as a manual preference.
    var keys = Object.keys(STORED_SETTINGS);
    // Read in parallel — one round trip instead of ten before the first paint.
    // (storageGet never rejects: call() turns a failure into null.)
    var values = await Promise.all(keys.map(storageGet));
    // STATE.divineName starts as 'yy', which would pass the validity check even when
    // nothing was ever stored — clear it so "never chosen" is told apart.
    STATE.divineName = null;
    keys.forEach(function (k, i) {
      if (values[i] == null) return;
      var v = STORED_SETTINGS[k](values[i]);
      if (v !== undefined) { STATE[k] = v; storedValues[k] = values[i]; }
    });
    // Migrated font family: write the default back so the stored value stays valid.
    var fi = keys.indexOf('fontFamily');
    if (typeof values[fi] === 'string' && values[fi] !== '' && STATE.fontFamily === '') storageSet('fontFamily', '');
    // First run only (no stored size): start from the size chosen in Otzaria.
    if (STATE.themeFontSize && STORED_SETTINGS.fontSize(values[keys.indexOf('fontSize')]) === undefined) {
      STATE.fontSize = STATE.themeFontSize;
    }
    STATE.teamim = STATE.teamim === true;
    if (window.SiduronTeamim) window.SiduronTeamim.setEnabled(STATE.teamim);
    if (!isDivineName(STATE.divineName)) STATE.divineName = null;
    if (!STATE.divineName) {
      // No style stored yet. Honour the old boolean setting (censorNames) if it
      // exists, otherwise follow Otzaria's own "הצגת שם הקודש" preference
      // (app.getDivineNamesDisplay, falling back to the legacy settings key); the
      // default style is two yods, as printed in siddurim.
      var legacy = await storageGet('censorNames');
      if (legacy === false) STATE.divineName = 'source';
      else if (legacy === true) STATE.divineName = 'yy';
      else {
        followHostDivineName = true;       // until the user picks a style of their own
        await onHostDivineNameChanged();
      }
    }
  }
  // Otzaria's `holyName` display choice (app.getDivineNamesDisplay, 0.9.98.1) →
  // the plugin's style. The plugin offers four styles, so most map one to one;
  // 'kufKuf' (יקוק) has no counterpart here and maps to the default two yods.
  var HOST_HOLY_NAME_STYLE = {
    asIs: 'source', hehApostrophe: 'hashem', doubleYod: 'yy', daletDalet: 'yedovid', kufKuf: 'yy',
  };
  var followHostDivineName = false, divineNamePromise = null;
  async function hostDivineNameStyle() {
    try {
      var d = await call('app.getDivineNamesDisplay');
      var style = d && typeof d.holyName === 'string' &&
        Object.prototype.hasOwnProperty.call(HOST_HOLY_NAME_STYLE, d.holyName) && HOST_HOLY_NAME_STYLE[d.holyName];
      if (style) return style;
    } catch (e) { /* fall through to the legacy key */ }
    // Older host / unexpected answer: the old boolean preference.
    var hostReplaces = await call('settings.get', { key: 'key-replace-holy-names' });
    return hostReplaces === false ? 'source' : 'yy';
  }
  // Otzaria's text-display policy changed (settings.changed 'key-text-display-policy'):
  // a plugin style the user never chose follows it.
  function onHostDivineNameChanged() {
    if (!followHostDivineName) return Promise.resolve(STATE.divineName);
    divineNameDirty = true;
    if (liveSuspended) return Promise.resolve(STATE.divineName);
    if (!divineNamePromise) {
      divineNamePromise = Promise.resolve().then(drainDivineName).then(function (style) {
        divineNamePromise = null;
        if (divineNameDirty && !liveSuspended && followHostDivineName) return onHostDivineNameChanged();
        return style;
      }, function (err) { divineNamePromise = null; throw err; });
    }
    return divineNamePromise;
  }
  async function drainDivineName() {
    // One active host read plus the latest pending policy, shared with boot.
    // A late answer cannot overwrite a newer event or an explicit user choice.
    while (divineNameDirty && !liveSuspended && followHostDivineName) {
      divineNameDirty = false;
      var revision = lifecycleRevision;
      var style = await hostDivineNameStyle();
      if (!followHostDivineName) break;
      if (liveSuspended || revision !== lifecycleRevision) { divineNameDirty = true; continue; }
      if (divineNameDirty || style === STATE.divineName) continue;
      STATE.divineName = style;
      if (liveReady) {
        buildSettings();
        if (STATE.service) openService(STATE.service, true);
      }
    }
    return STATE.divineName;
  }
  function isDivineName(v) {
    for (var i = 0; i < DIVINE_NAMES.length; i++) if (DIVINE_NAMES[i][0] === v) return true;
    return false;
  }

  /* ────────────── Boot ────────────── */
  function wireUi() {
    var kivunBtn = document.getElementById('btn-kivun'); if (kivunBtn) kivunBtn.onclick = openKivunTefila;
    document.getElementById('btn-zmanim').onclick = function () { togglePanel('panel-zmanim'); };
    document.getElementById('btn-nav').onclick = function () { renderNavList(true); togglePanel('panel-nav'); };
    document.getElementById('btn-settings').onclick = function () { buildSettings(true); togglePanel('panel-settings'); };
    var bd = document.getElementById('backdrop'); if (bd) bd.onclick = closeAllPanels;
    var closers = document.querySelectorAll('[data-close]');
    for (var i = 0; i < closers.length; i++) closers[i].onclick = closeAllPanels;
    document.addEventListener('keydown', onPanelKeydown);
    document.getElementById('fs-dec').onclick = function () { changeFont(-1); };
    document.getElementById('fs-inc').onclick = function () { changeFont(1); };

    // Collapse the header (tabs + badges) on scroll, surfacing the compact
    // prayer title — gives the text more vertical room while reading.
    // Direction-aware: scrolling DOWN collapses, scrolling UP (even slightly)
    // restores it immediately — no need to return to the very top.
    var sc = document.getElementById('reader-scroll');
    if (sc) wireHeaderCollapse(sc);
  }

  // Collapsing the header makes #reader-scroll taller, so its largest scrollTop
  // shrinks. At the end of a prayer the browser then moves scrollTop back by
  // itself; read as "the reader scrolled up", that expanded the header again,
  // which shrank the reader, and the next wheel step collapsed it — a jitter
  // at the bottom. The same happened with the elastic overscroll on macOS.
  // So: a scroll while the reader's height is changing (the header's .2s
  // transition) is layout, not the reader — it only resets the baseline; the
  // position is clamped to the real range (overscroll); and the header does
  // not collapse when the text is too short to stay scrolled after collapsing.
  var HEADER_SETTLE_MS = 260;          // the header's .2s transition + a frame
  var COLLAPSE_MIN_OVERFLOW = 48;      // px still scrollable after collapsing
  function clockMs() {
    return window.performance && performance.now ? performance.now() : new Date().getTime();
  }
  // Height the reader gains when the header collapses: the badges and tabs with their margins.
  function collapsibleHeight() {
    var h = 0;
    ['hdr-badges', 'tabs'].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      var cs = window.getComputedStyle ? getComputedStyle(el) : null;
      h += el.offsetHeight + (cs ? (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0) : 0);
    });
    return h;
  }
  function wireHeaderCollapse(sc) {
    var collapsed = false, lastTop = 0, settleUntil = 0;
    sc.addEventListener('scroll', function () {
      var client = sc.clientHeight, height = sc.scrollHeight, top = sc.scrollTop;
      // No layout (a test DOM) reports 0 for both — then the raw value is all there is.
      if (height) top = Math.max(0, Math.min(top, height - client));
      var now = clockMs(), delta = top - lastTop;
      // Moving up and landing exactly on the end is never the reader scrolling
      // (scrolling up leaves the end): the browser pulled scrollTop back because
      // the reader grew or the text shrank (a <details> closed), or the elastic
      // bounce returned. (Idea from the fix in PR #6.)
      var pulledBack = delta < 0 && height && top >= height - client - 1;
      if (now < settleUntil || pulledBack) { lastTop = top; return; }
      var should = collapsed;
      if (top <= 36) {
        should = false;          // near the top → always expanded
      } else if (delta > 4) {
        should = true;           // scrolling down → collapse
      } else if (delta < -4) {
        should = false;          // scrolling up → expand
      }
      if (should && !collapsed && height && height - client - collapsibleHeight() < COLLAPSE_MIN_OVERFLOW) should = false;
      if (should !== collapsed) {
        collapsed = should;
        document.body.classList.toggle('scrolled', should);
        settleUntil = now + HEADER_SETTLE_MS;
      }
      lastTop = top;
    }, { passive: true });
  }

  // Standalone (no Otzaria): inject a date simulator bar for QA/preview.
  function injectDevBar() {
    if (document.getElementById('dev-bar')) return;
    var bar = document.createElement('div');
    bar.id = 'dev-bar';
    bar.className = 'dev-bar';
    var iso = STATE.date ? STATE.date.toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
    bar.innerHTML = '<span class="dev-bar-label">תאריך (תצוגה):</span>' +
      '<input type="date" id="dev-date" value="' + iso + '">';
    document.body.appendChild(bar);
    document.getElementById('dev-date').onchange = function () {
      if (this.value) window.SiduronApp.setDate(this.value);
    };
  }

  var standaloneLiveWired = false, bootPromise = null, bootDirty = false;
  function boot() {
    if (liveSuspended) { bootDirty = true; return Promise.resolve(); }
    if (bootPromise) return bootPromise;
    bootDirty = false;
    bootPromise = doBoot().then(function () {
      bootPromise = null;
      if (bootDirty && !liveSuspended) return boot();
    });
    return bootPromise;
  }
  async function doBoot() {
    var revision = lifecycleRevision;
    function stale() {
      if (liveSuspended || revision !== lifecycleRevision) { bootDirty = true; return true; }
      return false;
    }
    try {
      kivunReady = true;
      updateKivunButton();          // not awaited — runs alongside the data load
      await loadSettings();
      if (stale()) return;
      applyFontSize(STATE.fontSize);
      applyFont();
      applyWidth();
      await refreshDate();
      if (stale()) return;
      if (!hasOtzaria()) injectDevBar();
      // Open on the prayer that fits the time of day (עלות השחר–חצות שחרית,
      // חצות–שקיעה מנחה, שקיעה–עלות השחר מעריב) whenever the host shows "now".
      // When the user picked another date in the calendar the time of day means
      // nothing, so the remembered service is kept (and the time pick is only the
      // fallback when nothing was saved).
      if (restoredView) {
        // Page reloaded by the host (evicted tab, crash, update) — back to the open view.
        STATE.service = restoredView.service;
        STATE.extra = restoredView.extra;
        restoredView = null;
      } else if (isLiveDay() || !STATE.service) STATE.service = pickServiceByTime(STATE.times);
      buildSettings();
      openService(STATE.service || 'shacharit');
      liveReady = true;
      startLive();
      // Without Otzaria (standalone preview) there is no plugin.resumed, so the
      // page's own visibility/focus events stand in for it.
      if (!hasOtzaria() && !standaloneLiveWired) {
        standaloneLiveWired = true;
        document.addEventListener('visibilitychange', function () { if (!document.hidden) liveTick(); });
        window.addEventListener('focus', liveTick);
      }
    } catch (e) {
      console.warn('[siduron] boot failed:', e);
      if (stale()) return;
      var contentEl = document.getElementById('content');
      showState(contentEl, 'error', 'לא ניתן היה לטעון את הסידור',
        { message: 'נסו שוב. אם זה חוזר — פתחו את התוסף מחדש.' },
        function () { showState(contentEl, 'loading', 'טוען…'); boot(); });
    }
  }

  /* ────────────── Init ────────────── */
  function onReady(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }
  onReady(wireUi);

  if (typeof window.Otzaria !== 'undefined' && window.Otzaria.on) {
    window.Otzaria.on('plugin.boot', function (payload) {
      if (payload && payload.app && payload.app.platform) STATE.platform = payload.app.platform;
      if (payload && payload.app && typeof payload.app.version === 'string') STATE.appVersion = payload.app.version;
      if (payload && payload.plugin && typeof payload.plugin.version === 'string') STATE.pluginVersion = payload.plugin.version;
      if (payload && Array.isArray(payload.permissions)) setGrantedPermissions(payload.permissions);
      restoredView = parseRestoreState(payload && payload.restore);
      applyTheme(payload && payload.theme);
      boot();
    });
    window.Otzaria.on('theme.changed', applyTheme);
    // The plugin follows TODAY, not Otzaria's calendar selection, so
    // calendar.date_changed is deliberately not handled.
    window.Otzaria.on('plugin.suspended', onSuspended);
    window.Otzaria.on('plugin.resumed', function () { onResumed(); if (kivunReady) scheduleKivunUpdate(); });
    // Needs `events.subscribe:plugin.permissions_changed` in the manifest; without
    // it the host never delivers the event and the grant list is simply refreshed
    // by the plugin.resumed check above instead.
    window.Otzaria.on('plugin.permissions_changed', function (e) {
      if (e && Array.isArray(e.permissions)) applyGrantedPermissions(e.permissions);
    });
    window.Otzaria.on('settings.changed', function (e) {
      // The selected city lives in the calendar state; changing it re-derives
      // our location + ארץ-ישראל and can flip flags (tefillin, mussaf, …),
      // so recompute everything just like a date change.
      if (e && e.key === 'key-selected-city') refreshAndRerender();
      if (e && e.key === 'key-text-display-policy') onHostDivineNameChanged();
    });
  } else {
    // Standalone (dev / browser preview) — boot when the DOM is ready.
    onReady(boot);
  }

  // Expose a tiny dev API for the standalone preview harness.
  window.SiduronApp = {
    setDate: function (iso) {
      var d = parseIso(iso);
      if (!d) return;
      STATE.date = d;
      rerender();
    },
    // Simulate Otzaria's selected city (no SDK in standalone) — derives the
    // location label + ארץ-ישראל from the same table the host uses.
    setCity: function (city) {
      var byCity = (window.SIDURON_LOCATIONS && window.SIDURON_LOCATIONS.byCity) || {};
      STATE.city = city || null;
      STATE.country = STATE.city ? (byCity[STATE.city] || null) : null;
      STATE.isInIsrael = STATE.country ? (STATE.country === ISRAEL_COUNTRY) : true;
      rerender();
      renderZmanim();
      buildSettings();
    },
    state: STATE,
    // Pure helpers, exported for the test harness (tools/test-*.js).
    _internals: {
      maarivDateFor: maarivDateFor,
      hostDayAdvanced: hostDayAdvanced,
      setCustomDate: setCustomDate,
      liveStale: liveStale,
      refreshDate: refreshDate,
      renderDivineName: renderDivineName,
      applyDivineName: applyDivineName,
      divineNames: DIVINE_NAMES,
      shabbatServiceKey: shabbatServiceKey,
      yomtovServiceKey: yomtovServiceKey,
      pickServiceByTime: pickServiceByTime,
      shortcutErrorMessage: shortcutErrorMessage,
      reportDiagnostics: reportDiagnostics,
      reportDetails: reportDetails,
      reportErrorMessage: reportErrorMessage,
      kivunErrorMessage: kivunErrorMessage,
      updateKivunButton: updateKivunButton,
      maarivNightLabel: maarivNightLabel,
      setPrayerDays: setPrayerDays,
      flagsForService: flagsForService,
    },
  };
})();
