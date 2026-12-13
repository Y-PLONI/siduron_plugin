/* apply-siddur-fixes.js — idempotent post-processing of data/siddur-data.js
 * (window.SIDDUR_DATA, the smart-siddur corpus: the omer, the fallback, and the
 * "סידור חכם" version of עדות המזרח that the reader can pick in the settings).
 *   node tools/apply-siddur-fixes.js
 * tools/build-data.js runs it after writing the file, so a rebuild keeps the
 * fixes. Each fix is keyed by template/segment id and no-ops once applied.
 *
 *  1. ברכו לפני "יוצר אור" נאמר בכל יום (במניין). בתבניות המקור הוא סומן
 *     exclude_flags: kriat_hatorah — ולכן נעלם בכל יום שיש בו קריאת התורה
 *     (שני/חמישי, ר"ח, תעניות, חנוכה…), בשלושת הנוסחים.
 *  2. ברכו שבסוף שחרית נאמר רק ביום שאין בו קריאת התורה. באשכנז ובספרד זה כבר
 *     כך במקור; בעדות המזרח ההחרגה חסרה (היא הודבקה בטעות לברכו שבתחילה).
 * After running: node tools/split-data.js (the installed plugin reads the chunks).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FILE = path.join(ROOT, 'data', 'siddur-data.js');
const NUSACHIM = ['ashkenaz', 'sfard', 'edot_mizrach'];

const src = fs.readFileSync(FILE, 'utf8');
const m = /^([\s\S]*?window\.SIDDUR_DATA = )([\s\S]*)(;\n)$/.exec(src);
if (!m) throw new Error('unexpected format: data/siddur-data.js');
const data = JSON.parse(m[2]);
if (JSON.stringify(data) !== m[2]) throw new Error('round-trip mismatch in siddur-data.js');

const log = [];
function barchuIn(templateId) {
  const t = data.templates[templateId];
  return t && (t.segments || []).filter(s => s.segment_id === 'barchu');
}
NUSACHIM.forEach(n => {
  (barchuIn('shacharit_birkot_kriat_shema_' + n) || []).forEach(s => {
    const i = (s.exclude_flags || []).indexOf('kriat_hatorah');
    if (i >= 0) { s.exclude_flags.splice(i, 1); log.push(n + ': ברכו לפני יוצר אור — בכל יום'); }
  });
  (barchuIn('shacharit_sof_hatfila_' + n) || []).forEach(s => {
    s.exclude_flags = s.exclude_flags || [];
    if (s.exclude_flags.indexOf('kriat_hatorah') < 0) { s.exclude_flags.push('kriat_hatorah'); log.push(n + ': ברכו בסוף — רק ביום בלי קריאת התורה'); }
  });
});

if (log.length) {
  fs.writeFileSync(FILE, m[1] + JSON.stringify(data) + m[3], 'utf8');
  log.forEach(l => console.log('  ' + l));
} else console.log('  siddur-data.js: nothing to fix');
