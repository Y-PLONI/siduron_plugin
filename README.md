# סידורון — תוסף "סידור חכם" לאוצריא (v2)

סידור **חול** חכם (שחרית · מנחה · מעריב · ספירת העומר · **תוספות וברכות**) בנוסחי **עדות המזרח · ספרד · אשכנז**.
התוסף מזהה אוטומטית מה התאריך העברי, אילו חגים/תוספות חלים, ומציג בכל יום את **הנוסח הנכון** —
יעלה ויבוא, על הנסים, טל/גשם, עשי"ת, תחנון, הלל, מוסף ראש-חודש, ספירת העומר, קריאת התורה ועוד —
לפי פרופיל המשתמש (נוסח / מגדר / ארץ-ישראל / מניין).

**התאריך: תמיד היום.** התוסף מתעלם מהתאריך שנבחר בלוח השנה של אוצריא ועובד לפי היום (שעון המערכת),
והיום ההלכתי מתחלף בשקיעה. אפשר לבחור יום אחר ידנית בהגדרות ← "תאריך": ייראה תג אדום "תאריך שנבחר · חזרה להיום"
בכותרת, והבחירה אינה נשמרת — בפתיחה הבאה התוסף חוזר להיום. (בדיקה: `node tools/test-today.js`.)

## ארכיטקטורה (v2)

שכבות מופרדות, נטענות כ-`<script>` (אוצריא טוען מ-`file://` שבו `fetch` חסום):

| קובץ | תפקיד |
|------|-------|
| [vendor/hebcal.js](vendor/hebcal.js) | חבילת הדפדפן הרשמית של `@hebcal/core` (לוח עברי + זמנים, offline). חושף `window.hebcal`. |
| [data/siddur-data.js](data/siddur-data.js) | **נוצר אוטומטית** — קורפוס שחרית/מנחה/מעריב (`window.SIDDUR_DATA`, מ-smart-siddur). |
| [data/extras-data.js](data/extras-data.js) | **נוצר אוטומטית** — תוספות וברכות (`window.SIDDUR_EXTRAS`, מ-tfilon). |
| [data/slichot-data.js](data/slichot-data.js) | **נוצר אוטומטית** — סליחות נוסח אשכנז (`window.SIDURON_SLICHOT`), מ-`tools/data-overrides/slichot_ashkenaz*.json`. נבחר בזמן ריצה לפי דגלי `slichot_*` (`js/calendar.js`, `SiduronServices.slichotId`); הטאב "סליחות" מופיע רק באשכנז, בימי סליחות (נקבע מהדגלים בלבד). |
| [data/catalog.js](data/catalog.js), [data/chunks/](data/chunks/) | **נוצרים אוטומטית** ע"י `tools/split-data.js` מהקורפוסים שלמעלה — קטלוג קטן (מזהי מקטעים, תוספות, נוסחים) ו-94 מקטעי נתונים, אחד לכל תפילה × נוסח (חול, שבת, יו"ט, סליחות, תוספות, עומר, בה"ב, fallback). **רק אלה נטענים בזמן ריצה**; הקורפוסים המלאים הם קלט לבנייה בלבד ומוחרגים מהחבילה (`.otzignore`). |
| [js/data-loader.js](js/data-loader.js) | `SiduronData`: טעינת מקטע ב-`<script src>` דינמי (עובד ב-`file://`), שיתוף טעינה מקבילה, timeout + "נסה שוב", הגנה מסקריפט שהגיע באיחור, ו-LRU של עד 6 מקטעים / 3MiB (התצוגה הפעילה מוצמדת). |
| [js/extras.js](js/extras.js) | תפריט התוספות + רינדור, עם מעריך-תנאים שממיר תגי-תנאי של tfilon ל-flags (כך שיעלה-ויבוא בברכת המזון מופיע רק בר"ח, על-הנסים רק בחנוכה/פורים וכו'). |
| [js/calendar.js](js/calendar.js) | מנוע ה-flags ההלכתי. ניוד נאמן של `halachic_calendar_service.dart` מ-smart-siddur מעל hebcal → `flagsFor(date, ctx)`. |
| [js/assembler.js](js/assembler.js) | הרכבת התפילה: gate של `condition_flags`/`exclude_flags` ברמת template וברמת section, רקורסיה ל-sub-templates, ו-post-processors (עומר, קרבנות, קריאת שני/חמישי, ר"ח טבת, שיר-של-יום גר"א). |
| [js/render.js](js/render.js) | המרת הקטעים המורכבים ל-HTML: כותרות-קטעים, אקורדיונים לתוכן רשות/מקובץ (חזרת הש"ץ), שימור `<b>`. |
| [js/app.js](js/app.js) | אורקסטרציה + UI: טאבי שירותים, כותרת הלכתית עם badges, פאנל הגדרות/זמנים/ניווט, גודל גופן, צנזור שם ה'. |

**עיקרון:** הטקסטים נושאי-flags בלבד; אין לוגיקה הלכתית בנתונים. המנוע (hebcal) מחשב את ה-flags של היום,
וה-assembler בורר את הקטעים שמתאימים. כך התוסף מציג בכברירת-מחדל את הנוסח הנכון, ומסתיר חלופות נדירות באקורדיון.

**טעינה לפי דרישה:** `index.html` טוען רק את `data/catalog.js` ואת `js/data-loader.js`. כשתפילה נפתחת, `SiduronServices.requiredData` (`js/services.js`) קובע אילו מקטעים היא צריכה, ו-`openService` (`js/app.js`) טוען רק אותם ומציג "טוען…" בינתיים (כשל = מצב שגיאה עם "נסה שוב"). מקטע שפונה מה-LRU נטען שוב כשחוזרים אליו. קוד חדש שקורא את `SIDURON_SERVICES` / `SIDURON_SHABBAT` / `SIDURON_YOMTOV` / `SIDURON_SLICHOT` / `SIDURON_EXTRA_TEXT` / `SIDDUR_DATA` חייב לבקש את המקטע שלו דרך `requiredData` ולהמתין לטעינה, ולא להניח שהמשתנה קיים. הבדיקה: `node tools/test-lazy.js`.

## בנייה מחדש של הנתונים

הקורפוס מנויד מ-`smart-siddur/assets/prayers` (חייב להיות נוכח באותה תיקייה):

```bash
node tools/build-data.js     # → data/siddur-data.js   (~1.9MB, מ-smart-siddur)
node tools/build-extras.js   # → data/extras-data.js   (~0.5MB, מ-tfilon)
node tools/build-slichot.js   # → data/slichot-data.js   (~1.3MB, מ-tools/data-overrides/slichot_ashkenaz*.json)
node tools/apply-beit-midrash.js   # תפילות כניסה/יציאה מבית המדרש → data/extras-data.js (ללא קורפוס tfilon)
node tools/split-data.js     # → data/catalog.js + data/chunks/** — חובה אחרי כל שינוי בקורפוס
```

**חשוב:** אחרי כל שינוי ב-`data/*-data.js` (בנייה מחדש, עיבוד-המשך, תיקון ידני) יש להריץ `node tools/split-data.js` ולהכניס ל-git גם את המקטעים — התוסף המותקן קורא רק אותם. הפלט דטרמיניסטי; `node tools/split-data.js --check` מאמת בלי לכתוב, ו-workflow הפרסום מריץ אותו ונכשל אם המקטעים לא עדכניים.

**הערה:** שתי תפילות בית המדרש (`tefila_kenisa_beit_midrash`, `tefila_yetzia_beit_midrash`) אינן מ-tfilon אלא מ-`tools/data-overrides/beit_midrash.json`; `build-extras.js` קורא אותן (שדה `override`), ו-`tools/apply-beit-midrash.js` מחיל אותן idempotent על הנתונים שבריפו.

**עיבוד-המשך (post-processing) — idempotent, ומורץ אוטומטית:**
- `tools/apply-shabbat-fixes.js` על `data/shabbat-data.js` (מורץ בסוף `tools/extract-shabbat.py`): "על הנסים" מפוצל לחנוכה (`chanuka`) ולפורים (`purim`), "לדוד ה' אורי" בעונתו (`ledavid`), "ברכי נפשי" בשבת ר"ח באשכנז (`rh`, מ-`tools/data-overrides/barchi_nafshi_ashkenaz.json`), והסרת "מי שברך" לחיילי צה"ל ולשבויים.
- `tools/apply-hoshanot.js` על `data/services-data.js` ו-`data/shabbat-data.js` (מורץ בסוף `build-services.js` ו-`extract-shabbat.py`): הושענות לכל יום בחוה"מ, לשבת ולהושענא רבה מ-`tools/data-overrides/hoshanot_*.json`. באשכנז נבחרת ההושענא לפי היום בשבוע (תג `dowNNN`); בעדות המזרח הושענות לשבת רק בחו"ל.
- תיקוני נוסח בתוספות (כגון תפילת הדרך בעדות המזרח) — `TEXT_FIXES` ב-`tools/build-extras.js`.

**סליחות:** בספר הסליחות (אשכנז/ליטא) הימים ממוספרים לפי **סדר ימי הסליחות** ולא לפי ימות השבוע ("ליום שביעי" — שבת אינה נמנית): `day1`…`day7` באלול, ו-`ayt_2`…`ayt_5` אחרי צום גדליה ("ליום שני…חמישי דעשי"ת"). הבחירה בדגלי `slichot_elul_day_N` / `slichot_ayt_N` ב-`js/calendar.js`.

`vendor/hebcal.js` הופק מ-`@hebcal/core@5.10.1` (`dist/bundle.min.js`).

## בדיקות

הרצה אחת של הכול, מ-checkout נקי (כך גם ב-CI — `.github/workflows/test.yml` בכל pull request ודחיפה ל-master, ו-workflow הפרסום לפני האריזה):

```bash
npm ci      # תלויות פיתוח בלבד (jsdom, לפי package-lock.json); לא נכנסות לחבילה
npm test    # tools/run-tests.js: כל הסוויטות + split-data --check; קוד יציאה 1 בכשל
```

`node tools/run-tests.js logic dom` מריץ רק את הסוויטות שצוינו. כל סוויטה גם רצה לבד:

```bash
node tools/test-logic.js         # רגרסיות הלכתיות: חנוכה, טל ומטר, אבינו מלכנו, הושענות, סליחות
node tools/test-calendar.js      # flags על תאריכים מייצגים (מחייב: + חייב / − אסור)
node tools/test-assemble.js      # הרכבה מקצה-לקצה (תבניות smart-siddur: עומר, fallback, "סידור חכם")
node tools/test-fuzz.js          # שנתיים × 3 נוסחים × 4 שירותים × א"י/חו"ל (17,520 הרכבות)
node tools/test-extras.js        # תוספות: רינדור בכל נוסח + תנאים (יעלה-ויבוא/על-הנסים)
node tools/test-dom.js           # טעינת התוסף המלא ב-jsdom (ללא אוצריא)
node tools/test-interactions.js  # חיווט ה-UI (נוסח/צנזור/ניווט/טאבים/תוספות)
node tools/test-lazy.js          # טעינת מקטעים לפי דרישה, LRU, כשל/נסה שוב, השהיה, split-data --check
node tools/test-today.js         # היום ההלכתי, תאריך ידני, השהיה/חזרה, רענון ברקע
node tools/test-teamim.js        # פסוקי דזמרא עם טעמים: קריאה הדרגתית, מטמון, הרשאות
node tools/test-features.js      # רגרסיות של תיקונים מדווחים (מניין, שם ה׳, כיוון תפילה…)
node tools/test-theme.js         # ערכת הנושא של אוצריא וגופנים
node tools/test-scroll.js        # הכותרת המתכווצת: בלי ריצוד/קפיצה בסוף תפילה ובגלילה אלסטית
node tools/make-preview.js [YYYY-MM-DD] [nusach] [service]   # → preview.html לתצוגה בדפדפן
```

מצב נוכחי: כל הבדיקות עוברות — 0 קריסות, 0 placeholders גולמיים, 0 accordions לא-מאוזנים.

## תצוגה ללא אוצריא

פתח את [index.html](index.html) בדפדפן — התוסף עולה במצב standalone עם **סרגל-תאריך** לסימולציה.
או הפק snapshot סטטי עם `tools/make-preview.js`.

## מגבלות וטעון-בירור

- **סידור חול בלבד.** הקורפוס של smart-siddur אינו כולל עמידת שבת/יו"ט מלאה, קבלת שבת, או מוסף יו"ט.
  בחירת תאריך שבת/יו"ט תזהה נכון את ה-flags ותציג מוסף ר"ח/חוה"מ, אך לא תפילת שבת מלאה.
- **3 נוסחים** (עדות-המזרח / ספרד / אשכנז). אין נוסח תימן (לא קיים במקור).
- **רישוי:** `@hebcal/core` מופץ תחת **GPLv2** — שילובו בתוסף מצריך תאימות-רישיון. טקסטי התפילה מ-smart-siddur.
  יש לוודא תנאי-שימוש לפני הפצה ציבורית.
- מיפוי שיר-של-יום של הגר"א (`gra_ssy`) ממומש best-effort לפי מבנה המיפוי; כדאי לאמת מול ימי חוה"מ בפועל.
- **יום כיפור קטן**: היום מזוהה אוטומטית (hebcal) ומוצג כ-badge בכותרת, אך אין טקסט מלא לתפילה — לא קיים באף אחד מהמקורות.
- הגדרות: נוסח · מתפלל/ת · מניין · פורים · **תצוגת שם ה׳** · **גופן** (עוקב אחר אוצריא כברירת מחדל, עם בורר וחזרה לברירת מחדל) · **רוחב הטקסט**. בגלילה הכותרת מתכווצת ושם התפילה עולה לראש המסך.
- **תצוגת שם ה׳:** ארבע אפשרויות — `יְיָ` (ברירת מחדל, כמו בסידורים) · `יְדֹוָד` · `ה׳` · "ככתוב". הניקוד/הטעמים של המקור נשמרים אות-אות (`יְהֹוָה` → `יְיָ` / `יְדֹוָד`), והשמירה מפני החלפה בתוך מילה (למשל `וַיַּגְבִּיהוּהוּ`) זהה ללוגיקה של אוצריא. בהתקנה ראשונה ברירת המחדל נגזרת מהגדרת "הצגת שם הקודש" של אוצריא (`key-replace-holy-names`).
- **תפילה ללא מניין:** כיבוי מתג "מתפלל/ת במניין" מסיר את מה שנאמר בעשרה בלבד — קדיש, ברכו והמענה, חזרת הש"ץ (כולל קדושה, מודים דרבנן וברכת כהנים ושים שלום שאחריהם), קריאת התורה, הפטרה, ברכת הגומל והכרזות הקהל — ובמקומם מוצגת שורה אחת ("חזרת הש״ץ, קדושה, מודים דרבנן וברכת כהנים — נאמרים במניין בלבד"), כדי שלא יישאר חור לא-מוסבר בסידור. תפילת היחיד (שמע, עמידה בלחש, הלל, עלינו) נשארת במלואה. הסינון ממומש ב-[js/services.js](js/services.js) מפני שקורפוס תפילון ו-seforim.db אינם מכילים תג-מניין.
- **מודל היום (חשוב):** `calendar.getSelectedDate` של אוצריא הוא היום **ההלכתי** — לוח השנה מגלגל את התאריך בשקיעה (`calendarDayTransition`). לכן שחרית/מנחה נגזרות מהיום שאוצריא מדווח, אבל **ערבית נאמרת בכניסת היום** ולכן היא נגזרת מהיום שהלילה שלנו פותח: אחרי השקיעה — היום שאוצריא כבר התקדם אליו, ולפניה (או בתאריך שנבחר ידנית) — היום שאחריו, כמו בסידור מודפס. כך בליל שישי מוצגת ערבית של חול (ולא ערבית לשבת), בליל שבת קבלת שבת, ובמוצאי שבת אתה חוננתנו והבדלה (flag `motzaei_shabbat`). שם הלילה מוצג בכותרת התפילה ("מעריב · ליל שבת").
- **מגבלות מצב "ללא מניין":** מה שמזוהה לפי כותרת-קטע או לפי הטקסט עצמו (קדיש, ברכו, חזרת הש"ץ, קריאת התורה, הפטרה, ברכת הגומל, שורות חזן/קהל) מסונן. מה שמשולב בתוך קטע גדול בלי כותרת נפרדת — למשל נוסח הקדושה שבתוך העמידה בקורפוס שבת מ-seforim.db, או י"ג מידות שבסליחות (שהיחיד קורא בטעמי המקרא) — עדיין מוצג. בדיקות: [tools/test-features.js](tools/test-features.js).
- **מיקום (ארץ-ישראל/חו"ל):** אינו הגדרה ידנית — נגזר אוטומטית מהעיר שנבחרה באוצריא (`settings.get` על `key-selected-city`) דרך טבלת ערים→מדינה ב-[data/locations.js](data/locations.js) (משוקפת מ-`calendar_location.dart` של אוצריא). העיר מוצגת בראש פאנל זמני-היום (למשל "בני ברק, ישראל") למניעת טעויות-זמנים, ומתעדכנת חיה באירוע `settings.changed`. יש לחולל מחדש את הטבלה אם רשימת הערים באוצריא משתנה.
- **קיצור דרך לשולחן העבודה:** בהגדרות (בדסקטופ בלבד) יש כפתור "צור קיצור דרך" שקורא ל-`shortcut.create` (הרשאת `ui.create_shortcut`). אוצריא בונה את ה-deep-link בעצמו (`otzaria://open/plugin/<id>`) ומציג דיאלוג אישור; הכפתור מוסתר במובייל ובתצוגת standalone לפי `platform` מתוך `plugin.boot`.
  שגיאות מדווחות כפי שהן ולא כ"אין הרשאה" גורף: `permission_denied` מפנה למסך ההרשאות, `Unknown action` מדווח כגרסת אוצריא ישנה, `target folder not found` כתיקיית שולחן-עבודה חסרה (למשל ניתוב ל-OneDrive), ושאר השגיאות מוצגות עם הודעת ה-host. בנוסף, רשימת ההרשאות שהוענקו בפועל מגיעה ב-`plugin.boot` (`payload.permissions`), ולכן חוסר-הרשאה מסומן בהגדרות עוד לפני הלחיצה.
- **כיוון תפילה:** כפתור מצפן בשורת הכלים פותח את התוסף הנפרד "כיוון תפילה" (`com.shiachrina.kivuntefila`) דרך `plugin.openOther` (הרשאת `plugin.open_other`, אוצריא 0.9.97+). לא קישור `otzaria://open/plugin/<id>`: הוא לחיץ בדף תוסף רק מ-0.9.97+769 ואינו מחזיר תשובה, ואילו `openOther` מחזיר שגיאה שאפשר להסביר למשתמש. הכפתור מוסתר כברירת מחדל ומוצג רק כש-`plugin.listInstalled` מראה שהתוסף מותקן, או כשה-host אינו יודע לומר (למשל 0.9.97+743, שהרשימה שלו בלי `pluginId`); הבדיקה רצה רק אחרי `plugin.boot` (לפניו ה-SDK דוחה כל קריאה), ושוב בכל חזרה לדף (`visibilitychange`/`focus`), כי לאוצריא אין אירוע התקנה/הסרה. חוסר בהרשאה מסומן ב-tooltip לפי `app.getGrantedPermissions` — שנשאלת מחדש בכל בדיקה, כי העותק שב-`plugin.boot` מתיישן כשהמשתמש משנה הרשאה. שגיאות: `error.not_found` (התוסף הוסר) מסתיר את הכפתור ומציע התקנה מהחנות, `permission_denied` מפנה למסך ההרשאות. בדיקות: [tools/test-features.js](tools/test-features.js).

## מקורות

מבוסס על המחקר ב-[ai.txt](ai.txt): קורפוס וטקסטים מ-[RefaelGamliel/smart-siddur](smart-siddur/),
מנוע הלוח מ-`@hebcal/core` (בהשראת `relbns/siddur-plus`), והצלבה מול אפליקציית "תפילון".
