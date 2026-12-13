/*
 * Demo mode: a tiny stand-in for Google Apps Script services so backend/Code.gs
 * runs unchanged in the browser (and in Node for tests) against sample data.
 * Nothing here talks to Google. Data lives in this browser's localStorage.
 */
(function (root) {
  'use strict';

  /* ---------- SHA-256 / HMAC (pure JS, returns signed bytes like Apps Script) ---------- */
  function utf8(str) {
    if (Array.isArray(str)) return str.map(function (b) { return b & 255; });
    return Array.from(new TextEncoder().encode(String(str)));
  }
  var K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  function sha256(bytes) {
    var H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    var l = bytes.length, msg = bytes.slice(); msg.push(0x80);
    while (msg.length % 64 !== 56) msg.push(0);
    var bits = l * 8;
    for (var i = 7; i >= 0; i--) msg.push(i >= 4 ? 0 : (bits >>> (i * 8)) & 255);
    var w = new Array(64);
    for (var o = 0; o < msg.length; o += 64) {
      for (var t = 0; t < 16; t++) w[t] = (msg[o+4*t]<<24)|(msg[o+4*t+1]<<16)|(msg[o+4*t+2]<<8)|msg[o+4*t+3];
      for (t = 16; t < 64; t++) {
        var s0 = ror(w[t-15],7)^ror(w[t-15],18)^(w[t-15]>>>3), s1 = ror(w[t-2],17)^ror(w[t-2],19)^(w[t-2]>>>10);
        w[t] = (w[t-16]+s0+w[t-7]+s1)|0;
      }
      var a=H[0],b=H[1],c=H[2],d=H[3],e=H[4],f=H[5],g=H[6],h=H[7];
      for (t = 0; t < 64; t++) {
        var S1 = ror(e,6)^ror(e,11)^ror(e,25), ch = (e&f)^(~e&g), t1 = (h+S1+ch+K[t]+w[t])|0;
        var S0 = ror(a,2)^ror(a,13)^ror(a,22), mj = (a&b)^(a&c)^(b&c), t2 = (S0+mj)|0;
        h=g; g=f; f=e; e=(d+t1)|0; d=c; c=b; b=a; a=(t1+t2)|0;
      }
      H[0]=(H[0]+a)|0;H[1]=(H[1]+b)|0;H[2]=(H[2]+c)|0;H[3]=(H[3]+d)|0;H[4]=(H[4]+e)|0;H[5]=(H[5]+f)|0;H[6]=(H[6]+g)|0;H[7]=(H[7]+h)|0;
    }
    var out = []; H.forEach(function (x) { out.push((x>>>24)&255,(x>>>16)&255,(x>>>8)&255,x&255); });
    return out;
  }
  function ror(x, n) { return (x >>> n) | (x << (32 - n)); }
  function hmac(msg, key) {
    var k = utf8(key); if (k.length > 64) k = sha256(k);
    while (k.length < 64) k.push(0);
    var ipad = k.map(function (b) { return b ^ 0x36; }), opad = k.map(function (b) { return b ^ 0x5c; });
    return sha256(opad.concat(sha256(ipad.concat(utf8(msg)))));
  }
  function signed(bytes) { return bytes.map(function (b) { return b > 127 ? b - 256 : b; }); }
  function b64url(bytes) {
    var bin = ''; utf8(bytes).forEach(function (b) { bin += String.fromCharCode(b); });
    var s = typeof btoa === 'function' ? btoa(bin) : Buffer.from(bin, 'binary').toString('base64');
    return s.replace(/\+/g, '-').replace(/\//g, '_');
  }

  /* ---------- display formatting like Google Sheets ---------- */
  var TZ = 'America/Chicago';
  function parts(d) {
    var f = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true, weekday: 'long' });
    var o = {}; f.formatToParts(d).forEach(function (p) { o[p.type] = p.value; }); return o;
  }
  function formatDate(d, tz, pat) {
    var p = parts(d), mm = ('0' + p.month).slice(-2), dd = ('0' + p.day).slice(-2);
    if (pat === 'yyyy-MM-dd') return p.year + '-' + mm + '-' + dd;
    if (pat === 'M/d/yyyy') return p.month + '/' + p.day + '/' + p.year;
    return p.month + '/' + p.day + '/' + String(p.year).slice(2) + ' ' + p.hour + ':' + p.minute + ' ' + p.dayPeriod;
  }
  function store(v) {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) return formatDate(v, TZ, 'datetime');
    if (typeof v === 'string' && v.charAt(0) === "'") return v.slice(1);
    return v;
  }
  function show(v) { return v === null || v === undefined ? '' : String(v); }

  /* ---------- Sheets ---------- */
  function Sheet(name, rows, onWrite) { this.name = name; this.rows = rows; this.onWrite = onWrite; }
  Sheet.prototype.getName = function () { return this.name; };
  Sheet.prototype.getLastRow = function () {
    for (var r = this.rows.length - 1; r >= 0; r--) if ((this.rows[r] || []).some(function (v) { return v !== '' && v !== null && v !== undefined; })) return r + 1;
    return 0;
  };
  Sheet.prototype.getLastColumn = function () {
    var m = 0; this.rows.forEach(function (r) { if (r && r.length > m) m = r.length; }); return m;
  };
  Sheet.prototype.getRange = function (row, col, nr, nc) { return new Range(this, row, col, nr || 1, nc || 1); };
  Sheet.prototype.appendRow = function (arr) {
    this.rows[this.getLastRow()] = arr.map(store); this.onWrite();
  };
  function Range(sh, r, c, nr, nc) { this.sh = sh; this.r = r; this.c = c; this.nr = nr; this.nc = nc; }
  Range.prototype._get = function (fmt) {
    var out = [];
    for (var i = 0; i < this.nr; i++) {
      var row = this.sh.rows[this.r - 1 + i] || [], line = [];
      for (var j = 0; j < this.nc; j++) line.push(fmt(row[this.c - 1 + j]));
      out.push(line);
    }
    return out;
  };
  Range.prototype.getDisplayValues = function () { return this._get(show); };
  Range.prototype.getValues = function () { return this._get(function (v) { return v === undefined ? '' : v; }); };
  Range.prototype.setValues = function (vals) {
    for (var i = 0; i < vals.length; i++) {
      var ri = this.r - 1 + i; this.sh.rows[ri] = this.sh.rows[ri] || [];
      for (var j = 0; j < vals[i].length; j++) this.sh.rows[ri][this.c - 1 + j] = store(vals[i][j]);
    }
    this.sh.onWrite(); return this;
  };
  Range.prototype.setValue = function (v) { return this.setValues([[v]]); };
  Range.prototype.clearContent = function () {
    var blank = []; for (var i = 0; i < this.nr; i++) { var l = []; for (var j = 0; j < this.nc; j++) l.push(''); blank.push(l); }
    return this.setValues(blank);
  };

  /* ---------- install ---------- */
  function install(g, seed, opts) {
    opts = opts || {};
    var db = opts.load ? opts.load() : null;
    if (!db) db = JSON.parse(JSON.stringify(seed));
    var save = function () { if (opts.save) opts.save(db); };
    var sheets = {};
    Object.keys(db.sheets).forEach(function (n) { sheets[n] = new Sheet(n, db.sheets[n], save); });
    var props = db.props = db.props || {};
    var cache = {};
    g.__demoMail = [];

    g.SpreadsheetApp = {
      getActiveSpreadsheet: function () { return { getSheetByName: function (n) { return sheets[n] || null; } }; },
      flush: function () {}
    };
    g.PropertiesService = { getScriptProperties: function () { return {
      getProperty: function (k) { return props[k] === undefined ? null : props[k]; },
      setProperty: function (k, v) { props[k] = String(v); save(); }
    }; } };
    g.CacheService = { getScriptCache: function () { return {
      get: function (k) { var o = cache[k]; if (!o || o.exp < Date.now()) { delete cache[k]; return null; } return o.v; },
      put: function (k, v, ttl) { cache[k] = { v: String(v), exp: Date.now() + (ttl || 600) * 1000 }; },
      remove: function (k) { delete cache[k]; }
    }; } };
    g.LockService = { getScriptLock: function () { return { tryLock: function () { return true; }, waitLock: function () {}, releaseLock: function () {} }; } };
    g.MailApp = {
      sendEmail: function (a, b, c) {
        var m = typeof a === 'object' ? a : { to: a, subject: b, body: c };
        g.__demoMail.push(m); if (opts.onMail) opts.onMail(m);
      },
      getRemainingDailyQuota: function () { return 100; }
    };
    g.Session = { getScriptTimeZone: function () { return TZ; }, getEffectiveUser: function () { return { getEmail: function () { return 'demo@example.com'; } }; } };
    g.Utilities = {
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      computeDigest: function (alg, s) { return signed(sha256(utf8(s))); },
      computeHmacSha256Signature: function (v, k) { return signed(hmac(v, k)); },
      base64EncodeWebSafe: b64url,
      getUuid: function () { return g.crypto && g.crypto.randomUUID ? g.crypto.randomUUID() : String(Math.random()).slice(2) + Date.now().toString(16); },
      formatDate: formatDate
    };
    g.ContentService = { MimeType: { JSON: 'json' }, createTextOutput: function (s) { return { s: s, setMimeType: function () { return this; } }; } };
    g.Logger = { log: function (x) { if (g.console) g.console.log(x); } };
    return db;
  }

  var api = { install: install, sha256Hex: function (s) { return sha256(utf8(s)).map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MockGAS = api;
})(typeof window !== 'undefined' ? window : globalThis);
