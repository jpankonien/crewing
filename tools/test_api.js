// End-to-end API tests: runs backend/Code.gs unchanged against the demo seed using the mock services.
const fs = require('fs'), vm = require('vm'), crypto = require('crypto'), path = require('path');
const root = path.join(__dirname, '..');
const win = {}; vm.runInNewContext(fs.readFileSync(root + '/demo/seed.js', 'utf8'), { window: win });
const Mock = require(root + '/demo/mock-gas.js');

// sanity: our SHA-256 matches Node's
for (const s of ['', 'abc', 'x'.repeat(200), 'héllo – ✓']) {
  if (Mock.sha256Hex(s) !== crypto.createHash('sha256').update(s).digest('hex')) throw new Error('sha256 mismatch for ' + s);
}

const ctx = vm.createContext({ console, Date, JSON, Math, Number, String, Object, Array, Error, parseInt, isNaN,
  TextEncoder, Buffer, Intl, crypto: globalThis.crypto });
const mails = [];
Mock.install(ctx, win.CREW_DEMO_SEED, { onMail: m => mails.push(m) });
vm.runInContext(fs.readFileSync(root + '/backend/Code.gs', 'utf8'), ctx);
const call = (action, p = {}) => ctx.handle_(Object.assign({ action }, p));
let pass = 0, fail = 0;
function ok(cond, msg, extra) { if (cond) pass++; else { fail++; console.log('FAIL:', msg, extra !== undefined ? JSON.stringify(extra).slice(0, 400) : ''); } }
function lastCode() { const m = mails[mails.length - 1]; return m && (m.subject.match(/(\d{6})/) || [])[1]; }

// setup check
ok(ctx.checkSetup().length === 0, 'checkSetup clean', ctx.checkSetup());

// public
let r = call('publicSchedule');
ok(r.ok && r.data.games.length > 10, 'publicSchedule', r);
ok(!JSON.stringify(r).includes('@'), 'public schedule leaks no emails');

// sign-in: unknown email -> generic, no mail
let before = mails.length;
r = call('requestCode', { email: 'nobody@example.com' });
ok(r.ok && mails.length === before, 'unknown email gets generic response, no mail', r);
r = call('requestCode', { email: 'taylor.new@example.com' });   // pending
ok(r.ok && mails.length === before, 'pending member gets no code');

// admin sign in
r = call('requestCode', { email: 'Morgan.Staffer@example.edu' });
ok(r.ok && mails.length === before + 1, 'admin requests code', r);
r = call('verifyCode', { email: 'morgan.staffer@example.edu', code: '000000' === lastCode() ? '111111' : '000000' });
ok(!r.ok && r.code === 'CODE', 'wrong code rejected', r);
r = call('verifyCode', { email: 'morgan.staffer@example.edu', code: lastCode() });
ok(r.ok && r.data.token && r.data.user.admin, 'admin verified', r);
const admin = r.data.token;
r = call('verifyCode', { email: 'morgan.staffer@example.edu', code: lastCode() });
ok(!r.ok, 'code is single-use');

// student sign in
call('requestCode', { email: 'jordan.example@example.edu' });
r = call('verifyCode', { email: 'jordan.example@example.edu', code: lastCode() });
const student = r.data.token;
ok(r.ok && !r.data.user.editor, 'student verified');

// tampered token
r = call('me', { token: student.replace(/\|[^|]+$/, '|abc') });
ok(!r.ok && r.code === 'AUTH', 'tampered token rejected');
r = call('me', { token: student.replace('jordan.example', 'morgan.staffer') });
ok(!r.ok && r.code === 'AUTH', 'forged email in token rejected');

// student games + availability
r = call('games', { token: student });
ok(r.ok && r.data.games.length === 47, 'games list', r.data && r.data.games.length);
const upcoming = r.data.games.find(g => g.code === 'MBB_vs_COO');
ok(upcoming && upcoming.mine.includes('Camera 6'), 'my assignment shows on COO', upcoming);
r = call('setAvailability', { token: student, game: 'MBB_vs_COO', status: 'Maybe', note: 'Need to leave by 5' });
ok(r.ok, 'set availability', r);
r = call('games', { token: student });
let g = r.data.games.find(x => x.code === 'MBB_vs_COO');
ok(g.availability && g.availability.status === 'Maybe' && g.availability.note === 'Need to leave by 5', 'availability stored', g.availability);
r = call('setAvailability', { token: student, game: 'MBB_vs_MEM', status: 'Available' });
ok(!r.ok && r.code === 'PAST', 'cannot set availability on past game', r);
r = call('setAvailability', { token: student, game: 'MBB_vs_COO', status: 'Definitely' });
ok(!r.ok, 'bad status rejected');

// crew sheet as student
r = call('crewSheet', { token: student, game: 'MBB_vs_COO' });
ok(r.ok && r.data.positions.length === 42, 'crew sheet positions', r.data && r.data.positions.length);
const sch = r.data.schedule.map(s => s.timeText);
ok(sch[0] === '9:00 AM' && sch[sch.length - 1] === '2:00 PM', 'schedule times from 2:00 PM game', sch);
const riley = r.data.positions.find(p => p.email === 'riley.demo@example.edu');
ok(!riley, 'riley not on COO');
const cam6 = r.data.positions.find(p => p.slot === 'Camera 6');
ok(cam6.cam && cam6.cam.type === 'Hard' && cam6.me, 'camera info + me flag', cam6);
ok(!r.data.canEdit, 'student cannot edit');

// hidden phone: riley hides phone; put riley on MEM sheet (BV Cam 3) -> student shouldn't see phone, admin should
r = call('crewSheet', { token: student, game: 'MBB_vs_MEM' });
let bv3 = r.data.positions.find(p => p.slot === 'BV Cam 3');
ok(bv3.name === 'Riley Demo' && bv3.phone === '', 'hidden phone not shown to student', bv3);
r = call('crewSheet', { token: admin, game: 'MBB_vs_MEM' });
bv3 = r.data.positions.find(p => p.slot === 'BV Cam 3');
ok(bv3.phone === '555-0103', 'admin sees hidden phone', bv3);

// editor endpoints blocked for student
r = call('editorData', { token: student, game: 'MBB_vs_COO' });
ok(!r.ok && r.code === 'FORBIDDEN', 'student blocked from editor');

// editor data
r = call('editorData', { token: admin, game: 'MBB_vs_COO' });
ok(r.ok && r.data.canEdit && r.data.positions.length === 42 && r.data.version, 'editorData', r.error);
let ed = r.data;
const jordan = ed.people.find(p => p.email === 'jordan.example@example.edu');
ok(jordan.runs['Camera Operator'].done === 1 && jordan.runs['Camera – Hard'].done === 1 && jordan.runs['Camera Operator'].sched === 1, 'run counts', jordan.runs);
ok(ed.availability['riley.demo@example.edu'].status === 'Available', 'availability in editor');

// save: assign riley to Camera 3, add a Reporter, drop strike line, change schedule offset
const positions = ed.positions.map(p => Object.assign({}, p));
positions.find(p => p.slot === 'Camera 3').email = 'riley.demo@example.edu';
positions.push({ crew: 'On-Site', slot: 'Reporter', position: 'Reporter', email: '', source: 'Added' });
const schedule = ed.schedule.map(s => Object.assign({}, s));
schedule[2].offset = '-3:30';
schedule.push({ label: 'Postgame presser', anchor: 'Tip/Game Time', offset: '+2:30', source: 'Added' });
const crews = { Broadcast: true, 'On-Site': true, Videoboard: true, bcr: 'PCR B', vcr: 'PCR D' };
r = call('saveGame', { token: admin, game: 'MBB_vs_COO', version: ed.version, positions, schedule, strike: ed.strike.slice(0, 2), crews });
ok(r.ok && r.data.saved === 43, 'save game', r);
const v2 = r.data.version;
r = call('saveGame', { token: admin, game: 'MBB_vs_COO', version: ed.version, positions, schedule, strike: [], crews });
ok(!r.ok && r.code === 'CONFLICT', 'stale version conflict', r);

r = call('crewSheet', { token: student, game: 'MBB_vs_COO' });
ok(r.data.positions.length === 43 && r.data.positions.find(p => p.slot === 'Camera 3').name === 'Riley Demo', 'saved positions visible', r.data.positions.length);
ok(r.data.schedule.length === 10 && r.data.schedule[9].timeText === '4:30 PM' && r.data.schedule[2].timeText === '10:30 AM', 'saved schedule times', r.data.schedule.map(s => s.label + ' ' + s.timeText));
ok(r.data.strike.length === 2, 'saved strike');
// other games untouched
r = call('crewSheet', { token: student, game: 'MBB_vs_MEM' });
ok(r.data.positions.length === 42 && r.data.schedule.length === 9 && r.data.strike.length === 3, 'MEM untouched');

// validation
r = call('saveGame', { token: admin, game: 'MBB_vs_COO', version: v2, positions: [{ crew: 'On-Site', position: 'Juggler' }], schedule: [], strike: [], crews });
ok(!r.ok && r.code === 'BAD', 'unknown position rejected', r);
r = call('saveGame', { token: admin, game: 'MBB_vs_COO', version: v2, positions: [{ crew: 'On-Site', position: 'TOC', email: 'taylor.new@example.com' }], schedule: [], strike: [], crews });
ok(!r.ok && r.code === 'BAD', 'pending person cannot be assigned', r);
r = call('saveGame', { token: admin, game: 'MBB_vs_COO', version: v2, positions: [], schedule: [{ label: 'x', offset: 'soon' }], strike: [], crews });
ok(!r.ok && r.code === 'BAD', 'bad offset rejected', r);
r = call('saveGame', { token: admin, game: 'MBB_vs_COO', version: v2, positions: [{ crew: 'On-Site', position: 'TOC', slot: '=HYPERLINK("x")' }], schedule: [], strike: [], crews });
ok(r.ok, 'formula-looking text saved', r);
const gpRows = win.CREW_DEMO_SEED && ctx.SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Game Positions');
const stored = gpRows.rows.find(x => x[0] === 'MBB_vs_COO');
ok(stored && stored[3] === '=HYPERLINK("x")', 'formula text stored as text (apostrophe stripped by Sheets)', stored);
r = call('editorData', { token: admin, game: 'MBB_vs_COO' });
ed = r.data;
ok(ed.positions.length === 1, 'replaced with 1 slot');

// copy from game rows
r = call('gameRows', { token: admin, game: 'MBB_vs_MEM' });
ok(r.ok && r.data.positions.length === 42, 'gameRows');
r = call('saveGame', { token: admin, game: 'MBB_vs_COO', version: ed.version, positions: r.data.positions.map(p => Object.assign(p, { source: 'Copied', copiedFrom: 'MBB_vs_MEM', email: '' })),
  schedule: r.data.schedule, strike: r.data.strike, crews, copiedFrom: 'MBB_vs_MEM' });
ok(r.ok && r.data.saved === 42, 'copy from MEM saved', r);

// lock / unlock
r = call('setLock', { token: student, game: 'MBB_vs_COO', locked: true });
ok(!r.ok && r.code === 'FORBIDDEN', 'student cannot lock');
r = call('setLock', { token: admin, game: 'MBB_vs_COO', locked: true });
ok(r.ok, 'admin locks');
r = call('setAvailability', { token: student, game: 'MBB_vs_COO', status: 'Available' });
ok(!r.ok && r.code === 'LOCKED', 'locked blocks availability');
r = call('editorData', { token: admin, game: 'MBB_vs_COO' });
ok(r.ok && !r.data.canEdit && /Locked/.test(r.data.whyNot), 'locked blocks editing', r.data.whyNot);
r = call('saveGame', { token: admin, game: 'MBB_vs_COO', version: r.data.version, positions: [], schedule: [], strike: [], crews });
ok(!r.ok && r.code === 'LOCKED', 'save refused when locked');
r = call('setLock', { token: admin, game: 'MBB_vs_COO', locked: false });
ok(r.ok, 'unlock');

// past game: admin can edit, plain editor can't -> make jules an editor
const ros = ctx.SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Roster');
const jr = ros.rows.findIndex(x => x[1] === 'jules.producer@example.edu'); ros.rows[jr][5] = 'Y';
call('requestCode', { email: 'jules.producer@example.edu' });
const editor = call('verifyCode', { email: 'jules.producer@example.edu', code: lastCode() }).data.token;
r = call('editorData', { token: editor, game: 'MBB_vs_MEM' });
ok(r.ok && !r.data.canEdit, 'editor cannot edit past game');
r = call('editorData', { token: editor, game: 'MBB_vs_COO' });
ok(r.ok && r.data.canEdit, 'editor can edit future game');
r = call('setLock', { token: editor, game: 'MBB_vs_COO', locked: true });
ok(!r.ok && r.code === 'FORBIDDEN', 'editor cannot lock (admin only)');

// join flow
r = call('requestJoin', { name: 'New Person', email: 'new.person@example.com', phone: '555-9999', title: 'Student' });
ok(r.ok, 'join request', r);
r = call('verifyJoin', { email: 'new.person@example.com', code: lastCode() });
ok(r.ok, 'join verified', r);
r = call('people', { token: admin });
const np = r.data.people.find(p => p.email === 'new.person@example.com');
ok(np && np.status === 'Pending', 'new person pending', np);
r = call('requestCode', { email: 'new.person@example.com' });
before = mails.length;
ok(r.ok && mails.length === before, 'pending cannot get code');
r = call('approve', { token: admin, email: 'new.person@example.com', decision: 'approve' });
ok(r.ok && r.data.status === 'Active', 'approve', r);
before = mails.length;
call('requestCode', { email: 'new.person@example.com' });
ok(mails.length === before + 1, 'approved person gets code');
r = call('requestJoin', { name: 'Dup', email: 'jordan.example@example.edu', title: 'Student' });
ok(r.ok && /already on the roster/.test(mails[mails.length - 1].subject), 'join with existing email just emails them');

// profile + people
r = call('myProfile', { token: student });
ok(r.ok && r.data.assignments.length >= 1 && r.data.training['Camera – Hard'], 'my profile', r.data);

// change log written
const log = ctx.SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Change Log').rows;
ok(log.length > 10 && log.some(x => x[2] === 'Assign') && log.some(x => x[2] === 'Lock'), 'change log', log.length);
// availability row types preserved after rewrite
const avs = ctx.SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Availability').rows;
ok(avs[1][4] === '11/20/26 2:05 PM', 'kept availability timestamps intact', avs[1]);

// rate limit
let limited = false;
for (let i = 0; i < 7; i++) { const x = call('requestCode', { email: 'avery.lens@example.edu' }); if (!x.ok && x.code === 'RATE') limited = true; }
ok(limited, 'rate limit kicks in');
// brute force: 5 wrong tries burns the code
call('requestCode', { email: 'blake.fader@example.edu' });
for (let i = 0; i < 5; i++) call('verifyCode', { email: 'blake.fader@example.edu', code: '999999' });
r = call('verifyCode', { email: 'blake.fader@example.edu', code: lastCode() });
ok(!r.ok, 'code burned after too many tries');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
