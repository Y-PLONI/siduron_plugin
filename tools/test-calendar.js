/* test-calendar.js — js/calendar.js against known dates (binding: exits 1 on a miss).
 * Loads the real browser bundle + engine into one vm realm (so Date matches).
 * Each case lists flags that must be present (+) and must be absent (−), plus
 * the day-in-chag / omer numbers where they matter. The flag line is printed
 * too, so a failure shows the whole day at a glance.
 * Run: node tools/test-calendar.js
 */
'use strict';
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const ctx = vm.createContext({ console });
ctx.window = ctx;
vm.runInContext(fs.readFileSync(path.join(ROOT, 'vendor', 'hebcal.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'calendar.js'), 'utf8'), ctx);

const baseCtx = { nusach: 'edot_mizrach', gender: 'male', isInIsrael: true, withMinyan: true, purimDate: 'fourteenth' };
let pass = 0, fail = 0;

// expect: { has: [...], not: [...], omer, sukkotDay, pesachDay, chanukahDay }
function day(label, iso, over, expect) {
  const userCtx = Object.assign({}, baseCtx, over || {});
  // build Date INSIDE the realm so hebcal's Date check passes
  const r = vm.runInContext(
    `SiduronCalendar.flagsFor(new Date(${JSON.stringify(iso + 'T12:00:00')}), ${JSON.stringify(userCtx)})`,
    ctx
  );
  const flags = r.flags;
  const problems = [];
  (expect.has || []).forEach(f => { if (flags.indexOf(f) < 0) problems.push('+' + f); });
  (expect.not || []).forEach(f => { if (flags.indexOf(f) >= 0) problems.push('−' + f); });
  [['omer', 'omerDay'], ['sukkotDay', 'sukkotDay'], ['pesachDay', 'pesachDay'], ['chanukahDay', 'chanukahDay']].forEach(([k, field]) => {
    if (k in expect && r[field] !== expect[k]) problems.push(k + '=' + r[field] + '≠' + expect[k]);
  });
  const ok = problems.length === 0;
  ok ? pass++ : fail++;
  console.log((ok ? '  ✓ ' : '  ✗ ') + label + '  [' + iso + (over ? ' ' + JSON.stringify(over) : '') + ']' +
    (ok ? '' : '  → ' + problems.join(' ')));
  if (!ok || process.argv.includes('-v')) {
    console.log('      ' + flags.filter(x => !/^(gender_|in_israel|not_in_israel|with_minyan|day_)/.test(x)).sort().join('  '));
  }
}

console.log('\n── ימי חול, שבת, ראש חודש ──');
day('Regular weekday (Tue, 8 Tammuz)', '2026-06-23', null,
  { not: ['rosh_chodesh', 'monday_thursday', 'kriat_hatorah', 'musaf_day', 'shabbat', 'skip_tachanun', 'yaaleh_veyavo'] });
day('Rosh Chodesh Tammuz (Tue)', '2026-06-16', null,
  { has: ['rosh_chodesh', 'half_hallel', 'musaf_day', 'kriat_hatorah_rc', 'yaaleh_veyavo', 'skip_tachanun'], not: ['full_hallel', 'kriat_hatorah_mon_thu'] });
day('Regular Thursday (mon/thu kriah)', '2026-06-18', null,
  { has: ['monday_thursday', 'kriat_hatorah', 'kriat_hatorah_mon_thu'], not: ['skip_tachanun', 'musaf_day'] });
day('Friday / Erev Shabbat', '2026-06-19', null, { has: ['erev_shabbat'], not: ['shabbat', 'kriat_hatorah'] });
day('Shabbat', '2026-06-20', null, { has: ['shabbat', 'musaf_day', 'kriat_hatorah', 'shema_hotzaah'], not: ['erev_shabbat', 'avinu_malkeinu'] });
day('Rosh Chodesh Sivan (Sun, motzaei Shabbat)', '2026-05-17', null,
  { has: ['rosh_chodesh', 'motzaei_shabbat', 'omer_period'], omer: 45 });

console.log('\n── חנוכה ופורים ──');
day('Chanukah day 2', '2025-12-16', null,
  { has: ['chanukah', 'chanukah_day_2', 'full_hallel', 'al_hanisim', 'kriat_hatorah_chanukah'], not: ['rosh_chodesh', 'musaf_day'], chanukahDay: 2 });
day('Rosh Chodesh Tevet during Chanukah (1 Tevet, Sun)', '2025-12-21', null,
  { has: ['chanukah', 'rosh_chodesh', 'rc_tevet', 'full_hallel', 'musaf_day', 'al_hanisim'], not: ['kriat_hatorah_rc', 'kriat_hatorah_chanukah', 'half_hallel'], chanukahDay: 7 });
day('Chanukah day 8 (Mon)', '2025-12-22', null,
  { has: ['chanukah_day_8', 'monday_thursday', 'kriat_hatorah_chanukah'], not: ['kriat_hatorah_mon_thu', 'rosh_chodesh'], chanukahDay: 8 });
day('Erev Chanukah (24 Kislev)', '2025-12-14', null, { not: ['chanukah', 'al_hanisim'] });
day('Purim (14 Adar)', '2026-03-03', null, { has: ['purim', 'al_hanisim', 'kriat_hatorah_purim', 'skip_tachanun'] });
day('Shushan Purim, unwalled city', '2026-03-04', null, { has: ['shushan_purim', 'skip_tachanun'], not: ['purim', 'al_hanisim'] });
day('Shushan Purim, purimDate=both', '2026-03-04', { purimDate: 'both' }, { has: ['purim', 'shushan_purim', 'al_hanisim'] });

console.log('\n── שלוש רגלים ──');
day('Pesach YT1 (Thu): festival reading, not the weekly parsha', '2026-04-02', null,
  { has: ['pesach', 'pesach_day_1', 'full_hallel', 'musaf_day', 'monday_thursday', 'pesach_yt1_thursday'], not: ['kriat_hatorah_mon_thu', 'chol_hamoed_pesach'], pesachDay: 1 });
day('Erev Pesach (Wed): a weekday — no Yaaleh Veyavo, musaf or reading', '2026-04-01', null, { has: ['erev_pesach', 'skip_tachanun'], not: ['pesach', 'full_hallel', 'musaf_day', 'yaaleh_veyavo', 'kriat_hatorah'] });
day('CHM Pesach (IL)', '2026-04-05', null,
  { has: ['chol_hamoed_pesach', 'skip_tefillin', 'half_hallel', 'musaf_day'], not: ['tefillin_optional_accordion', 'full_hallel'], omer: 3, pesachDay: 4 });
day('CHM Pesach (chul)', '2026-04-05', { isInIsrael: false },
  { has: ['chol_hamoed_pesach', 'tefillin_optional_accordion'], not: ['skip_tefillin'] });
day('Shavuot (IL)', '2026-05-22', null, { has: ['shavuot', 'full_hallel', 'musaf_day', 'erev_shabbat'], not: ['kriat_hatorah_mon_thu'] });
day('Sukkot YT1', '2025-10-07', null,
  { has: ['sukkot', 'sukkot_day_1', 'lulav_day', 'full_hallel'], not: ['hoshanot_day', 'chol_hamoed_sukkot'], sukkotDay: 1 });
day('CHM Sukkot day 4', '2025-10-10', null,
  { has: ['chol_hamoed_sukkot', 'hoshanot_day', 'sukkot_day_4', 'skip_tefillin'], sukkotDay: 4 });
day('Hoshana Raba (Mon)', '2025-10-13', null,
  { has: ['hoshana_raba', 'sukkot_day_7', 'monday_thursday', 'hoshanot_day'], not: ['kriat_hatorah_mon_thu'], sukkotDay: 7 });
day('Shemini Atzeret (IL) = Simchat Torah', '2025-10-14', null, { has: ['shemini_atzeret', 'simchat_torah', 'mashiv_haruach'] });
day('Shemini Atzeret (chul)', '2025-10-14', { isInIsrael: false }, { has: ['shemini_atzeret'], not: ['simchat_torah'] });

console.log('\n── ימים נוראים ותעניות ──');
day('Rosh Hashana (Tue)', '2025-09-23', null,
  { has: ['rosh_hashanah', 'aseret_yemei_teshuva', 'hamelech_hakadosh', 'skip_tachanun'], not: ['avinu_malkeinu_ayt', 'avinu_malkeinu', 'rosh_chodesh'] });
day('Rosh Hashana on a Thursday (5785): no weekly parsha', '2024-10-03', null, { has: ['rosh_hashanah', 'monday_thursday'], not: ['kriat_hatorah_mon_thu'] });
day('Shabbat Shuva', '2025-09-27', null, { has: ['aseret_yemei_teshuva', 'shabbat'], not: ['avinu_malkeinu', 'avinu_malkeinu_ayt'] });
day('Tzom Gedaliah (Thu)', '2025-09-25', null,
  { has: ['fast_gedalia', 'fast_day', 'avinu_malkeinu_ayt', 'slichot_gedalia'], not: ['kriat_hatorah_mon_thu', 'avinu_malkeinu_fast'] });
day('Yom Kippur (Thu): no weekly parsha', '2025-10-02', null,
  { has: ['yom_kippur', 'avinu_malkeinu', 'fast_day', 'skip_tachanun'], not: ['kriat_hatorah_mon_thu'] });
day('Tisha B Av', '2026-07-23', null, { has: ['tisha_beav', 'fast_day', 'skip_tachanun'], not: ['avinu_malkeinu', 'avinu_malkeinu_fast'] });
day('Erev Tisha B Av (8 Av)', '2026-07-22', null, { not: ['tisha_beav', 'fast_day'] });
day('10 Tevet', '2026-12-20', null, { has: ['fast_10_tevet', 'fast_day', 'avinu_malkeinu_fast'], not: ['chanukah'] });

console.log('\n── עומר, ט"ו בשבט, אלול ──');
day('Lag BaOmer', '2026-05-05', null, { has: ['lag_baomer', 'skip_tachanun'], omer: 33 });
day('Omer day 8 (Nisan: no tachanun)', '2026-04-10', null, { has: ['omer_period', 'skip_tachanun'], omer: 8 });
day('Tu BiShvat', '2026-02-02', null, { has: ['tu_bishvat', 'skip_tachanun'] });
day('Elul weekday', '2026-09-01', null, { has: ['elul', 'ladavid_season'], not: ['slichot_elul', 'aseret_yemei_teshuva'] });

console.log('\n── טל ומטר ──');
day('Summer: no geshem, no tal umatar', '2026-07-01', null, { not: ['mashiv_haruach', 'tal_umatar'] });
day('After Shemini Atzeret, before 7 Cheshvan (IL): geshem, still "ותן ברכה"', '2025-10-27', null, { has: ['mashiv_haruach'], not: ['tal_umatar'] });
day('Tal umatar (IL, 8 Cheshvan)', '2025-10-30', null, { has: ['tal_umatar'] });
day('Same day in chul: not yet', '2025-10-30', { isInIsrael: false }, { has: ['mashiv_haruach'], not: ['tal_umatar'] });
day('Chul: 4 Dec 2025 not yet', '2025-12-04', { isInIsrael: false }, { not: ['tal_umatar'] });
day('Chul: 5 Dec 2025 (from the night of the 4th)', '2025-12-05', { isInIsrael: false }, { has: ['tal_umatar'] });

console.log('\n── שנה מעוברת: ולכפרת פשע ──');
day('30 Kislev 5787 (leap): RC + Chanukah, ולכפרת פשע', '2026-12-10', null,
  { has: ['rosh_chodesh', 'chanukah', 'leap_keferat_pashay'], not: ['rosh_hashanah', 'aseret_yemei_teshuva'] });
day('1 Tevet 5786 (not leap): no ולכפרת פשע', '2025-12-21', null, { not: ['leap_keferat_pashay'] });

console.log('\n=== CALENDAR: ' + (fail ? 'FAIL' : 'PASS') + ' (' + pass + ' passed, ' + fail + ' failed) ===');
process.exit(fail ? 1 : 0);
