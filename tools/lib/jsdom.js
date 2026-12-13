/* jsdom for the DOM tests: the repo's devDependency (`npm ci`, as in CI), else the
 * local reference checkout (references/hebcal-build, not in git) that the tests
 * used before package.json existed. Not part of the plugin package (/tools/ is
 * excluded by .otzignore). */
'use strict';
const path = require('path');
module.exports = (function () {
  try { return require('jsdom'); } catch (e) {
    try { return require(path.join(__dirname, '..', '..', 'references', 'hebcal-build', 'node_modules', 'jsdom')); } catch (e2) {
      console.error('jsdom not found — run `npm ci` in the repo root.');
      throw e;
    }
  }
})();
