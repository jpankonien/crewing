/**
 * Crew Site – Google Apps Script backend
 * ------------------------------------------------------------
 * Paste this file into the Apps Script project bound to the crew database Sheet
 * (Extensions > Apps Script). Run setup() once, then Deploy > Web app
 * (Execute as: Me, Who has access: Anyone). See README.md.
 *
 * The site talks to doPost() with JSON: { action, token, ...params }.
 * Every response is { ok: true, data } or { ok: false, error, code }.
 *
 * The backend only reads INPUT columns (by header name) – the grey formula
 * columns in the Sheet are for humans and are never relied on here.
 */

var CFG = {
  TOKEN_DAYS: 30,          // how long a sign-in lasts
  CODE_TTL_SEC: 600,       // sign-in code lifetime (10 min)
  CODE_MAX_TRIES: 5,       // wrong guesses before a code is burned
  CODE_MAX_PER_HOUR: 5,    // codes per email per hour
  JOIN_MAX_PER_HOUR: 20,   // join requests site-wide per hour
  NOTE_MAX: 300
};

var TABS = {
  MASTER: 'Master Schedule', KEYS: 'Master Key Columns', SPORTS: 'Sports', POS: 'Positions',
  CAMS: 'Camera Positions', DSCHED: 'Default Schedule', LOC: 'Locations', ROSTER: 'Roster',
  GPOS: 'Game Positions', GSCHED: 'Game Schedule', GSTRIKE: 'Game Strike', AVAIL: 'Availability',
  LOG: 'Change Log'
};

// First key of each map is the row key: rows with it blank are ignored.
var H = {
  MASTER: { code: 'Game Code', date: 'Date', time: 'Time (Game / Tip)', onAir: 'On-Air Time (if different)',
    sport: 'Sport', opp: 'Opponent', game: 'Game', tri: 'Team TRI', venue: 'Venue', network: 'NETWORK',
    specials: 'SPECIALS', bc: 'Broadcast Crew', os: 'On-Site Crew', vb: 'Videoboard Crew',
    bcr: 'Broadcast Control Room', vcr: 'Videoboard Control Room', encoder: 'Encoder',
    locked: 'Locked', lockedBy: 'Locked By', lockedAt: 'Locked At', copiedFrom: 'Copied From Game', notes: 'Notes' },
  SPORTS: { code: 'Sport Code', name: 'Sport', venue: 'Default Venue' },
  POS: { name: 'Position', category: 'Category', crew: 'Crew', countsAs: 'Counts As (if not itself)',
    pattern: 'Label Pattern', trainable: 'Trainable', order: 'Order', active: 'Active' },
  CAMS: { id: 'Camera Position ID', venue: 'Venue', desc: 'Description', type: 'Type', lens: 'Lens',
    ccu: 'CCU / FS', path: 'Pathway to PCR', active: 'Active' },
  DSCHED: { sport: 'Sport Code', order: 'Order', label: 'Label', anchor: 'Anchor', offset: 'Offset (±H:MM)',
    crewCall: 'Crew Call?', crewCallFor: 'Crew Call For', notes: 'Notes' },
  LOC: { name: 'Location', type: 'Type', parent: 'Parent Venue' },
  ROSTER: { email: 'Email', name: 'Name', phone: 'Phone', title: 'Title', status: 'Status', editor: 'Editor',
    admin: 'Admin', hide: 'Hide Phone', joined: 'Joined', notes: 'Notes' },
  GPOS: { game: 'Game Code', crew: 'Crew', order: 'Order', slot: 'Slot Label', position: 'Position',
    camNum: 'Camera #', camId: 'Camera Position ID', email: 'Assigned Email', source: 'Source',
    copiedFrom: 'Copied From', notes: 'Notes' },
  GSCHED: { game: 'Game Code', order: 'Order', label: 'Label', anchor: 'Anchor', offset: 'Offset (±H:MM)',
    override: 'Fixed Time Override', crewCall: 'Crew Call?', crewCallFor: 'Crew Call For', source: 'Source', notes: 'Notes' },
  GSTRIKE: { game: 'Game Code', order: 'Order', dept: 'Department', instr: 'Instruction' },
  AVAIL: { game: 'Game Code', email: 'Email', status: 'Status', note: 'Note', updated: 'Updated At' }
};

var CREWS = ['Broadcast', 'On-Site', 'Videoboard'];
var STATUSES = ['Available', 'Maybe', 'Unavailable'];
var CAMERA_OP = 'Camera Operator';

/* ============================== ENTRY POINTS ============================== */

function doPost(e) {
  var req;
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json_({ ok: false, error: 'Bad request', code: 'BAD' }); }
  return json_(handle_(req));
}

function doGet() {
  return json_({ ok: true, data: { app: appName_(), status: 'running' } });
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

var ROUTES = {
  // public
  publicSchedule: { level: 'public', fn: apiPublicSchedule_ },
  requestCode: { level: 'public', fn: apiRequestCode_ },
  verifyCode: { level: 'public', fn: apiVerifyCode_ },
  requestJoin: { level: 'public', fn: apiRequestJoin_ },
  verifyJoin: { level: 'public', fn: apiVerifyJoin_ },
  // members
  me: { level: 'member', fn: apiMe_ },
  games: { level: 'member', fn: apiGames_ },
  setAvailability: { level: 'member', fn: apiSetAvailability_, write: true },
  crewSheet: { level: 'member', fn: apiCrewSheet_ },
  myProfile: { level: 'member', fn: apiMyProfile_ },
  // editors
  editorData: { level: 'editor', fn: apiEditorData_ },
  gameRows: { level: 'editor', fn: apiGameRows_ },
  saveGame: { level: 'editor', fn: apiSaveGame_, write: true },
  people: { level: 'editor', fn: apiPeople_ },
  // admins
  setLock: { level: 'admin', fn: apiSetLock_, write: true },
  approve: { level: 'admin', fn: apiApprove_, write: true }
};

function handle_(req) {
  MEMO = {};
  var lock = null;
  try {
    req = req || {};
    var route = ROUTES[req.action];
    if (!route) throw err_('BAD', 'Unknown action.');
    var user = route.level === 'public' ? null : auth_(req, route.level);
    if (route.write) {
      lock = LockService.getScriptLock();
      if (!lock.tryLock(20000)) throw err_('BUSY', 'The site is busy – please try again.');
    }
    var data = route.fn(req, user);
    return { ok: true, data: data };
  } catch (e) {
    if (e && e.appCode) return { ok: false, error: e.message, code: e.appCode };
    console.error(e && e.stack ? e.stack : e);
    return { ok: false, error: 'Server error: ' + (e && e.message ? e.message : e), code: 'SERVER' };
  } finally {
    if (lock) { try { SpreadsheetApp.flush(); } catch (x) {} lock.releaseLock(); }
  }
}

function err_(code, msg) { var e = new Error(msg); e.appCode = code; return e; }

/* ============================== SETUP HELPERS ============================== */

/** Run once from the Apps Script editor. Creates the token secret and checks the Sheet. */
function setup() {
  secret_();
  var problems = checkSetup();
  if (problems.length) throw new Error('Setup problems:\n' + problems.join('\n'));
  Logger.log('Setup OK. Email quota left today: ' + MailApp.getRemainingDailyQuota());
}

/** Verifies every tab and header the site needs. Returns a list of problems. */
function checkSetup() {
  var problems = [];
  var map = { MASTER: H.MASTER, SPORTS: H.SPORTS, POS: H.POS, CAMS: H.CAMS, DSCHED: H.DSCHED, LOC: H.LOC,
    ROSTER: H.ROSTER, GPOS: H.GPOS, GSCHED: H.GSCHED, GSTRIKE: H.GSTRIKE, AVAIL: H.AVAIL };
  Object.keys(map).forEach(function (k) {
    try { readTable_(TABS[k], map[k]); } catch (e) { problems.push('• ' + e.message); }
  });
  if (!ss_().getSheetByName(TABS.LOG)) problems.push('• Missing tab "' + TABS.LOG + '"');
  Logger.log(problems.length ? problems.join('\n') : 'All tabs and headers found.');
  return problems;
}

/** Sends yourself a test email (also triggers the Gmail permission prompt). */
function testEmail() {
  var me = Session.getEffectiveUser().getEmail();
  MailApp.sendEmail(me, appName_() + ' test email', 'Email sending works.');
  Logger.log('Sent to ' + me + '. Quota left: ' + MailApp.getRemainingDailyQuota());
}

/* ============================== SHEET ACCESS ============================== */

var MEMO = {};

function ss_() {
  if (!MEMO._ss) MEMO._ss = SpreadsheetApp.getActiveSpreadsheet();
  return MEMO._ss;
}

function sheet_(tab) {
  var sh = ss_().getSheetByName(tab);
  if (!sh) throw err_('SETUP', 'Missing tab "' + tab + '" in the database Sheet.');
  return sh;
}

function norm_(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase(); }
function str_(v) { return String(v == null ? '' : v).trim(); }
function yes_(v) { return /^(y|yes|true)$/i.test(str_(v)); }

/** Reads a tab by header names. Returns { sh, idx, rows, width, headers }. */
function readTable_(tab, map, opts) {
  opts = opts || {};
  var key = tab + (opts.allCols ? ':all' : '');
  if (MEMO[key]) return MEMO[key];
  var sh = sheet_(tab);
  var lastCol = Math.max(sh.getLastColumn(), 1);
  var headers = sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  var hn = headers.map(norm_);
  var idx = {}, maxIdx = 0;
  Object.keys(map).forEach(function (k) {
    var i = hn.indexOf(norm_(map[k]));
    if (i < 0) throw err_('SETUP', 'Missing column "' + map[k] + '" on tab "' + tab + '".');
    idx[k] = i; if (i > maxIdx) maxIdx = i;
  });
  var width = opts.allCols ? lastCol : maxIdx + 1;
  var lastRow = sh.getLastRow();
  var vals = lastRow > 1 ? sh.getRange(2, 1, lastRow - 1, width).getDisplayValues() : [];
  var first = Object.keys(map)[0];
  var rows = [];
  for (var r = 0; r < vals.length; r++) {
    if (str_(vals[r][idx[first]]) === '') continue;
    var o = { _row: r + 2, _raw: vals[r] };
    for (var k in idx) o[k] = str_(vals[r][idx[k]]);
    rows.push(o);
  }
  var t = { sh: sh, idx: idx, rows: rows, width: width, headers: headers, lastDataRow: rows.length ? rows[rows.length - 1]._row : 1 };
  MEMO[key] = t;
  return t;
}

/** Text values are written with a leading apostrophe so Sheets never turns them into dates, numbers or formulas. */
function cell_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (v instanceof Date || typeof v === 'number' || typeof v === 'boolean') return v;
  return "'" + String(v);
}

/**
 * Rewrites the input block (columns A..last input column) of a per-game tab:
 * keeps every row that `keep` returns true for, then appends `newRows`.
 * Formula columns to the right are untouched (they reference their own row).
 */
function rewriteBlock_(tab, map, keep, newRows) {
  var t = readTable_(tab, map);
  var cols = Object.keys(map);
  var width = 0; cols.forEach(function (k) { width = Math.max(width, t.idx[k] + 1); });
  var out = [];
  var oldCount = t.lastDataRow - 1;
  // Re-read the kept rows as raw values so numbers and dates keep their type.
  var raw = oldCount > 0 ? t.sh.getRange(2, 1, oldCount, width).getValues() : [];
  t.rows.forEach(function (r) {
    if (!keep(r)) return;
    out.push(raw[r._row - 2].map(function (v) { return v === '' || v === null ? '' : cell_(v); }));
  });
  newRows.forEach(function (o) {
    var arr = []; for (var i = 0; i < width; i++) arr.push('');
    cols.forEach(function (k) { if (o[k] !== undefined) arr[t.idx[k]] = cell_(o[k]); });
    out.push(arr);
  });
  if (oldCount > 0) t.sh.getRange(2, 1, oldCount, width).clearContent();
  if (out.length) t.sh.getRange(2, 1, out.length, width).setValues(out);
  delete MEMO[tab]; delete MEMO[tab + ':all'];
}

function setCells_(tab, map, rowNum, values) {
  var t = readTable_(tab, map);
  Object.keys(values).forEach(function (k) {
    t.sh.getRange(rowNum, t.idx[k] + 1).setValue(cell_(values[k]));
  });
  delete MEMO[tab]; delete MEMO[tab + ':all'];
}

function log_(user, action, game, tab, item, oldV, newV) {
  try {
    sheet_(TABS.LOG).appendRow([new Date(), cell_(user ? user.email : ''), cell_(action), cell_(game || ''),
      cell_(tab || ''), cell_(item || ''), cell_(oldV || ''), cell_(newV || '')]);
  } catch (e) { console.error('log failed: ' + e); }
}

/* ============================== DATES & TIMES ============================== */

function tz_() { return Session.getScriptTimeZone() || 'America/Chicago'; }
function today_() { return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd'); }

/** '12/5/26', '12/5/2026', '2026-12-05' -> '2026-12-05' (or '' if unparseable) */
function isoDate_(s) {
  s = str_(s); var m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return m[1] + '-' + pad_(m[2]) + '-' + pad_(m[3]);
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/))) {
    var y = m[3].length === 2 ? '20' + m[3] : m[3];
    return y + '-' + pad_(m[1]) + '-' + pad_(m[2]);
  }
  return '';
}
function pad_(n) { n = String(n); return n.length < 2 ? '0' + n : n; }

/** '11:00 AM', '11:00:00 AM', '14:05' -> minutes after midnight, or null */
function parseTime_(s) {
  s = str_(s).toUpperCase(); var m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/);
  if (!m) return null;
  var h = Number(m[1]), mi = Number(m[2]);
  if (m[3] === 'PM' && h < 12) h += 12;
  if (m[3] === 'AM' && h === 12) h = 0;
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}
function fmtTime_(min) {
  if (min === null || min === undefined) return '';
  min = ((min % 1440) + 1440) % 1440;
  var h = Math.floor(min / 60), m = min % 60, ap = h >= 12 ? 'PM' : 'AM';
  var hh = h % 12 === 0 ? 12 : h % 12;
  return hh + ':' + pad_(m) + ' ' + ap;
}
/** '-4:45' -> -285, '+0:15' -> 15, '0:00' -> 0, else null */
function parseOffset_(s) {
  var m = str_(s).match(/^([+-])?(\d{1,2}):(\d{2})$/);
  if (!m || Number(m[3]) > 59) return null;
  var v = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === '-' ? -v : v;
}

/** Works out the clock time of each schedule row for a game. */
function scheduleTimes_(game, rows) {
  var gt = parseTime_(game.time);
  var oa = parseTime_(game.onAir); if (oa === null) oa = gt;
  return rows.map(function (r) {
    var ov = parseTime_(r.override);
    if (ov !== null) return fmtTime_(ov);
    var base = r.anchor === 'On-Air' ? oa : gt;
    var off = parseOffset_(r.offset);
    if (base === null) return 'TBD';
    if (off === null) return '';
    return fmtTime_(base + off);
  });
}

/* ============================== DATA LOADERS ============================== */

function sports_() {
  return readTable_(TABS.SPORTS, H.SPORTS).rows.map(function (r) { return { code: r.code, name: r.name, venue: r.venue }; });
}

function games_() {
  if (MEMO._games) return MEMO._games;
  var byName = {}; sports_().forEach(function (s) { byName[norm_(s.name)] = s.code; });
  var list = readTable_(TABS.MASTER, H.MASTER).rows.map(function (r) {
    return {
      code: r.code, date: isoDate_(r.date), dateText: r.date, time: r.time, onAir: r.onAir,
      sport: r.sport, sportCode: byName[norm_(r.sport)] || '', opp: r.opp, game: r.game, tri: r.tri,
      venue: r.venue, network: r.network, specials: r.specials,
      crews: { Broadcast: yes_(r.bc), 'On-Site': yes_(r.os), Videoboard: yes_(r.vb) },
      bcr: r.bcr, vcr: r.vcr, encoder: r.encoder,
      locked: yes_(r.locked), lockedBy: r.lockedBy, lockedAt: r.lockedAt, copiedFrom: r.copiedFrom, notes: r.notes,
      _row: r._row
    };
  });
  list.sort(function (a, b) { return (a.date + pad4_(parseTime_(a.time))).localeCompare(b.date + pad4_(parseTime_(b.time))); });
  MEMO._games = list;
  return list;
}
function pad4_(n) { n = n === null ? 9999 : n; return ('0000' + n).slice(-4); }

function game_(code) {
  code = str_(code);
  var g = games_().filter(function (x) { return x.code === code; })[0];
  if (!g) throw err_('NOTFOUND', 'Game "' + code + '" is not on the Master Schedule.');
  return g;
}

function publicGame_(g) {
  return { code: g.code, date: g.date, time: g.time || 'TBD', onAir: g.onAir, sport: g.sport, sportCode: g.sportCode,
    opp: g.opp, network: g.network, specials: g.specials, venue: g.venue, crews: g.crews, bcr: g.bcr, vcr: g.vcr,
    locked: g.locked, lockedBy: g.lockedBy, lockedAt: g.lockedAt, copiedFrom: g.copiedFrom };
}

function catalog_() {
  return readTable_(TABS.POS, H.POS).rows.map(function (r) {
    return { name: r.name, category: r.category, crew: r.crew, countsAs: r.countsAs || r.name, pattern: r.pattern,
      trainable: yes_(r.trainable), order: Number(r.order) || 999, active: !/^n/i.test(r.active) };
  });
}
function catalogMap_() {
  if (MEMO._cat) return MEMO._cat;
  var m = {}; catalog_().forEach(function (p) { m[p.name] = p; }); MEMO._cat = m; return m;
}
function countsAs_(pos) { var p = catalogMap_()[pos]; return p ? p.countsAs : pos; }

function cameras_() {
  return readTable_(TABS.CAMS, H.CAMS).rows.map(function (r) {
    return { id: r.id, venue: r.venue, desc: r.desc, type: r.type, lens: r.lens, ccu: r.ccu, path: r.path, active: !/^n/i.test(r.active) };
  });
}
function cameraMap_() {
  if (MEMO._cam) return MEMO._cam;
  var m = {}; cameras_().forEach(function (c) { m[c.id] = c; }); MEMO._cam = m; return m;
}

function locations_() {
  return readTable_(TABS.LOC, H.LOC).rows.map(function (r) { return { name: r.name, type: r.type, parent: r.parent }; });
}

function roster_() {
  if (MEMO._roster) return MEMO._roster;
  var t = readTable_(TABS.ROSTER, H.ROSTER, { allCols: true });
  var trainStart = t.idx.notes + 1;
  var trainCols = [];
  for (var c = trainStart; c < t.headers.length; c++) if (str_(t.headers[c])) trainCols.push({ i: c, key: str_(t.headers[c]) });
  var list = t.rows.map(function (r) {
    var training = {};
    trainCols.forEach(function (tc) {
      var v = str_(r._raw[tc.i]);
      if (v && !/^not\s*trained$/i.test(v)) training[tc.key] = v;
    });
    return { email: r.email.toLowerCase(), name: r.name, phone: r.phone, title: r.title, status: r.status || 'Active',
      editor: yes_(r.editor) || yes_(r.admin), admin: yes_(r.admin), hide: yes_(r.hide), joined: r.joined,
      training: training, _row: r._row };
  });
  MEMO._roster = { list: list, trainKeys: trainCols.map(function (x) { return x.key; }), table: t };
  return MEMO._roster;
}
function person_(email) {
  email = str_(email).toLowerCase();
  return roster_().list.filter(function (p) { return p.email === email; })[0] || null;
}

function gamePositions_(code) {
  return readTable_(TABS.GPOS, H.GPOS).rows.filter(function (r) { return r.game === code; }).map(posRow_)
    .sort(posSort_);
}
function posRow_(r) {
  return { crew: r.crew, order: Number(r.order) || 0, slot: r.slot, position: r.position,
    camNum: r.camNum, camId: r.camId, email: r.email.toLowerCase(), source: r.source, copiedFrom: r.copiedFrom, notes: r.notes };
}
function posSort_(a, b) {
  var ca = CREWS.indexOf(a.crew), cb = CREWS.indexOf(b.crew);
  return ca !== cb ? ca - cb : a.order - b.order;
}
function gameSchedule_(code) {
  return readTable_(TABS.GSCHED, H.GSCHED).rows.filter(function (r) { return r.game === code; }).map(function (r) {
    return { order: Number(r.order) || 0, label: r.label, anchor: r.anchor || 'Tip/Game Time', offset: r.offset,
      override: r.override, crewCall: yes_(r.crewCall), crewCallFor: r.crewCallFor, source: r.source, notes: r.notes };
  }).sort(function (a, b) { return a.order - b.order; });
}
function defaultSchedule_(sportCode) {
  return readTable_(TABS.DSCHED, H.DSCHED).rows.filter(function (r) { return r.sport === sportCode; }).map(function (r) {
    return { order: Number(r.order) || 0, label: r.label, anchor: r.anchor || 'Tip/Game Time', offset: r.offset,
      override: '', crewCall: yes_(r.crewCall), crewCallFor: r.crewCallFor, source: 'Default', notes: r.notes };
  }).sort(function (a, b) { return a.order - b.order; });
}
function gameStrike_(code) {
  return readTable_(TABS.GSTRIKE, H.GSTRIKE).rows.filter(function (r) { return r.game === code; }).map(function (r) {
    return { order: Number(r.order) || 0, dept: r.dept, instr: r.instr };
  }).sort(function (a, b) { return a.order - b.order; });
}
function availability_() {
  return readTable_(TABS.AVAIL, H.AVAIL).rows.map(function (r) {
    return { game: r.game, email: r.email.toLowerCase(), status: r.status, note: r.note, updated: r.updated };
  });
}

/** Run counts for everyone: { email: { key: { done, sched } } }. Keys are 'Counts As' names, plus 'Camera – Hard' etc. */
function runCounts_() {
  if (MEMO._runs) return MEMO._runs;
  var today = today_(), dates = {}, cams = cameraMap_(), out = {};
  games_().forEach(function (g) { dates[g.code] = g.date; });
  readTable_(TABS.GPOS, H.GPOS).rows.forEach(function (r) {
    var email = r.email.toLowerCase(); if (!email) return;
    var d = dates[r.game] || '';
    var bucket = d && d < today ? 'done' : 'sched';
    var keys = [countsAs_(r.position)];
    if (keys[0] === CAMERA_OP && cams[r.camId]) keys.push('Camera – ' + cams[r.camId].type);
    out[email] = out[email] || {};
    keys.forEach(function (k) {
      out[email][k] = out[email][k] || { done: 0, sched: 0 };
      out[email][k][bucket]++;
    });
  });
  MEMO._runs = out;
  return out;
}

function versionOf_(code) {
  var g = game_(code);
  var payload = JSON.stringify([gamePositions_(code), gameSchedule_(code), gameStrike_(code),
    g.crews, g.bcr, g.vcr, g.locked]);
  return hash_(payload).slice(0, 16);
}

/* ============================== AUTH ============================== */

function appName_() { return PropertiesService.getScriptProperties().getProperty('APP_NAME') || 'Crew Site'; }

function secret_() {
  var p = PropertiesService.getScriptProperties();
  var s = p.getProperty('TOKEN_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); p.setProperty('TOKEN_SECRET', s); }
  return s;
}
function hash_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s).map(function (b) {
    return ('0' + ((b + 256) % 256).toString(16)).slice(-2);
  }).join('');
}
function hmac_(s) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(s, secret_())).replace(/=+$/, '');
}
function safeEq_(a, b) {
  a = String(a); b = String(b); if (a.length !== b.length) return false;
  var d = 0; for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function makeToken_(email) {
  var body = email + '|' + (Date.now() + CFG.TOKEN_DAYS * 864e5);
  return body + '|' + hmac_(body);
}
function readToken_(t) {
  var p = String(t || '').split('|');
  if (p.length !== 3) return null;
  var body = p[0] + '|' + p[1];
  if (!safeEq_(hmac_(body), p[2])) return null;
  if (Number(p[1]) < Date.now()) return null;
  return p[0];
}

function auth_(req, level) {
  var email = readToken_(req.token);
  if (!email) throw err_('AUTH', 'Please sign in.');
  var p = person_(email);
  if (!p || p.status !== 'Active') throw err_('AUTH', 'Your account is not active.');
  if (level === 'editor' && !p.editor) throw err_('FORBIDDEN', 'Editors only.');
  if (level === 'admin' && !p.admin) throw err_('FORBIDDEN', 'Admins only.');
  return p;
}

function newCode_() {
  var hex = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  return ('000000' + (parseInt(hex, 16) % 1000000)).slice(-6);
}
function validEmail_(e) { return /^[^\s@|]+@[^\s@|]+\.[^\s@|]+$/.test(e) && e.length <= 120; }

function rateLimit_(key, max) {
  var c = CacheService.getScriptCache();
  var n = Number(c.get(key) || 0);
  if (n >= max) return false;
  c.put(key, String(n + 1), 3600);
  return true;
}

function sendCode_(email, code, purpose) {
  if (MailApp.getRemainingDailyQuota() < 1) throw err_('QUOTA', 'Email limit reached for today – try again tomorrow.');
  var what = purpose === 'join' ? 'confirm your request to join' : 'sign in';
  MailApp.sendEmail({
    to: email,
    subject: appName_() + ' code: ' + code,
    body: 'Your code to ' + what + ' is ' + code + '.\n\nIt expires in 10 minutes. ' +
      'If you did not request this, you can ignore this email.'
  });
}

function apiRequestCode_(req) {
  var email = str_(req.email).toLowerCase();
  var generic = { message: 'If that email is on the roster, a code is on its way. Check your inbox (and spam).' };
  if (!validEmail_(email)) throw err_('BAD', 'Enter a valid email address.');
  if (!rateLimit_('rl:' + hash_(email), CFG.CODE_MAX_PER_HOUR)) throw err_('RATE', 'Too many codes requested. Try again in an hour.');
  var p = person_(email);
  if (!p || p.status !== 'Active') return generic;
  var code = newCode_();
  CacheService.getScriptCache().put('otp:' + hash_(email), JSON.stringify({ h: hash_(code + email), n: 0 }), CFG.CODE_TTL_SEC);
  sendCode_(email, code, 'signin');
  return generic;
}

function checkCode_(prefix, email, code) {
  var c = CacheService.getScriptCache(), key = prefix + hash_(email);
  var raw = c.get(key);
  if (!raw) throw err_('CODE', 'That code has expired. Request a new one.');
  var o = JSON.parse(raw);
  if (o.n >= CFG.CODE_MAX_TRIES) { c.remove(key); throw err_('CODE', 'Too many wrong tries. Request a new code.'); }
  if (!safeEq_(o.h, hash_(str_(code) + email))) {
    o.n++; c.put(key, JSON.stringify(o), CFG.CODE_TTL_SEC);
    throw err_('CODE', 'That code is not right. ' + (CFG.CODE_MAX_TRIES - o.n) + ' tries left.');
  }
  c.remove(key);
  return o;
}

function apiVerifyCode_(req) {
  var email = str_(req.email).toLowerCase();
  checkCode_('otp:', email, req.code);
  var p = person_(email);
  if (!p || p.status !== 'Active') throw err_('AUTH', 'Your account is not active.');
  return { token: makeToken_(email), user: userOut_(p) };
}

function apiRequestJoin_(req) {
  var email = str_(req.email).toLowerCase();
  var name = str_(req.name).slice(0, 80), phone = str_(req.phone).slice(0, 30), title = str_(req.title);
  if (!name) throw err_('BAD', 'Enter your name.');
  if (!validEmail_(email)) throw err_('BAD', 'Enter a valid email address.');
  if (['Student', 'Freelance', 'Staff'].indexOf(title) < 0) throw err_('BAD', 'Choose Student, Freelance or Staff.');
  if (!rateLimit_('rlj:all', CFG.JOIN_MAX_PER_HOUR) || !rateLimit_('rl:' + hash_(email), CFG.CODE_MAX_PER_HOUR))
    throw err_('RATE', 'Too many requests. Try again later.');
  var msg = { message: 'Check your email for a 6-digit code to confirm your request.' };
  if (person_(email)) {
    // Already on the roster: tell them by email, reveal nothing on screen.
    if (MailApp.getRemainingDailyQuota() > 0)
      MailApp.sendEmail(email, appName_() + ': you are already on the roster',
        'Someone asked to join ' + appName_() + ' with this email. You are already on the roster – just sign in with this email. ' +
        'If your account is still pending, staff will approve it soon.');
    return msg;
  }
  var code = newCode_();
  CacheService.getScriptCache().put('join:' + hash_(email),
    JSON.stringify({ h: hash_(code + email), n: 0, name: name, phone: phone, title: title }), CFG.CODE_TTL_SEC);
  sendCode_(email, code, 'join');
  return msg;
}

function apiVerifyJoin_(req) {
  var email = str_(req.email).toLowerCase();
  var o = checkCode_('join:', email, req.code);
  if (person_(email)) return { message: 'You are already on the roster.' };
  var t = roster_().table;
  var row = []; for (var i = 0; i < t.headers.length; i++) row.push('');
  var vals = { email: email, name: o.name, phone: o.phone, title: o.title, status: 'Pending', editor: 'N', admin: 'N',
    hide: 'N', joined: Utilities.formatDate(new Date(), tz_(), 'M/d/yyyy'), notes: 'Requested via site' };
  Object.keys(vals).forEach(function (k) { row[t.idx[k]] = k === 'joined' ? vals[k] : cell_(vals[k]); });
  t.sh.appendRow(row);
  log_({ email: email }, 'Join request', '', TABS.ROSTER, email, '', 'Pending');
  return { message: 'Thanks! Your request is in. You can sign in once staff approve it.' };
}

function userOut_(p) {
  return { email: p.email, name: p.name, title: p.title, editor: p.editor, admin: p.admin };
}

/* ============================== MEMBER APIs ============================== */

function apiPublicSchedule_() {
  var today = today_();
  return {
    app: appName_(),
    games: games_().filter(function (g) { return g.date >= today; }).slice(0, 300).map(function (g) {
      return { code: g.code, date: g.date, time: g.time || 'TBD', sport: g.sport, opp: g.opp, network: g.network,
        crews: g.crews };
    })
  };
}

function apiMe_(req, user) { return { user: userOut_(user), app: appName_(), today: today_() }; }

function canEdit_(user, g) {
  if (!user.editor) return { ok: false, why: 'Editors only.' };
  if (g.locked) return { ok: false, why: 'Locked' + (g.lockedBy ? ' by ' + g.lockedBy : '') + '. An admin can unlock it.' };
  if (g.date && g.date < today_() && !user.admin) return { ok: false, why: 'This game is in the past. Only admins can change it.' };
  return { ok: true, why: '' };
}

function apiGames_(req, user) {
  var mine = {}, slots = {}, filled = {};
  readTable_(TABS.GPOS, H.GPOS).rows.forEach(function (r) {
    slots[r.game] = (slots[r.game] || 0) + 1;
    if (r.email) filled[r.game] = (filled[r.game] || 0) + 1;
    if (r.email.toLowerCase() === user.email) (mine[r.game] = mine[r.game] || []).push(r.slot);
  });
  var av = {};
  availability_().forEach(function (a) { if (a.email === user.email) av[a.game] = { status: a.status, note: a.note }; });
  return {
    user: userOut_(user), today: today_(), sports: sports_(),
    games: games_().map(function (g) {
      var o = publicGame_(g);
      o.mine = mine[g.code] || [];
      o.availability = av[g.code] || null;
      o.slots = slots[g.code] || 0;
      o.filled = filled[g.code] || 0;
      return o;
    })
  };
}

function apiSetAvailability_(req, user) {
  var g = game_(req.game);
  var status = str_(req.status), note = str_(req.note).slice(0, CFG.NOTE_MAX);
  if (status && STATUSES.indexOf(status) < 0) throw err_('BAD', 'Pick Available, Maybe or Unavailable.');
  if (g.locked) throw err_('LOCKED', 'This game is locked.');
  if (g.date && g.date < today_()) throw err_('PAST', 'This game has already happened.');
  var old = availability_().filter(function (a) { return a.game === g.code && a.email === user.email; })[0];
  rewriteBlock_(TABS.AVAIL, H.AVAIL,
    function (r) { return !(r.game === g.code && r.email.toLowerCase() === user.email); },
    status ? [{ game: g.code, email: user.email, status: status, note: note, updated: new Date() }] : []);
  log_(user, 'Availability', g.code, TABS.AVAIL, user.email, old ? old.status + (old.note ? ' – ' + old.note : '') : '',
    status ? status + (note ? ' – ' + note : '') : '(cleared)');
  return { status: status, note: note };
}

function apiCrewSheet_(req, user) {
  var g = game_(req.game);
  var cams = cameraMap_(), cat = catalogMap_();
  var people = {}; roster_().list.forEach(function (p) { people[p.email] = p; });
  var positions = gamePositions_(g.code).filter(function (p) { return g.crews[p.crew]; }).map(function (p) {
    var who = people[p.email];
    var cam = cams[p.camId] || null;
    return {
      crew: p.crew, slot: p.slot, position: p.position, notes: p.notes,
      camNum: p.camNum, cam: cam ? { id: cam.id, desc: cam.desc, type: cam.type, lens: cam.lens, ccu: cam.ccu, path: cam.path } : null,
      isCamera: (cat[p.position] ? cat[p.position].countsAs : p.position) === CAMERA_OP,
      name: who ? who.name : (p.email ? p.email : ''),
      phone: who && (!who.hide || user.editor) ? who.phone : '',
      email: who ? who.email : p.email,
      me: p.email === user.email
    };
  });
  var sched = gameSchedule_(g.code);
  var usingDefault = false;
  if (!sched.length) { sched = defaultSchedule_(g.sportCode); usingDefault = sched.length > 0; }
  var times = scheduleTimes_(g, sched);
  sched = sched.map(function (r, i) { r.timeText = times[i]; return r; });
  return { game: publicGame_(g), positions: positions, schedule: sched, scheduleIsDefault: usingDefault,
    strike: gameStrike_(g.code), canEdit: canEdit_(user, g).ok, user: userOut_(user) };
}

function apiMyProfile_(req, user) {
  var runs = runCounts_()[user.email] || {};
  var today = today_(), list = [];
  var gm = {}; games_().forEach(function (g) { gm[g.code] = g; });
  readTable_(TABS.GPOS, H.GPOS).rows.forEach(function (r) {
    if (r.email.toLowerCase() !== user.email) return;
    var g = gm[r.game]; if (!g) return;
    list.push({ code: g.code, date: g.date, time: g.time, sport: g.sport, opp: g.opp, slot: r.slot, crew: r.crew, upcoming: g.date >= today });
  });
  list.sort(function (a, b) { return a.date.localeCompare(b.date); });
  return { user: userOut_(user), training: user.training, trainKeys: roster_().trainKeys, runs: runs, assignments: list };
}

/* ============================== EDITOR APIs ============================== */

function apiEditorData_(req, user) {
  var g = game_(req.game);
  var ce = canEdit_(user, g);
  var sched = gameSchedule_(g.code), usingDefault = false;
  if (!sched.length) { sched = defaultSchedule_(g.sportCode); usingDefault = true; }
  var avail = {};
  availability_().forEach(function (a) { if (a.game === g.code) avail[a.email] = { status: a.status, note: a.note, updated: a.updated }; });
  // other games the same day, to flag double-booking
  var sameDay = {}, codes = {};
  games_().forEach(function (x) { if (x.date === g.date && x.code !== g.code) codes[x.code] = true; });
  var slotsPerGame = {};
  readTable_(TABS.GPOS, H.GPOS).rows.forEach(function (r) {
    slotsPerGame[r.game] = (slotsPerGame[r.game] || 0) + 1;
    var e = r.email.toLowerCase();
    if (codes[r.game] && e) (sameDay[e] = sameDay[e] || []).push(r.game + ' (' + r.slot + ')');
  });
  var runs = runCounts_();
  var people = roster_().list.filter(function (p) { return p.status === 'Active'; }).map(function (p) {
    return { email: p.email, name: p.name, title: p.title, training: p.training, runs: runs[p.email] || {},
      sameDay: sameDay[p.email] || [] };
  }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  var copyable = games_().filter(function (x) { return slotsPerGame[x.code] && x.code !== g.code; }).map(function (x) {
    return { code: x.code, date: x.date, sport: x.sport, sportCode: x.sportCode, opp: x.opp, slots: slotsPerGame[x.code] };
  });
  return {
    user: userOut_(user), today: today_(),
    game: publicGame_(g), canEdit: ce.ok, whyNot: ce.why,
    positions: gamePositions_(g.code), schedule: sched, scheduleIsDefault: usingDefault, strike: gameStrike_(g.code),
    defaultSchedule: defaultSchedule_(g.sportCode),
    catalog: catalog_(), cameras: cameras_(), locations: locations_(), people: people, availability: avail,
    copyable: copyable, version: versionOf_(g.code)
  };
}

function apiGameRows_(req) {
  var g = game_(req.game);
  var sched = gameSchedule_(g.code);
  return { game: publicGame_(g), positions: gamePositions_(g.code), schedule: sched.length ? sched : defaultSchedule_(g.sportCode),
    strike: gameStrike_(g.code) };
}

function apiSaveGame_(req, user) {
  var g = game_(req.game);
  var ce = canEdit_(user, g);
  if (!ce.ok) throw err_('LOCKED', ce.why);
  if (str_(req.version) !== versionOf_(g.code))
    throw err_('CONFLICT', 'Someone else saved this crew sheet since you opened it. Reload to see their changes.');

  var cat = catalogMap_(), cams = cameraMap_();
  var active = {}; roster_().list.forEach(function (p) { if (p.status === 'Active') active[p.email] = p; });
  var locs = {}; locations_().forEach(function (l) { locs[l.name] = true; });

  // ---- crews / rooms on the Master Schedule
  var c = req.crews || {};
  var master = {
    bc: c.Broadcast ? 'Y' : 'N', os: c['On-Site'] ? 'Y' : 'N', vb: c.Videoboard ? 'Y' : 'N',
    bcr: str_(c.bcr), vcr: str_(c.vcr)
  };
  if (master.bcr && !locs[master.bcr]) throw err_('BAD', 'Unknown control room "' + master.bcr + '".');
  if (master.vcr && !locs[master.vcr]) throw err_('BAD', 'Unknown control room "' + master.vcr + '".');
  if (req.copiedFrom) master.copiedFrom = str_(req.copiedFrom).slice(0, 60);

  // ---- positions
  var orderBy = {};
  var positions = (req.positions || []).map(function (p, i) {
    var crew = str_(p.crew), pos = str_(p.position), email = str_(p.email).toLowerCase();
    if (CREWS.indexOf(crew) < 0) throw err_('BAD', 'Row ' + (i + 1) + ': unknown crew "' + crew + '".');
    if (!cat[pos]) throw err_('BAD', 'Row ' + (i + 1) + ': unknown position "' + pos + '".');
    if (email && !active[email]) throw err_('BAD', 'Row ' + (i + 1) + ': ' + email + ' is not an active roster member.');
    var camId = str_(p.camId);
    if (camId && !cams[camId]) throw err_('BAD', 'Row ' + (i + 1) + ': unknown camera position "' + camId + '".');
    var camNum = str_(p.camNum);
    if (camNum && !/^[A-Za-z0-9 -]{1,8}$/.test(camNum)) throw err_('BAD', 'Row ' + (i + 1) + ': camera number looks wrong.');
    orderBy[crew] = (orderBy[crew] || 0) + 1;
    return { game: g.code, crew: crew, order: orderBy[crew], slot: str_(p.slot).slice(0, 40) || pos, position: pos,
      camNum: camNum ? (isNaN(Number(camNum)) ? camNum : Number(camNum)) : '', camId: camId, email: email,
      source: ['Added', 'Copied', 'Imported'].indexOf(str_(p.source)) >= 0 ? str_(p.source) : 'Added',
      copiedFrom: str_(p.copiedFrom).slice(0, 60), notes: str_(p.notes).slice(0, 120) };
  });
  if (positions.length > 200) throw err_('BAD', 'Too many slots (max 200).');

  // ---- schedule
  var schedule = (req.schedule || []).map(function (r, i) {
    var anchor = r.anchor === 'On-Air' ? 'On-Air' : 'Tip/Game Time';
    var off = str_(r.offset);
    if (off && parseOffset_(off) === null) throw err_('BAD', 'Schedule row ' + (i + 1) + ': offset must look like -4:45 or +0:15.');
    var ov = str_(r.override);
    if (ov && parseTime_(ov) === null) throw err_('BAD', 'Schedule row ' + (i + 1) + ': fixed time must look like 6:00 AM.');
    var forList = String(r.crewCallFor || '').split(',').map(str_).filter(function (x) { return CREWS.indexOf(x) >= 0; });
    return { game: g.code, order: i + 1, label: str_(r.label).slice(0, 120) || '(untitled)', anchor: anchor,
      offset: off && off.charAt(0) !== '-' && off.charAt(0) !== '+' && off !== '0:00' ? '+' + off : off,
      override: ov ? fmtTime_(parseTime_(ov)) : '', crewCall: r.crewCall ? 'Y' : 'N', crewCallFor: forList.join(', '),
      source: ['Default', 'Added', 'Copied'].indexOf(str_(r.source)) >= 0 ? str_(r.source) : 'Added',
      notes: str_(r.notes).slice(0, 120) };
  });

  // ---- strike
  var strike = (req.strike || []).filter(function (s) { return str_(s.dept) || str_(s.instr); }).map(function (s, i) {
    return { game: g.code, order: i + 1, dept: str_(s.dept).slice(0, 40), instr: str_(s.instr).slice(0, 200) };
  });

  // ---- change log: who moved where
  var before = {}; gamePositions_(g.code).forEach(function (p) { before[p.crew + '|' + p.slot] = p.email; });
  var after = {}; positions.forEach(function (p) { after[p.crew + '|' + p.slot] = p.email; });
  var changes = [];
  Object.keys(after).forEach(function (k) { if ((before[k] || '') !== after[k]) changes.push([k.split('|')[1], before[k] || '', after[k] || '(open)']); });
  Object.keys(before).forEach(function (k) { if (!(k in after) && before[k]) changes.push([k.split('|')[1], before[k], '(slot removed)']); });

  rewriteBlock_(TABS.GPOS, H.GPOS, function (r) { return r.game !== g.code; }, positions);
  rewriteBlock_(TABS.GSCHED, H.GSCHED, function (r) { return r.game !== g.code; }, schedule);
  rewriteBlock_(TABS.GSTRIKE, H.GSTRIKE, function (r) { return r.game !== g.code; }, strike);
  setCells_(TABS.MASTER, H.MASTER, g._row, master);

  log_(user, 'Save crew sheet', g.code, TABS.GPOS, positions.length + ' slots, ' + schedule.length + ' schedule items', '', '');
  changes.slice(0, 60).forEach(function (ch) { log_(user, 'Assign', g.code, TABS.GPOS, ch[0], ch[1], ch[2]); });

  MEMO = {};
  return { version: versionOf_(g.code), saved: positions.length };
}

function apiPeople_(req, user) {
  var runs = runCounts_();
  return {
    user: userOut_(user), trainKeys: roster_().trainKeys,
    people: roster_().list.map(function (p) {
      var r = runs[p.email] || {}, done = 0, sched = 0;
      Object.keys(r).forEach(function (k) { if (k.indexOf('Camera – ') === 0) return; done += r[k].done; sched += r[k].sched; });
      return { email: p.email, name: p.name, title: p.title, status: p.status, editor: p.editor, admin: p.admin,
        phone: p.phone, joined: p.joined, training: p.training, runs: r, done: done, sched: sched };
    }).sort(function (a, b) { return a.name.localeCompare(b.name); })
  };
}

/* ============================== ADMIN APIs ============================== */

function apiSetLock_(req, user) {
  var g = game_(req.game);
  var on = !!req.locked;
  setCells_(TABS.MASTER, H.MASTER, g._row, on
    ? { locked: 'Y', lockedBy: user.email, lockedAt: new Date() }
    : { locked: 'N', lockedBy: '', lockedAt: '' });
  log_(user, on ? 'Lock' : 'Unlock', g.code, TABS.MASTER, 'Locked', on ? 'N' : 'Y', on ? 'Y' : 'N');
  MEMO = {};
  return { locked: on, version: versionOf_(g.code) };
}

function apiApprove_(req, user) {
  var p = person_(req.email);
  if (!p) throw err_('NOTFOUND', 'Not on the roster.');
  var approve = req.decision === 'approve';
  var status = approve ? 'Active' : 'Inactive';
  setCells_(TABS.ROSTER, H.ROSTER, p._row, { status: status });
  log_(user, approve ? 'Approve member' : 'Deny member', '', TABS.ROSTER, p.email, p.status, status);
  if (approve && MailApp.getRemainingDailyQuota() > 0) {
    var site = PropertiesService.getScriptProperties().getProperty('SITE_URL') || '';
    MailApp.sendEmail(p.email, appName_() + ': you are approved',
      'You have been approved on ' + appName_() + '. Sign in with this email' + (site ? ' at ' + site : '') + '.');
  }
  return { email: p.email, status: status };
}
