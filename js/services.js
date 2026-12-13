/* services.js — renders the MAIN services (שחרית/מנחה/ערבית, with מוסף/שבת
 * folded in) for עדות המזרח / ספרד / אשכנז from window.SIDURON_SERVICES
 * (built by tools/build-services.js from the Tfilon corpus).
 *
 * Each service is a flat list of segments {kind, text, cond[]} where cond[] are
 * Tfilon condition tags. We evaluate them here against the day's flags
 * (js/calendar.js) so the siddur shows exactly today's text — weekday vs שבת,
 * מוסף on its days, the right seasonal ברכה (טל/גשם), תחנון / הלל / קריאת התורה
 * only when said, the correct fast's סליחות, etc.
 *
 * Output mirrors SiduronRender/SiduronExtras: { html, nav } with nav = section
 * headers for jump-to-section.
 */
(function (global) {
  'use strict';

  function data() { return global.SIDURON_SERVICES; }
  function esc(s) { return (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  // The seforim.db corpora (שבת / יום טוב) print like a siddur: variant notes in
  // <em> ("בראש השנה:", "בעש"ת המלך") and line breaks as <br>. Everything is
  // escaped first; only these exact tags (and <b>) are put back, so they render
  // as a muted note / a line break instead of showing up as literal "<em>".
  var KEPT_TAGS = /&lt;(\/?(?:b|em))&gt;|&lt;br\s*\/?&gt;/g;
  function escKeepBold(s) {
    // Most prayer lines contain no markup. Skip the replacement passes
    // without caching another copy of the corpus or changing bold handling.
    if (s && s.indexOf('&') < 0 && s.indexOf('<') < 0 && s.indexOf('>') < 0) return s;
    return esc(s).replace(KEPT_TAGS, function (m, tag) { return tag ? '<' + tag + '>' : '<br>'; });
  }

  // Tags we couldn't map are logged once (dev aid) so coverage gaps surface.
  var _unknown = {};

  var DOW_FLAGS = [null, 'day_sunday', 'day_monday', 'day_tuesday', 'day_wednesday',
    'day_thursday', 'day_friday', 'day_shabbat'];

  // Map one Tfilon condition tag → boolean, given a flag lookup `has`.
  // Unknown tags default to TRUE (show) but are recorded in _unknown.
  function evalTag(tag, has) {
    switch (tag) {
      // ── גבורות: משיב הרוח ומוריד הגשם / מוריד הטל (boundary = Shemini Atzeret … Pesach) ──
      case 'winterTal': return has('mashiv_haruach');
      case 'summerTal': return !has('mashiv_haruach');
      // ── ברכת השנים: ותן טל ומטר / ותן ברכה (boundary = 7 Cheshvan / ז' בחו"ל … Pesach) ──
      // Distinct from גבורות — there's a ~5-week window (Shemini Atzeret→7 Cheshvan)
      // where it's משיב הרוח yet still ותן ברכה, so gate on tal_umatar, NOT mashiv_haruach.
      case 'winterBracha': return has('tal_umatar');
      case 'summerBracha': return !has('tal_umatar');
      // ── עשרת ימי תשובה ──
      case 'ayt': return has('aseret_yemei_teshuva');
      case 'noayt': case 'noAyt': return !has('aseret_yemei_teshuva');
      // ── שבת ──
      case 'shabbat': return has('shabbat');
      case 'noShabbat': return !has('shabbat');
      // ── מוסף ──
      case 'musaf': return has('musaf_day');
      case 'noMusaf': return !has('musaf_day');
      // ── ראש חודש ──
      case 'rh': return has('rosh_chodesh');
      // "ולכפרת פשע" במוסף ר"ח בשנה מעוברת (תפילון: leap בעדות המזרח,
      // kaparatPasha בספרד/אשכנז; תמיד יחד עם rh+musaf). הטווח — leap_keferat_pashay.
      case 'leap': case 'kaparatPasha': case 'leap_keferat_pashay': return has('leap_keferat_pashay');
      // ── תגים שמוסיף tools/apply-shabbat-fixes.js לקורפוס השבת (אינם מתפילון) ──
      case 'noRh': return !has('rosh_chodesh');
      case 'roshHashana': return has('rosh_hashanah');
      case 'noRoshHashana': return !has('rosh_hashanah');
      case 'noSucot': return !(has('sukkot') || has('chol_hamoed_sukkot'));
      // ── תשעה באב ──
      case 'tishaaBeav': case 'tishaaBeavFire': case 'fire': return has('tisha_beav');
      case 'noTishaaBeav': return !has('tisha_beav');
      // ── תעניות ──
      case 'taanit': case 'vaanenu': return has('fast_day');
      case 'noTaanit': return !has('fast_day');
      case '17tammuz': return has('fast_17_tammuz');
      case '10tevet': return has('fast_10_tevet');
      case 'gedalya': return has('fast_gedalia');
      case 'noGedalya': return !has('fast_gedalia');
      case 'ester': return has('fast_esther');
      case '11tishrei': return has('day_after_yom_kippur');
      // ── מועדים ──
      case 'chanuka': return has('chanukah');
      case 'chanuka1': return has('chanukah_day_1');
      case 'purim': return has('purim');
      case 'megilatEster': return has('purim');
      case 'pesach': return has('pesach') || has('chol_hamoed_pesach');
      case 'sucot': return has('sukkot') || has('chol_hamoed_sukkot');
      case 'hoshanaRaba': case 'hoshanaraba': case 'HoshanaRaba': return has('hoshana_raba');
      case 'noHoshanaRaba': case 'noHoshanaraba': return !has('hoshana_raba');
      // הושענות לפי יום סוכות (sukkot_day_N מחושב ב-calendar.js: 1 = ט"ו בתשרי … 7 = הושענא רבה)
      case 'sukkotDay1': case 'sukkotDay2': case 'sukkotDay3': case 'sukkotDay4':
      case 'sukkotDay5': case 'sukkotDay6': case 'sukkotDay7': return has('sukkot_day_' + tag.charAt(9));
      case 'lulav_shehecheyanu': return has('lulav_day');
      case 'omer': return has('omer_period');
      // ── הלל ──
      case 'fullHallel': return has('full_hallel');
      case 'hallel': return has('full_hallel') || has('half_hallel');
      // ── קריאת התורה ──
      case 'tora': return has('kriat_hatorah');
      case 'noTora': return !has('kriat_hatorah');
      case 'monThu': return has('monday_thursday');
      case 'noMonThu': return !has('monday_thursday');
      case 'monThuTachanun': case 'lErechApayim': return has('monday_thursday') && !has('skip_tachanun');
      // ── תחנון / סליחות ──
      case 'shacharitTachanun': return !has('skip_tachanun');
      case 'noShacharitTachanun': return has('skip_tachanun');
      case 'minchaTachanun': return !has('skip_tachanun_mincha');
      case 'noMinchaTachanun': return has('skip_tachanun_mincha');
      case 'lamnatzeach': return !has('skip_tachanun');     // למנצח … יענך before תחנון
      case 'noSlichot': return true;
      // סליחות בה"ב (שני-חמישי-שני אחרי סוכות/פסח) — מנהג משתנה בין קהילות:
      // מוצגות רק אם קיים טקסט בקורפוס (ראו bahabSegs) ורק ביום הרלוונטי.
      case 'bahabSheniKama': return has('bahab_sheni_kama');
      case 'bahabChamishi': return has('bahab_chamishi');
      case 'bahabSheniBatra': return has('bahab_sheni_batra');
      // ── מזמורי פתיחה ──
      case 'toda': return !has('skip_mizmor_letodah');      // מזמור לתודה
      // ── שיר של יום placement (avoid showing it twice) ──
      case 'shirShelYomAtEnd': return !has('musaf_day');
      case 'shirOpenD': return has('musaf_day');
      case 'ShirOpenND': return !has('musaf_day');
      // ── ימי השבוע (שיר של יום) ──
      case 'sun': return has('day_sunday');
      case 'mon': return has('day_monday');
      case 'tue': return has('day_tuesday');
      case 'wed': return has('day_wednesday');
      case 'thu': return has('day_thursday');
      case 'fri': return has('day_friday');
      case 'noFri': return !has('day_friday');
      // ── מיקום / ארץ ──
      case 'chul': return has('not_in_israel');
      case 'israel': return has('in_israel');
      case 'ledavid': return has('ladavid_season');
      case 'tfilin': return !has('skip_tefillin');
      // ── יום כיפור ──
      case 'kipur': case 'avinu_malkenu_kipur': return has('yom_kippur');
      // ── מוצאי שבת (ערבית): אתה חוננתנו + ויהי נועם / הבדלה ──
      // ערבית נאמרת בכניסת היום, ולכן ערבית של מוצאי שבת היא הערבית של יום
      // ראשון — ראו motzaei_shabbat ב-calendar.js ואת בחירת יום הערבית ב-app.js.
      // TODO: also treat מוצאי יום טוב.
      case 'chonantanu': case 'havdala': return has('motzaei_shabbat');
      case 'noChonantanu': return !has('motzaei_shabbat');
      // ── kedusha wording variants — structural, always present in context ──
      case 'kadosh': case 'em_kadosh': return true;
      // ── personal / optional inserts hidden by default ──
      case 'doctor': return false;                           // מי שברך לחולה (personal addition)
      // ── occasions we deliberately omit / can't yet detect → hide ──
      case 'atzmaut': case 'zikaron': return false;          // State/IDF additions (content policy)
      case 'yerushalayim': return false;                     // TODO: Jerusalem-specific text
      case 'purim_meshulash_tachanun_message': return false;
      default:
        // dowNNN — today's weekday is one of the digits (1 = יום א' … 7 = שבת);
        // used by the Ashkenaz הושענות variants ("כשחל ביום ג', ד', או ו'").
        if (/^dow[1-7]+$/.test(tag)) {
          for (var di = 3; di < tag.length; di++) if (has(DOW_FLAGS[+tag.charAt(di)])) return true;
          return false;
        }
        if (!_unknown[tag]) { _unknown[tag] = true; if (global.console) console.log('[services] unmapped condition tag:', tag); }
        return true;
    }
  }
  function condPasses(cond, has) {
    for (var i = 0; i < (cond || []).length; i++) if (!evalTag(cond[i], has)) return false;
    return true;
  }
  function makeHas(dayFlags) {
    var set = {};
    (dayFlags && dayFlags.flags || []).forEach(function (f) { set[f] = true; });
    return function (f) { return !!set[f]; };
  }

  /* ────────────── תפילה ללא מניין ──────────────
   * The Tfilon corpus (and the seforim.db Shabbat/Yom-Tov corpora) carry no
   * "with minyan" condition tag, so the מניין preference has to be applied here.
   * Whatever needs a מניין of ten is dropped and replaced by one muted note, so
   * the reader sees *why* a familiar section is missing instead of a silent hole.
   *
   * Three rules, in order of reliability:
   *   1. Section headers that are minyan-only (חזרת הש"ץ, קדושה, קריאת התורה …).
   *      The skip runs until the next header that is NOT minyan-only — this is
   *      essential, because the tail of חזרת הש"ץ (שים שלום) sits under the
   *      ברכת כהנים header, not under a header of its own.
   *   2. קדיש — the opening line plus the segments continuing it. Continuation
   *      phrases only count while a קדיש run is open, so "עושה שלום במרומיו"
   *      at the end of the עמידה is never swallowed.
   *   3. Lines spoken by the חזן / הקהל (ברכו and its response, וחוזר החזן …),
   *      plus the "חזן:" / "קהל וחזן:" labels that introduce a dropped line.
   */
  // Header text (nikud/quotes stripped) → the label shown in the note.
  var MINYAN_ONLY_SECTIONS = {
    'חזרת השץ': 'חזרת הש״ץ',
    'קדושה': 'קדושה',
    'מודים דרבנן': 'מודים דרבנן',
    'ברכת כהנים': 'ברכת כהנים',
    'הוצאת ספר תורה': 'קריאת התורה',
    'קריאת התורה': 'קריאת התורה',
    'סדר קריאת התורה בשבת': 'קריאת התורה',
    'סדר קריאת התורה': 'קריאת התורה',
    'הפטרה': 'הפטרה',
    'ברכות ההפטרה': 'הפטרה',
    'הכנסת ספר תורה': 'הכנסת ספר תורה',
    'ברכת הגומל': 'ברכת הגומל',
    'הכרזת ראש חדש': 'הכרזת ראש חודש',
    'הכרזת תענית': 'הכרזת תענית',
    'מי שברך לקהל': 'מי שברך לקהל',
    'סדר זבד הבת': 'זבד הבת',
    'לשבת חתן': 'שבת חתן',
  };
  // קדיש: the opening line (possibly behind a short label such as "קדיש יתום"
  // or "חזן") and the lines that continue it.
  var KADDISH_OPEN_RE = /^.{0,30}?יתגדל ויתקדש/;
  var KADDISH_CONT_RE = /^(?:לעלא|על ישראל ועל רבנן|יהא שלמא רבא|עושה שלום במרומיו|תתקבל|יהא שמה רבא|יתברך וישתבח|ואמרו אמן|יהי שם יהוה מברך)/;
  // A short instruction that merely *names* a קדיש ("חצי קדיש", "קדיש תתקבל",
  // "ואומרים קדיש על ישראל"). The length guard keeps real halachic notes that
  // happen to mention קדיש from being treated as the קדיש itself.
  var KADDISH_LABEL_RE = /קדיש/;
  // A line said by the חזן or answered by the ציבור. Hebrew letters are not \w,
  // so the boundary after the role name must be spelled out — \b never matches
  // between a Hebrew letter and a space.
  var CHAZAN_LINE_RE = /^(?:ואומרים|ואומר|ויאמר|וחוזר|ועונים|אומרים|אומר|וקורא|מכריז)?\s*(?:ה?חזן|ה?קהל|ה?ציבור|ה?שץ|שליח הציבור|הכהנים)(?=\s|$)/;
  // ברכו and its response. Matched anywhere inside a SHORT segment, so wrappers
  // like "ואומר החזן ברכו…" / "העולה מברך ברכו…" are covered, while the phrase
  // inside a long passage (e.g. "שיר המעלות … הנה ברכו את ה'") is not.
  var BARCHU_RE = /ברכו את (?:יהוה|השם|ה|הי) המברך|ברוך (?:יהוה|השם|ה|הי) המברך לעולם ועד/;
  var BARCHU_MAX_LEN = 60;

  // Strip HTML tags, nikud/te'amim and Hebrew punctuation → a comparable key.
  function plain(s) {
    return String(s == null ? '' : s)
      .replace(/<[^>]*>/g, ' ')
      .replace(/\p{Mn}/gu, '')
      .replace(/[׳״'"״,:.־׀׃׳״()\[\]]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  // Source segments are immutable while resident. Weak keys let the loader
  // release their classifications together with an evicted corpus. Keep only
  // small flags/labels, never a second, normalized copy of the prayer text.
  var minyanTypes = new WeakMap(), minyanPlans = new WeakMap();
  var headerInfo = new WeakMap(), avinuBlocks = new WeakMap(), avinuLines = new WeakMap();
  var KADDISH_LABEL = 1, KADDISH_OPEN = 2, KADDISH_CONT = 4, BARCHU = 8, CHAZAN = 16;
  function classifyMinyan(s, txt) {
    return (s.kind === 'instruction' && txt.length <= 60 && KADDISH_LABEL_RE.test(txt) ? KADDISH_LABEL : 0) |
      (KADDISH_OPEN_RE.test(txt) ? KADDISH_OPEN : 0) |
      (KADDISH_CONT_RE.test(txt) ? KADDISH_CONT : 0) |
      (txt.length <= BARCHU_MAX_LEN && BARCHU_RE.test(txt) ? BARCHU : 0) |
      (CHAZAN_LINE_RE.test(txt) ? CHAZAN : 0);
  }
  function infoForHeader(s) {
    var info = headerInfo.get(s);
    if (!info) {
      var txt = plain(s.text);
      info = { label: MINYAN_ONLY_SECTIONS[txt] || null,
        avinu: txt === AM_HEADER, minyan: classifyMinyan(s, txt) };
      headerInfo.set(s, info);
    }
    return info;
  }
  function minyanType(s) {
    if (s.kind === 'header') return infoForHeader(s).minyan;
    var type = minyanTypes.get(s);
    if (type === undefined) {
      type = classifyMinyan(s, plain(s.text));
      minyanTypes.set(s, type);
    }
    return type;
  }

  // Mark every segment that may only be said with a מניין.
  // Returns a byte mask and sparse notes — note[i] holds the label for
  // the first dropped segment of each run (the one that gets the muted line).
  function markMinyanOnly(segs) {
    var cached = minyanPlans.get(segs);
    if (cached) return cached;
    var drop = new Uint8Array(segs.length), note = {}, i, sectionSkip = null, inKaddish = false;

    for (i = 0; i < segs.length; i++) {
      var s = segs[i];

      if (s.kind === 'header') {
        var lbl = infoForHeader(s).label;
        inKaddish = false;
        if (lbl) {
          // A new minyan-only section: note it only when it opens a fresh run,
          // so consecutive minyan sections collapse into a single note.
          if (sectionSkip === null) note[i] = lbl;
          else if (sectionSkip !== lbl) note[i] = lbl;
          sectionSkip = lbl;
          drop[i] = true;
          continue;
        }
        sectionSkip = null;            // a normal header ends the skipped run
      }
      if (sectionSkip !== null) { drop[i] = true; continue; }

      var type = minyanType(s);
      if (type & KADDISH_LABEL) {
        drop[i] = true; inKaddish = true;
        note[i] = 'קדיש';
        continue;
      }
      if (type & KADDISH_OPEN) {
        drop[i] = true;
        if (!inKaddish) note[i] = 'קדיש';
        inKaddish = true;
        continue;
      }
      if (inKaddish && (type & KADDISH_CONT)) { drop[i] = true; continue; }
      inKaddish = false;

      if (type & BARCHU) {
        drop[i] = true; note[i] = 'ברכו'; continue;
      }
      // A PRAYER LINE said by the חזן or answered by the ציבור, with the role
      // inline ("וחוזר החזן: ה' אלהיכם אמת"). Rubric-only markers ("חזן:",
      // "קהל ואחריו שליח הציבור:") are left to the pass below, so a marker whose
      // text stays (e.g. inside סליחות) keeps its heading.
      if (s.kind !== 'header' && s.kind !== 'instruction' && (type & CHAZAN)) {
        drop[i] = true;
        continue;
      }
    }

    // A bare "חזן:" / "קהל וחזן:" label is only meaningful together with the
    // line it introduces; drop it when that line is dropped.
    for (i = segs.length - 2; i >= 0; i--) {
      if (drop[i] || segs[i].kind !== 'instruction') continue;
      if (drop[i + 1] && (minyanType(segs[i]) & CHAZAN)) drop[i] = true;
    }
    // Notes deliberately stay on their own segment: the renderer collects them
    // per dropped run, and each note is announced only if THAT segment's cond
    // applies today (moving a note elsewhere would announce e.g. הפטרה של תשעה
    // באב on an ordinary Monday).
    var plan = { drop: drop, note: note };
    minyanPlans.set(segs, plan);
    return plan;
  }

  // Mirrors render.js: wrap the first visible word so it can be enlarged,
  // keeping leading whitespace/HTML tags as a prefix to preserve tag nesting.
  // A leading variant note (<em>בראש השנה:</em>) is not the first word of the
  // prayer: it is skipped, unless the line holds nothing else.
  function wrapFirstWord(html) {
    var m = /^(\s*(?:<em>[^<]*<\/em>\s*|<[^>]+>\s*)*)([^\s<]+)/.exec(html);
    if (!m) { return html; }
    return m[1] + '<span class="s-firstword">' + m[2] + '</span>' + html.slice(m[0].length);
  }

  function renderTextBlock(text, leadWord) {
    var lines = String(text == null ? '' : text).split('\n');
    var out = [];
    var didLead = false;
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (!t) { continue; }
      var h = escKeepBold(t);
      if (leadWord && !didLead) { h = wrapFirstWord(h); didLead = true; }
      out.push('<div class="s-line">' + h + '</div>');
    }
    return out.join('');
  }

  // Most Shabbat/Sfard source segments contain only one line. Put the block
  // and line classes on the same element instead of keeping an empty wrapper;
  // the first-word span and all text/formatting remain exactly the same.
  function renderPrayerText(text) {
    var t = String(text == null ? '' : text).trim();
    if (t && t.indexOf('\n') < 0) {
      return '<div class="s-seg s-line">' + wrapFirstWord(escKeepBold(t)) + '</div>';
    }
    return '<div class="s-seg">' + renderTextBlock(text, true) + '</div>';
  }

  function has(nusach, service) {
    var d = data();
    return !!dataKey('weekday', nusach, service) ||
      !!(d && d[nusach] && d[nusach][service] && d[nusach][service].length);
  }

  /* ────────────── אבינו מלכנו ──────────────
   * הקורפוס (Tfilon) מכיל כמה גרסאות של הקטע, מותנות בתחנון / עשי"ת / "noGedalya"
   * בצורה שמציגה אותו בכל יום חול עם תחנון, פעמיים בעשי"ת, ושני נוסחי כתבנו+זכרנו
   * וחדש+ברך יחד. לכן האיחוד נעשה כאן, לפי דגלי הלוח (calendar.js):
   *   • הקטע מוצג רק כש-avinu_malkeinu_ayt (עשי"ת, לא שבת, לא ערב יה"כ — חוץ
   *     משחרית ערב יוה"כ שחל בשישי) או avinu_malkeinu_fast (תענית ציבור — שחרית
   *     ומנחה), או ביום כיפור (בלוק kipur). לא בערבית, ולא במנחה של ערב שבת.
   *   • מוצגת גרסה אחת בלבד (הראשונה שתנאי הכותרת שלה מתקיימים).
   *   • "חדש עלינו"/"כתבנו" — בעשי"ת בלבד; "ברך עלינו"/"זכרנו" — בתענית בלבד.
   * Returns byte masks { skip, force } — force = line decided here, ignore its cond. */
  var AM_HEADER = 'אבינו מלכנו';
  var AM_ONLY_AYT_RE = /^אבינו מלכנו (?:חדש עלינו|כתבנו)/;
  var AM_ONLY_FAST_RE = /^אבינו מלכנו (?:ברך עלינו|זכרנו)/;
  function noTach(cond) { return (cond || []).filter(function (t) { return !/tachanun/i.test(t); }); }
  // Cache only the static block boundaries and wording alternatives. Whether
  // a block is said, its conditions and the chosen variant remain day-specific.
  function blocksForAvinu(segs) {
    var blocks = avinuBlocks.get(segs);
    if (blocks) return blocks;
    blocks = [];
    for (var i = 0; i < segs.length; i++) {
      if (segs[i].kind !== 'header' || !infoForHeader(segs[i]).avinu) continue;
      var j = i + 1;
      while (j < segs.length && segs[j].kind !== 'header') j++;
      blocks.push({ start: i, end: j, kipur: (segs[i].cond || []).indexOf('avinu_malkenu_kipur') >= 0 });
      i = j - 1;
    }
    avinuBlocks.set(segs, blocks);
    return blocks;
  }
  function infoForAvinu(s) {
    var info = avinuLines.get(s);
    if (!info) {
      var t = plain(s.text);
      info = { variant: AM_ONLY_AYT_RE.test(t) ? 1 : (AM_ONLY_FAST_RE.test(t) ? 2 : 0),
        cond: noTach(s.cond) };
      avinuLines.set(s, info);
    }
    return info;
  }
  function planAvinuMalkeinu(segs, hasF, service) {
    var blocks = blocksForAvinu(segs);
    // No Avinu Malkeinu in this corpus: avoid two arrays sized to the prayer.
    if (!blocks.length) return { skip: [], force: [] };
    var skip = new Uint8Array(segs.length), force = new Uint8Array(segs.length);
    var inAyt = hasF('aseret_yemei_teshuva');
    var allowed = service !== 'arvit' &&
      (hasF('avinu_malkeinu_ayt') || hasF('avinu_malkeinu_fast'));
    // מנחה בערב שבת (שישי בעשי"ת / בצום) — לא אומרים; ביום כיפור — רק בשחרית
    // (הנעילה מחוץ לסידור היומי), בכל הנוסחים.
    if (service === 'mincha' && (hasF('day_friday') || hasF('yom_kippur'))) allowed = false;
    var chosen = false;
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      // Ignore the source's stand-in tachanun tags: the calendar above decides
      // when Avinu Malkeinu is said, including Erev Yom Kippur on a Friday.
      var ok = ((b.kipur && service !== 'mincha') || allowed) && !chosen &&
        condPasses(infoForAvinu(segs[b.start]).cond, hasF);
      for (var k = b.start; k < b.end; k++) {
        if (!ok) { skip[k] = true; continue; }
        var line = infoForAvinu(segs[k]);
        force[k] = true;
        if (line.variant === 1) { if (!inAyt) skip[k] = true; }
        else if (line.variant === 2) { if (inAyt) skip[k] = true; }
        else if (!condPasses(line.cond, hasF)) skip[k] = true;
      }
      if (ok) chosen = true;
    }
    return { skip: skip, force: force };
  }

  // Render a flat seg list ({kind,text,cond?}) → { html, nav }.
  // `service` ('shacharit' | 'mincha' | 'arvit' | undefined) lets rules that depend on
  // WHICH prayer is being said (אבינו מלכנו, ועננו) apply.
  function renderSegs(segs, dayFlags, service) {
    var hasBase = makeHas(dayFlags);
    // ערבית נאמרת בכניסת היום: בלילה שלפני תענית עדיין לא אומרים עננו (ועננו
    // בקורפוס מותנה ב-fast_day), לכן בערבית מתעלמים מ-fast_day.
    var hasF = service === 'arvit'
      ? function (f) { return f === 'fast_day' ? false : hasBase(f); }
      : hasBase;
    var am = planAvinuMalkeinu(segs, hasF, service);
    // 'with_minyan' is added by the flag engine from the user's profile
    // (js/calendar.js) — absent means "מתפלל ביחידות".
    var noMinyan = !hasF('with_minyan');
    var mark = noMinyan ? markMinyanOnly(segs) : null;
    var out = [], nav = [], n = 0, pending = [];
    function flushMinyanNote() {
      if (!pending.length) return;
      var many = pending.length > 1;
      var names = many
        ? pending.slice(0, -1).join(', ') + ' ו' + pending[pending.length - 1]
        : pending[0];
      out.push('<div class="s-minyan-note">' + esc(names) +
        (many ? ' — נאמרים במניין בלבד' : ' — נאמר במניין בלבד') + '</div>');
      pending = [];
    }
    for (var i = 0; i < segs.length; i++) {
      var s = segs[i];
      if (am.skip[i]) continue;
      // מציין-מקום בקורפוס ("=-=-", "=====") — לא טקסט תפילה, לא מציגים.
      if (s.kind !== 'header' && /^[=\-~\s]+$/.test(s.text || '') && /[=\-~]/.test(s.text)) continue;
      if (mark && mark.drop[i]) {
        // Collect the labels of this dropped run; they're flushed as ONE muted
        // line when the run ends, so חזרת הש"ץ + קדושה + מודים דרבנן + ברכת
        // כהנים read as a single note instead of four. Only sections that apply
        // today are announced (e.g. הפטרה of תשעה באב stays silent otherwise).
        if (mark.note[i] && condPasses(s.cond, hasF) && pending.indexOf(mark.note[i]) < 0) {
          pending.push(mark.note[i]);
        }
        continue;
      }
      flushMinyanNote();
      // Seasonal (winter/summer) blocks in the services always carry an explicit
      // cond tag (winterTal/summerTal for גבורות, winterBracha/summerBracha for
      // ברכת השנים), so gating is done purely via condPasses — the block kind is
      // only a styling hint here (unlike the תוספות, where kind is the gate).
      if (!am.force[i] && !condPasses(s.cond, hasF)) continue;

      if (s.kind === 'header') {
        var a = 'svc-anchor-' + (n++);
        nav.push({ label: s.text, anchor: a });
        out.push('<h3 class="s-section" id="' + a + '">' + esc(s.text) + '</h3>');
      } else if (s.kind === 'instruction') {
        out.push('<div class="s-instruction">' + renderTextBlock(s.text) + '</div>');
      } else if (s.kind === 'special' || s.kind === 'winter' || s.kind === 'summer') {
        out.push('<div class="s-special">' + renderTextBlock(s.text) + '</div>');
      } else {
        out.push(renderPrayerText(s.text));
      }
    }
    flushMinyanNote();
    return { html: out.join('\n'), nav: nav };
  }

  // סליחות בה"ב: הטקסט קיים בקורפוס smart-siddur (SIDDUR_DATA.nusach[n].selichot_bahab_*)
  // רק לנוסח ספרד; באשכנז יש קטע כללי קצר בלבד ובעדות המזרח אין. מחברים אותו
  // בזמן ריצה לפני סליחות י"ז בתמוז/י' בטבת (אותו מקום בשחרית), ורק אם הטקסט קיים.
  // המנהג בבה"ב משתנה בין קהילות — לכן אין שום תוספת אם אין טקסט לנוסח.
  var BAHAB_KEYS = [['selichot_bahab_sheni_kama', 'bahabSheniKama'],
                    ['selichot_bahab_chamishi', 'bahabChamishi'],
                    ['selichot_bahab_sheni_batra', 'bahabSheniBatra']];
  var _bahabCache = new WeakMap(), _withBahabCache = new WeakMap();
  function bahabSegs(nusach) {
    if (global.SIDURON_BAHAB && global.SIDURON_BAHAB[nusach]) return global.SIDURON_BAHAB[nusach];
    var sd = global.SIDDUR_DATA, ns = sd && sd.nusach && sd.nusach[nusach], out = [];
    // An absent source is not a cached empty corpus: it may arrive later.
    if (!ns) return out;
    if (_bahabCache.has(ns)) return _bahabCache.get(ns);
    BAHAB_KEYS.forEach(function (kc) {
      var e = ns[kc[0]];
      if (!e || !e.sections) return;
      e.sections.forEach(function (sec) {
        var t = (sec.text || []).join('\n');
        if (t.trim()) out.push({ kind: 'text', text: t, cond: [kc[1]] });
      });
    });
    _bahabCache.set(ns, out);
    return out;
  }
  function isBahab(dayFlags) {
    var flags = dayFlags && dayFlags.flags || [];
    return flags.indexOf('bahab_sheni_kama') >= 0 || flags.indexOf('bahab_chamishi') >= 0 ||
      flags.indexOf('bahab_sheni_batra') >= 0;
  }
  function withBahab(nusach, segs, dayFlags) {
    if (!isBahab(dayFlags)) return segs;
    var add = bahabSegs(nusach);
    if (!add.length) return segs;
    var cache = _withBahabCache.get(segs);
    if (cache && cache.has(add)) return cache.get(add);
    var at = -1;
    for (var i = 0; i < segs.length; i++) {
      var c = segs[i].cond;
      if (c && c.indexOf('17tammuz') >= 0) { at = i; break; }
    }
    if (at < 0) return segs;
    var combined = segs.slice(0, at).concat(add, segs.slice(at));
    if (!cache) { cache = new WeakMap(); _withBahabCache.set(segs, cache); }
    cache.set(add, combined);
    return combined;
  }

  // Weekday services (Tfilon) — window.SIDURON_SERVICES.
  function render(nusach, service, dayFlags) {
    var d = data();
    var segs = (d && d[nusach] && d[nusach][service]);
    if (!segs || !segs.length) return null;   // caller falls back
    // פסוקי דזמרא עם טעמים (אם הוגדר) — מחליף את הקטעים בפסוקים מאוצריא.
    if (service === 'shacharit') segs = withBahab(nusach, segs, dayFlags);
    if (global.SiduronTeamim) segs = global.SiduronTeamim.transform(nusach, service, segs);
    return renderSegs(segs, dayFlags, service);
  }

  // Shabbat / Yom-Tov services (seforim.db) — window.SIDURON_SHABBAT.
  function shabbatData() { return global.SIDURON_SHABBAT; }
  function hasShabbat(nusach, service) {
    var d = shabbatData();
    return !!dataKey('shabbat', nusach, service) ||
      !!(d && d[nusach] && d[nusach][service] && d[nusach][service].length);
  }
  function renderShabbat(nusach, service, dayFlags) {
    var d = shabbatData();
    var segs = (d && d[nusach] && d[nusach][service]);
    if (!segs || !segs.length) return null;
    return renderSegs(segs, dayFlags);
  }

  // Yom-Tov services (seforim.db) — window.SIDURON_YOMTOV.
  function yomtovData() { return global.SIDURON_YOMTOV; }
  function hasYomtov(nusach, service) {
    var d = yomtovData();
    return !!dataKey('yomtov', nusach, service) ||
      !!(d && d[nusach] && d[nusach][service] && d[nusach][service].length);
  }
  function renderYomtov(nusach, service, dayFlags) {
    var d = yomtovData();
    var segs = (d && d[nusach] && d[nusach][service]);
    if (!segs || !segs.length) return null;
    return renderSegs(segs, dayFlags);
  }

  // Slichot (נוסח אשכנז בלבד) — window.SIDURON_SLICHOT, built by tools/build-slichot.js.
  // The item is picked from the slichot_* day flags (js/calendar.js) by the ORDINAL
  // day of slichot (day1..day7 in Elul, ayt_2..ayt_5 after צום גדליה) — the book
  // numbers its days that way, not by weekday. null for other nuschaot / days.
  // slichotKey decides from the flags alone (no data needed — the tab can be
  // offered before data/slichot-data.js is loaded, see loadData); slichotId also
  // checks that the item exists in the loaded data.
  function slichotKey(nusach, dayFlags) {
    if (nusach !== 'ashkenaz') return null;
    var flags = (dayFlags && dayFlags.flags) || [], id = null, i, mm;
    var hasF = makeHas(dayFlags);
    if (hasF('slichot_erev_rh')) id = 'erev_rosh_hashana';
    else if (hasF('slichot_gedalia')) id = 'tzom_gedalia';
    else if (hasF('slichot_erev_yk')) id = 'erev_yom_kippur';
    else for (i = 0; i < flags.length && !id; i++) {
      if ((mm = /^slichot_elul_day_(\d)$/.exec(flags[i]))) id = 'day' + mm[1];
      else if ((mm = /^slichot_ayt_(\d)$/.exec(flags[i]))) id = 'ayt_' + mm[1];
    }
    return id;
  }
  function slichotId(nusach, dayFlags) {
    var d = global.SIDURON_SLICHOT, id = slichotKey(nusach, dayFlags);
    return id && d && d.ashkenaz && d.ashkenaz[id] ? id : null;
  }
  function hasSlichot(nusach, dayFlags) { return !!slichotKey(nusach, dayFlags); }
  function renderSlichot(nusach, dayFlags) {
    var id = slichotId(nusach, dayFlags);
    if (!id) return null;
    return renderSegs(global.SIDURON_SLICHOT.ashkenaz[id], dayFlags);
  }

  // Availability is metadata, distinct from whether the text is resident.
  // This keeps routing and restore correct before loading the selected prayer.
  function dataKey(kind, nusach, id) {
    var key = kind + '/' + nusach + '/' + id;
    return global.SiduronData && global.SiduronData.has(key) ? key : null;
  }
  function requiredData(nusach, serviceId, dayFlags, route) {
    var flags = dayFlags && dayFlags.flags || [];
    function flag(name) { return flags.indexOf(name) >= 0; }
    if (!route) {
      var main = serviceId === 'shacharit' || serviceId === 'mincha' || serviceId === 'maariv';
      var holiday = (flag('pesach') || flag('shavuot') || flag('sukkot') ||
        flag('shemini_atzeret') || flag('simchat_torah')) &&
        !flag('chol_hamoed_pesach') && !flag('chol_hamoed_sukkot');
      route = { weekday: main ? (serviceId === 'maariv' ? 'arvit' : serviceId) : null,
        shabbat: main && flag('shabbat') ? serviceId : null,
        yomtov: main && holiday ? serviceId : null };
    }
    if (!global.SiduronData) {
      if (serviceId === 'slichot') return ['slichot'];
      return route.yomtov || route.shabbat ? ['shabbat'] : [];
    }
    var key, keys = [];
    if (serviceId === 'extras') return keys;
    if (serviceId === 'slichot') {
      key = dataKey('slichot', nusach, slichotKey(nusach, dayFlags));
    } else if (route.yomtov && hasYomtov(nusach, route.yomtov)) {
      key = dataKey('yomtov', nusach, route.yomtov);
    } else if (route.shabbat && hasShabbat(nusach, route.shabbat)) {
      key = dataKey('shabbat', nusach, route.shabbat);
    } else if (route.weekday && has(nusach, route.weekday)) {
      key = dataKey('weekday', nusach, route.weekday);
      if (route.weekday === 'shacharit' && isBahab(dayFlags) && global.SiduronData.has('bahab/' + nusach)) {
        keys.push('bahab/' + nusach);
      }
    } else {
      key = serviceId === 'omer' ? 'omer' : 'fallback';
    }
    if (key) keys.unshift(key);
    return keys;
  }

  /* ────────────── טעינה עצלה של קבצי הנתונים הגדולים ──────────────
   * data/shabbat-data.js (שבת + יום טוב: SIDURON_SHABBAT ו-SIDURON_YOMTOV, אותו קובץ)
   * ו-data/slichot-data.js (SIDURON_SLICHOT) לא נטענים ב-index.html: רק כשתפילה שצריכה
   * אותם נפתחת (ראו openService ב-js/app.js). הטעינה היא <script src> דינמי לקובץ
   * מתיקיית ההתקנה (מותר לפי ה-CSP של התוסף). loadData מחזירה Promise שנשמר במטמון —
   * קריאה חוזרת לא מוסיפה תג script — ונדחית אם הקובץ לא נטען, כך שאפשר לנסות שוב.
   * שאר הקוד קורא את המשתנים הגלובליים רק אחרי שה-Promise התמלא. */
  var LAZY = {
    shabbat: { src: 'data/shabbat-data.js', glob: 'SIDURON_SHABBAT' },
    slichot: { src: 'data/slichot-data.js', glob: 'SIDURON_SLICHOT' },
  };
  var LAZY_TIMEOUT_MS = 30000;
  var lazyLoads = {};
  function dataLoaded(key) {
    if (global.SiduronData) return global.SiduronData.loaded(key);
    return !!(LAZY[key] && global[LAZY[key].glob]);
  }
  function loadData(key) {
    if (global.SiduronData) return global.SiduronData.load(key);
    var spec = LAZY[key];
    if (!spec) return Promise.reject(new Error('unknown data file: ' + key));
    if (dataLoaded(key)) return Promise.resolve();          // already there (or inlined by a harness)
    if (lazyLoads[key]) return lazyLoads[key];
    var doc = global.document;
    if (!doc || !doc.createElement) return Promise.reject(new Error('cannot load ' + spec.src));
    var p = new Promise(function (resolve, reject) {
      var s = doc.createElement('script'), timer = null, done = false;
      function finish(err) {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        s.onload = s.onerror = null;
        if (err) {                                           // forget the failed attempt: a retry makes a fresh tag
          if (s.parentNode) s.parentNode.removeChild(s);
          delete lazyLoads[key];
          reject(err);
        } else resolve();
      }
      s.onload = function () { finish(dataLoaded(key) ? null : new Error(spec.src + ' did not define ' + spec.glob)); };
      s.onerror = function () { finish(new Error('failed to load ' + spec.src)); };
      timer = setTimeout(function () { finish(new Error('timeout loading ' + spec.src)); }, LAZY_TIMEOUT_MS);
      s.async = true;
      s.setAttribute('data-lazy', key);
      s.src = spec.src;
      (doc.head || doc.body || doc.documentElement).appendChild(s);
    });
    lazyLoads[key] = p;
    return p;
  }

  global.SiduronServices = {
    render: render, has: has,
    renderSlichot: renderSlichot, hasSlichot: hasSlichot, slichotId: slichotId, slichotKey: slichotKey,
    loadData: loadData, dataLoaded: dataLoaded,
    dataKey: dataKey, requiredData: requiredData,
    retainData: function (keys) { if (global.SiduronData) global.SiduronData.retain(keys); },
    renderShabbat: renderShabbat, hasShabbat: hasShabbat,
    renderYomtov: renderYomtov, hasYomtov: hasYomtov,
    _evalTag: evalTag,
  };
})(typeof window !== 'undefined' ? window : this);
