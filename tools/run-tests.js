/* run-tests.js — every test suite, in a fresh process each, plus the data-chunk
 * check. Exits 1 if any of them fails (CI gate: .github/workflows/test.yml and
 * the publish workflow run `npm test`, which runs this).
 *   node tools/run-tests.js            all suites
 *   node tools/run-tests.js logic dom  only the named ones (test-<name>.js)
 */
'use strict';
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');

const SUITES = [
  // No DOM: the engine, the corpora and the renderers.
  'calendar', 'logic', 'extras', 'assemble', 'fuzz', 'teamim',
  // jsdom: the real index.html and the UI.
  'dom', 'interactions', 'lazy', 'today', 'features', 'theme', 'scroll',
];
const only = process.argv.slice(2);
const run = only.length ? SUITES.filter(s => only.indexOf(s) >= 0) : SUITES;
if (only.length && run.length !== only.length) {
  console.error('unknown suite(s): ' + only.filter(s => SUITES.indexOf(s) < 0).join(', ') + ' — known: ' + SUITES.join(', '));
  process.exit(2);
}

const results = [];
function step(name, args) {
  const t = Date.now();
  const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const out = (r.stdout || '') + (r.stderr || '');
  const ok = r.status === 0;
  const failed = out.split('\n').filter(l => /^\s*✗/.test(l));
  results.push({ name, ok, ms: Date.now() - t, passed: (out.match(/^\s*✓/gm) || []).length, failed: failed.length });
  // Quiet on success; the whole log on failure, so CI shows the cause.
  console.log((ok ? '✓ ' : '✗ ') + name + ' (' + ((Date.now() - t) / 1000).toFixed(1) + 's)');
  if (!ok) console.log(out.split('\n').map(l => '    ' + l).join('\n'));
}

run.forEach(s => step('test-' + s, [path.join('tools', 'test-' + s + '.js')]));
if (!only.length) step('split-data --check', [path.join('tools', 'split-data.js'), '--check']);

const bad = results.filter(r => !r.ok);
const total = results.reduce((n, r) => n + r.passed, 0);
console.log('\n' + (bad.length ? 'FAIL' : 'PASS') + ': ' + (results.length - bad.length) + '/' + results.length +
  ' suites, ' + total + ' passed checks' + (bad.length ? ' — failed: ' + bad.map(r => r.name).join(', ') : ''));
process.exit(bad.length ? 1 : 0);
