/* Demand-loaded, offline prayer data. Only local <script src> is used because
 * the supported file:// WebViews do not consistently permit fetch(JSON).
 * The current view pins its dependencies; a small LRU retains recent views.
 * Limits count unshared serialized source bytes, not engine heap usage. The
 * active view and pending loads stay pinned even if they exceed the budget.
 */
(function (global) {
  'use strict';
  var MAX_ENTRIES = 6, MAX_BYTES = 3 * 1024 * 1024, TIMEOUT_MS = 30000;
  var pending = Object.create(null), resident = Object.create(null);
  var retained = Object.create(null), clock = 0, attempt = 0;
  function specs() { return global.SIDURON_CATALOG && global.SIDURON_CATALOG.chunks || {}; }
  function spec(key) { return specs()[key]; }
  function value(key) {
    var s = spec(key), node = global;
    if (!s) return null;
    for (var i = 0; i < s.path.length && node; i++) node = node[s.path[i]];
    return node || null;
  }
  function touch(key) {
    if (!resident[key]) {
      var s = spec(key);
      resident[key] = { bytes: s.weight || s.bytes, used: 0 };
    }
    resident[key].used = ++clock;
  }
  function remove(key) {
    var p = spec(key).path, node = global;
    for (var i = 0; i < p.length - 1 && node; i++) node = node[p[i]];
    if (node) delete node[p[p.length - 1]];
    delete resident[key];
  }
  function trim(protect) {
    var keys = Object.keys(resident), bytes = 0;
    keys.forEach(function (key) { bytes += resident[key].bytes; });
    keys.sort(function (a, b) { return resident[a].used - resident[b].used; });
    var count = keys.length;
    for (var i = 0; i < keys.length && (count > MAX_ENTRIES || bytes > MAX_BYTES); i++) {
      var key = keys[i];
      if (retained[key] || pending[key] || key === protect) continue;
      bytes -= resident[key].bytes; count--; remove(key);
    }
  }
  function retain(keys) {
    retained = Object.create(null);
    (keys || []).forEach(function (key) {
      if (!spec(key)) return;
      retained[key] = true;
      if (value(key)) touch(key);
    });
    trim();
  }
  function loaded(key) {
    if (!value(key)) return false;
    if (resident[key]) resident[key].used = ++clock;
    return true;
  }
  function register(key, payload) {
    var s = spec(key);
    if (!s) throw new Error('Unknown data chunk: ' + key);
    // A timed-out script may execute after its retry. Its result must not
    // overwrite the newer attempt (or resurrect already evicted data).
    var script = global.document && global.document.currentScript;
    var token = script && script.getAttribute('data-attempt');
    if (token && (!pending[key] || String(pending[key].token) !== token)) return;
    var node = global, path = s.path;
    for (var i = 0; i < path.length - 1; i++) node = node[path[i]] || (node[path[i]] = {});
    node[path[path.length - 1]] = payload;
    touch(key);
  }
  function load(key) {
    var s = spec(key);
    if (!s) return Promise.reject(new Error('Unknown data chunk: ' + key));
    if (loaded(key)) { touch(key); trim(key); return Promise.resolve(); }
    if (pending[key]) return pending[key].promise;
    var doc = global.document;
    if (!doc || !doc.createElement) return Promise.reject(new Error('Cannot load ' + s.src));
    var resolve, reject;
    var promise = new Promise(function (yes, no) { resolve = yes; reject = no; });
    var script = doc.createElement('script');
    var record = { token: ++attempt, promise: promise }, done = false, timer;
    pending[key] = record;
    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      script.onload = script.onerror = null;
      if (script.parentNode) script.parentNode.removeChild(script);
      if (pending[key] === record) delete pending[key];
      if (error) { trim(); reject(error); }
      else { touch(key); trim(key); resolve(); }
    }
    script.onload = function () {
      finish(loaded(key) ? null : new Error(s.src + ' did not register its data'));
    };
    script.onerror = function () { finish(new Error('Failed to load ' + s.src)); };
    timer = setTimeout(function () { finish(new Error('Timeout loading ' + s.src)); }, TIMEOUT_MS);
    script.async = true;
    script.setAttribute('data-lazy', key);
    script.setAttribute('data-attempt', String(record.token));
    script.src = s.src;
    try { (doc.head || doc.body || doc.documentElement).appendChild(script); }
    catch (error) { finish(error); }
    return promise;
  }
  global.SiduronData = {
    register: register, loaded: loaded, load: load, retain: retain,
    has: function (key) { return !!spec(key); },
  };
})(typeof window !== 'undefined' ? window : this);
