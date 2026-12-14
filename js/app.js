/* Crew Site – single-page app (no build step). All user data is inserted with textContent, never innerHTML. */
(function () {
  'use strict';

  var CONF = window.CREW_CONFIG || {};
  var BRAND = window.CREW_BRAND || {};
  var SITE_NAME = BRAND.siteName || CONF.SITE_NAME || 'Crew Site';
  var DEMO = !CONF.API_URL || /[?&]demo\b/.test(location.search);
  var CREWS = ['Broadcast', 'On-Site', 'Videoboard'];
  var CAMERA_OP = 'Camera Operator';
  var $app = document.getElementById('app');
  var leaveGuard = null;   // function returning true if it's OK to leave the current view

  /* ============================== helpers ============================== */

  function el(tag, props) {
    var n = document.createElement(tag), value;
    if (props) Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'value') value = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden') n[k] = !!v;
      else if (k === 'style') n.style.cssText = v;
      else n.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) add(n, arguments[i]);
    if (value !== undefined) n.value = value;
    return n;
  }
  function add(n, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(n, x); }); return; }
    n.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
  var viewHash = null;   // the route a view belongs to; late async results for an old route are dropped
  function mount(node) { if (viewHash !== null && location.hash !== viewHash) return; clear($app); add($app, node); }
  function chip(text, cls) { return el('span', { class: 'chip ' + (cls || ''), text: text }); }

  function toast(msg, bad) {
    var t = el('div', { class: 'toast' + (bad ? ' bad' : ''), text: msg });
    document.getElementById('toasts').appendChild(t);
    setTimeout(function () { t.remove(); }, bad ? 6000 : 3000);
  }
  function modal(title, body, buttons) {
    return new Promise(function (resolve) {
      var back = el('div', { class: 'modal-back' });
      function close(v) { back.remove(); resolve(v); }
      var box = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' }, el('h2', { text: title }), body,
        el('div', { class: 'row', style: 'justify-content:flex-end;margin-top:1rem' },
          (buttons || [{ label: 'OK', value: true, primary: true }]).map(function (b) {
            return el('button', { class: b.primary ? 'primary' : (b.danger ? 'danger' : ''), text: b.label, onclick: function () { close(b.value); } });
          })));
      back.addEventListener('click', function (e) { if (e.target === back) close(null); });
      back.appendChild(box); document.body.appendChild(back);
      var f = box.querySelector('select, input, button.primary'); if (f) f.focus();
    });
  }
  function confirmBox(title, text, okLabel) {
    return modal(title, el('p', { text: text }), [{ label: 'Cancel', value: false }, { label: okLabel || 'OK', value: true, primary: true }]);
  }

  /* ---------- dates & times ---------- */
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  function dparts(iso) { var p = String(iso || '').split('-').map(Number); return p.length === 3 && p[0] ? new Date(p[0], p[1] - 1, p[2]) : null; }
  function fmtDate(iso, long) {
    var d = dparts(iso); if (!d) return iso || '';
    return long ? DAYS[d.getDay()] + ', ' + MONTHS_LONG[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear()
      : DAYS[d.getDay()].slice(0, 3) + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate();
  }
  function parseTime(s) {
    var m = String(s || '').trim().toUpperCase().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/);
    if (!m) return null;
    var h = +m[1], mi = +m[2];
    if (m[3] === 'PM' && h < 12) h += 12; if (m[3] === 'AM' && h === 12) h = 0;
    return h > 23 || mi > 59 ? null : h * 60 + mi;
  }
  function fmtTime(min) {
    if (min === null || min === undefined) return '';
    min = ((min % 1440) + 1440) % 1440;
    var h = Math.floor(min / 60), m = min % 60;
    return (h % 12 === 0 ? 12 : h % 12) + ':' + ('0' + m).slice(-2) + ' ' + (h >= 12 ? 'PM' : 'AM');
  }
  function parseOffset(s) {
    var m = String(s || '').trim().match(/^([+-])?(\d{1,2}):(\d{2})$/);
    if (!m || +m[3] > 59) return null;
    var v = +m[2] * 60 + +m[3]; return m[1] === '-' ? -v : v;
  }
  function rowTime(game, r) {
    var ov = parseTime(r.override); if (ov !== null) return fmtTime(ov);
    var gt = parseTime(game.time), oa = parseTime(game.onAir); if (oa === null) oa = gt;
    var base = r.anchor === 'On-Air' ? oa : gt;
    if (base === null) return 'TBD';
    var off = parseOffset(r.offset);
    return off === null ? '' : fmtTime(base + off);
  }

  /* ============================== session & API ============================== */

  var MEM = { s: null };
  var Store = {
    get: function () { try { return JSON.parse(localStorage.getItem('crew.session') || 'null') || MEM.s; } catch (e) { return MEM.s; } },
    set: function (s) { try { localStorage.setItem('crew.session', JSON.stringify(s)); } catch (e) { MEM.s = s; } renderNav(); },
    clear: function () { try { localStorage.removeItem('crew.session'); } catch (e) {} MEM.s = null; renderNav(); },
    token: function () { var s = Store.get(); return s && s.token; },
    user: function () { var s = Store.get(); return s && s.user; }
  };

  var demoReady = null;
  function loadScript(src) {
    return new Promise(function (res, rej) { var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = function () { rej(new Error('Could not load ' + src)); }; document.head.appendChild(s); });
  }
  function startDemo() {
    if (demoReady) return demoReady;
    demoReady = loadScript('demo/mock-gas.js').then(function () { return loadScript('demo/seed.js'); })
      .then(function () {
        return fetch('backend/Code.gs', { cache: 'no-store' }).then(function (r) { return r.ok ? r : fetch('backend/Code.gs.txt', { cache: 'no-store' }); });
      })
      .then(function (r) { if (!r.ok) throw new Error('Could not load backend/Code.gs'); return r.text(); })
      .then(function (code) {
        window.MockGAS.install(window, window.CREW_DEMO_SEED, {
          load: function () { try { return JSON.parse(localStorage.getItem('crew.demo.db') || 'null'); } catch (e) { return null; } },
          save: function (db) { try { localStorage.setItem('crew.demo.db', JSON.stringify(db)); } catch (e) {} }
        });
        var s = document.createElement('script'); s.text = code; document.head.appendChild(s);
        if (typeof window.handle_ !== 'function') throw new Error('Demo backend failed to start');
      })
      .catch(function () {
        throw new Error(CONF.API_URL
          ? 'Demo mode was requested (?demo in the address) but the demo files are not on this site. Remove ?demo from the address.'
          : 'This site is not connected yet: open js/config.js and paste your Apps Script web app URL (ending in /exec) into API_URL, then commit and hard-refresh.');
      });
    return demoReady;
  }

  var routeSeq = 0;
  var VIEW_LOADS = { publicSchedule: 1, games: 1, crewSheet: 1, editorData: 1, myProfile: 1, people: 1 };
  function api(action, params) {
    var seq = routeSeq;
    var body = Object.assign({ action: action, token: Store.token() }, params || {});
    var p = DEMO
      ? startDemo().then(function () { return new Promise(function (res) { setTimeout(function () { res(JSON.parse(JSON.stringify(window.handle_(body)))); }, 120); }); })
      : fetch(CONF.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow' })
          .then(function (r) { if (!r.ok) throw new Error('Server returned ' + r.status); return r.json(); });
    return p.then(function (res) {
      // A page load that finishes after the user has moved on is dropped, so it can't draw over the new page.
      if (VIEW_LOADS[action] && seq !== routeSeq) return new Promise(function () {});
      if (res && res.ok) return res.data;
      var e = new Error((res && res.error) || 'Something went wrong.'); e.code = res && res.code;
      if (e.code === 'AUTH' && action !== 'verifyCode') { Store.clear(); go('#/signin?next=' + encodeURIComponent(location.hash)); }
      throw e;
    }, function (err) {
      var e = new Error(err.message === 'Failed to fetch' ? 'Could not reach the server. Check your connection.' : err.message);
      e.code = 'NETWORK'; throw e;
    });
  }

  /* ============================== router ============================== */

  function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
  function parseHash() {
    var h = location.hash.replace(/^#/, '') || '/';
    var qi = h.indexOf('?'), path = qi >= 0 ? h.slice(0, qi) : h, q = {};
    if (qi >= 0) h.slice(qi + 1).split('&').forEach(function (kv) { var p = kv.split('='); if (p[0]) q[decodeURIComponent(p[0])] = decodeURIComponent(p[1] || ''); });
    return { path: path, q: q };
  }
  var ROUTES = [
    [/^\/$/, viewHome, false], [/^\/signin$/, viewSignin, false], [/^\/join$/, viewJoin, false],
    [/^\/games$/, viewGames, true], [/^\/game\/(.+)$/, viewSheet, true], [/^\/edit\/(.+)$/, viewEditor, true],
    [/^\/me$/, viewMe, true], [/^\/people$/, viewPeople, true]
  ];
  var lastHash = location.hash;
  function askLeave(then) {
    confirmBox('Leave without saving?', 'You have unsaved changes on this crew sheet. They will be lost.', 'Leave').then(function (ok) {
      if (ok) { leaveGuard = null; window.onbeforeunload = null; then(); }
    });
  }
  function route() {
    if (leaveGuard && !leaveGuard()) {
      var target = location.hash;
      history.replaceState(null, '', lastHash || '#/');
      askLeave(function () { location.hash = target; });
      return;
    }
    leaveGuard = null; window.onbeforeunload = null;
    lastHash = location.hash; viewHash = location.hash; routeSeq++;
    var h = parseHash();
    for (var i = 0; i < ROUTES.length; i++) {
      var m = h.path.match(ROUTES[i][0]);
      if (!m) continue;
      if (ROUTES[i][2] && !Store.token()) { go('#/signin?next=' + encodeURIComponent(location.hash)); return; }
      renderNav();
      window.scrollTo(0, 0);
      mount(el('div', { class: 'loading', text: 'Loading…' }));
      var arg = m[1] ? decodeURIComponent(m[1]) : null;
      Promise.resolve(ROUTES[i][1](arg, h.q)).catch(showError);
      return;
    }
    go('#/');
  }
  function showError(e) {
    if (e && e.code === 'AUTH') return;
    mount(el('div', { class: 'card' }, el('h2', { text: 'Something went wrong' }), el('p', { text: e && e.message ? e.message : String(e) }),
      el('button', { text: 'Try again', onclick: route })));
  }

  function renderNav() {
    var nav = clear(document.getElementById('nav'));
    var u = Store.user(), path = parseHash().path;
    function link(href, text) { return el('a', { href: href, text: text, class: path === href.slice(1) ? 'active' : '' }); }
    if (!u) { add(nav, [link('#/', 'Schedule'), link('#/signin', 'Sign in'), link('#/join', 'Join')]); return; }
    add(nav, [link('#/games', 'Games'), link('#/me', 'My crew'), u.editor ? link('#/people', 'People') : null,
      el('span', { class: 'who', text: u.name + (u.admin ? ' · admin' : u.editor ? ' · editor' : '') }),
      el('button', { text: 'Sign out', onclick: function () {
        function out() { leaveGuard = null; Store.clear(); go('#/'); }
        if (leaveGuard && !leaveGuard()) askLeave(out); else out();
      } })]);
  }

  /* ============================== views: public ============================== */

  function viewHome() {
    if (Store.token()) { go('#/games'); return; }
    return api('publicSchedule').then(function (d) {
      mount([
        el('div', { class: 'hero' },
          el('div', null,
            el('h1', { text: 'Upcoming games' }),
            el('p', { class: 'muted', text: 'Crew members sign in to mark availability and see crew sheets.' }),
            el('div', { class: 'card table-wrap', style: 'margin-top:.8rem' }, gamesTable(d.games.slice(0, 25)))),
          el('div', { class: 'card' },
            el('h2', { style: 'margin-top:0', text: 'Crew members' }),
            el('p', { text: 'Sign in with the email on the crew roster. We’ll email you a 6-digit code — no password needed.' }),
            el('a', { class: 'btn primary', href: '#/signin', text: 'Sign in' }),
            el('h2', { text: 'New here?' }),
            el('p', { text: 'Request to join the roster. Staff approve new members before they can sign in.' }),
            el('a', { class: 'btn', href: '#/join', text: 'Request to join' })))
      ]);
    });
  }
  function gamesTable(games) {
    if (!games.length) return el('p', { class: 'muted', text: 'No upcoming games on the schedule.' });
    return el('table', { class: 'list' },
      el('thead', null, el('tr', null, ['Date', 'Time', 'Sport', 'Opponent', 'Network'].map(function (h) { return el('th', { text: h }); }))),
      el('tbody', null, games.map(function (g) {
        return el('tr', null, el('td', { text: fmtDate(g.date) }), el('td', { text: g.time }), el('td', { text: g.sport }),
          el('td', { text: g.opp }), el('td', { text: g.network || '' }));
      })));
  }

  function demoCodeHint(email) {
    if (!DEMO) return null;
    var mails = (window.__demoMail || []).filter(function (m) { return String(m.to).toLowerCase() === email.toLowerCase(); });
    var m = mails[mails.length - 1];
    var code = m && (m.subject.match(/(\d{6})/) || [])[1];
    return el('div', { class: 'notice warn' }, 'Demo mode – no email is sent. ',
      code ? ['Your code is ', el('b', { text: code }), '.'] : 'No code was issued (that email isn’t an active roster member).');
  }

  function viewSignin(_, q) {
    var next = q.next && q.next.indexOf('#/') === 0 ? q.next : '#/games';
    var emailIn = el('input', { type: 'email', autocomplete: 'email', required: true, placeholder: 'you@example.com' });
    var codeIn = el('input', { class: 'code-input', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', pattern: '\\d{6}', required: true });
    var msg = el('div');
    var step2 = el('form', { hidden: true }, el('p', { text: 'Enter the 6-digit code we emailed you.' }), codeIn,
      el('div', { class: 'row', style: 'margin-top:.8rem' }, el('button', { class: 'primary', type: 'submit', text: 'Sign in' }),
        el('button', { type: 'button', class: 'link', text: 'Use a different email', onclick: function () { step2.hidden = true; step1.hidden = false; clear(msg); } })));
    var step1 = el('form', null, el('label', { class: 'field' }, 'Email', emailIn),
      el('div', { class: 'row', style: 'margin-top:.8rem' }, el('button', { class: 'primary', type: 'submit', text: 'Email me a code' })));
    step1.addEventListener('submit', function (e) {
      e.preventDefault(); var b = step1.querySelector('button'); b.disabled = true;
      api('requestCode', { email: emailIn.value.trim() }).then(function (d) {
        clear(msg); add(msg, [el('div', { class: 'notice ok', text: d.message }), demoCodeHint(emailIn.value.trim())]);
        step1.hidden = true; step2.hidden = false; codeIn.value = ''; codeIn.focus();
      }).catch(function (err) { clear(msg); add(msg, el('div', { class: 'notice bad', text: err.message })); })
        .then(function () { b.disabled = false; });
    });
    step2.addEventListener('submit', function (e) {
      e.preventDefault(); var b = step2.querySelector('button'); b.disabled = true;
      api('verifyCode', { email: emailIn.value.trim(), code: codeIn.value.trim() }).then(function (d) {
        Store.set({ token: d.token, user: d.user }); toast('Welcome, ' + d.user.name); go(next);
      }).catch(function (err) { clear(msg); add(msg, el('div', { class: 'notice bad', text: err.message })); b.disabled = false; });
    });
    var demo = DEMO ? el('div', { class: 'notice demo-accounts' }, el('div', { class: 'small', text: 'Demo accounts (click to fill):' }),
      [['morgan.staffer@example.edu', 'Morgan – admin'], ['jordan.example@example.edu', 'Jordan – student'], ['casey.sample@example.com', 'Casey – freelance']]
        .map(function (a) { return el('button', { type: 'button', text: a[1], onclick: function () { emailIn.value = a[0]; } }); })) : null;
    mount(el('div', { class: 'card auth-card' }, el('h1', { text: 'Sign in' }), step1, step2, msg, demo,
      CONF.SUPPORT_EMAIL ? el('p', { class: 'small muted' }, 'Trouble signing in? ', el('a', { href: 'mailto:' + CONF.SUPPORT_EMAIL, text: CONF.SUPPORT_EMAIL })) : null,
      el('p', { class: 'small muted' }, 'Not on the roster yet? ', el('a', { href: '#/join', text: 'Request to join' }))));
    emailIn.focus();
  }

  function viewJoin() {
    var name = el('input', { required: true, autocomplete: 'name', maxlength: '80' });
    var email = el('input', { type: 'email', required: true, autocomplete: 'email' });
    var phone = el('input', { type: 'tel', autocomplete: 'tel', maxlength: '30' });
    var title = el('select', { required: true }, el('option', { value: '', text: 'Choose…' }), ['Student', 'Freelance', 'Staff'].map(function (t) { return el('option', { value: t, text: t }); }));
    var code = el('input', { class: 'code-input', inputmode: 'numeric', maxlength: '6', required: true });
    var msg = el('div');
    var f1 = el('form', null, el('label', { class: 'field' }, 'Full name', name), el('label', { class: 'field' }, 'Email', email),
      el('label', { class: 'field' }, 'Cell phone', phone), el('label', { class: 'field' }, 'I am', title),
      el('div', { class: 'row', style: 'margin-top:.8rem' }, el('button', { class: 'primary', type: 'submit', text: 'Send me a code' })));
    f1.style.display = 'grid'; f1.style.gap = '.6rem';
    var f2 = el('form', { hidden: true }, el('p', { text: 'Enter the 6-digit code we emailed you to confirm your request.' }), code,
      el('div', { class: 'row', style: 'margin-top:.8rem' }, el('button', { class: 'primary', type: 'submit', text: 'Confirm' })));
    f1.addEventListener('submit', function (e) {
      e.preventDefault(); var b = f1.querySelector('button'); b.disabled = true;
      api('requestJoin', { name: name.value, email: email.value.trim(), phone: phone.value, title: title.value }).then(function (d) {
        clear(msg); add(msg, [el('div', { class: 'notice ok', text: d.message }), demoCodeHint(email.value.trim())]);
        f1.hidden = true; f2.hidden = false; code.focus();
      }).catch(function (err) { clear(msg); add(msg, el('div', { class: 'notice bad', text: err.message })); }).then(function () { b.disabled = false; });
    });
    f2.addEventListener('submit', function (e) {
      e.preventDefault(); var b = f2.querySelector('button'); b.disabled = true;
      api('verifyJoin', { email: email.value.trim(), code: code.value.trim() }).then(function (d) {
        f2.hidden = true; clear(msg); add(msg, [el('div', { class: 'notice ok', text: d.message }), el('a', { href: '#/', text: 'Back to the schedule' })]);
      }).catch(function (err) { clear(msg); add(msg, el('div', { class: 'notice bad', text: err.message })); b.disabled = false; });
    });
    mount(el('div', { class: 'card auth-card' }, el('h1', { text: 'Request to join' }),
      el('p', { class: 'muted', text: 'Your request goes to staff for approval. Your details are only visible to signed-in crew.' }), f1, f2, msg));
    name.focus();
  }

  /* ============================== view: games ============================== */

  var gamesFilter = { when: 'upcoming', sport: '', mine: false };
  function viewGames() {
    return api('games').then(function (d) {
      Store.set({ token: Store.token(), user: d.user });
      var listBox = el('div');
      function seg(opts, cur, set) {
        return el('div', { class: 'seg' }, opts.map(function (o) { return el('button', { class: cur === o[0] ? 'on' : '', text: o[1], onclick: function () { set(o[0]); render(); } }); }));
      }
      var filters = el('div', { class: 'filters' });
      function render() {
        clear(filters);
        add(filters, [seg([['upcoming', 'Upcoming'], ['past', 'Past'], ['all', 'All']], gamesFilter.when, function (v) { gamesFilter.when = v; }),
          el('select', { value: gamesFilter.sport, onchange: function (e) { gamesFilter.sport = e.target.value; render(); } },
            el('option', { value: '', text: 'All sports' }), d.sports.map(function (s) { return el('option', { value: s.name, text: s.name }); })),
          el('label', { class: 'row small' }, el('input', { type: 'checkbox', checked: gamesFilter.mine, onchange: function (e) { gamesFilter.mine = e.target.checked; render(); } }), 'Only games I’m crewing')]);
        var list = d.games.filter(function (g) {
          if (gamesFilter.when === 'upcoming' && g.date < d.today) return false;
          if (gamesFilter.when === 'past' && g.date >= d.today) return false;
          if (gamesFilter.sport && g.sport !== gamesFilter.sport) return false;
          if (gamesFilter.mine && !g.mine.length) return false;
          return true;
        });
        if (gamesFilter.when === 'past') list = list.slice().reverse();
        clear(listBox);
        if (!list.length) { add(listBox, el('p', { class: 'muted', text: 'No games match.' })); return; }
        var month = '';
        list.forEach(function (g) {
          var dd = dparts(g.date), mk = dd ? MONTHS_LONG[dd.getMonth()] + ' ' + dd.getFullYear() : '';
          if (mk !== month) { month = mk; add(listBox, el('div', { class: 'month', text: mk })); }
          add(listBox, gameCard(g, d));
        });
      }
      render();
      mount([el('div', { class: 'row' }, el('h1', { text: 'Games' }), el('span', { class: 'spacer' }),
        el('span', { class: 'muted small', text: 'Mark your availability – staff see it when building crews.' })), filters, listBox]);
    });
  }

  function crewChips(g) {
    return CREWS.filter(function (c) { return g.crews[c]; }).map(function (c) { return chip(c); });
  }

  function gameCard(g, d) {
    var u = d.user, past = g.date < d.today;
    var dd = dparts(g.date);
    var cur = g.availability || { status: '', note: '' };
    var note = el('input', { placeholder: 'Note for staff (optional)', value: cur.note || '', maxlength: '300', disabled: past || g.locked });
    var seg = el('div', { class: 'seg' });
    function save(status) {
      var prev = cur;
      cur = { status: status, note: note.value };
      drawSeg();
      api('setAvailability', { game: g.code, status: status, note: note.value }).then(function () {
        g.availability = status ? cur : null; toast(status ? 'Saved: ' + status : 'Availability cleared');
      }).catch(function (e) { cur = prev; drawSeg(); toast(e.message, true); });
    }
    function drawSeg() {
      clear(seg);
      ['Available', 'Maybe', 'Unavailable'].forEach(function (s) {
        add(seg, el('button', { class: (cur.status === s ? 'on ' : '') + s, text: s, disabled: past || g.locked,
          title: cur.status === s ? 'Click again to clear' : '', onclick: function () { save(cur.status === s ? '' : s); } }));
      });
    }
    drawSeg();
    note.addEventListener('change', function () { if (cur.status) save(cur.status); else toast('Pick Available, Maybe or Unavailable first'); });
    return el('div', { class: 'game' + (past ? ' past' : '') },
      el('div', { class: 'when' }, el('div', { class: 'm', text: dd ? DAYS[dd.getDay()].slice(0, 3) : '' }),
        el('div', { class: 'd', text: dd ? MONTHS[dd.getMonth()] + ' ' + dd.getDate() : g.date }), el('div', { class: 'm', text: g.time })),
      el('div', null,
        el('div', { class: 'title', text: g.sport + ' vs ' + g.opp }),
        el('div', { class: 'meta' }, g.network ? chip(g.network) : null, crewChips(g), g.specials ? chip(g.specials, 'warn') : null,
          g.locked ? chip('Locked', 'lock') : null,
          g.mine.map(function (s) { return chip('You: ' + s, 'me'); }),
          u.editor && g.slots ? chip(g.filled + ' / ' + g.slots + ' filled', g.filled === g.slots ? 'ok' : '') : null),
        el('div', { class: 'meta', style: 'margin-top:.4rem' },
          g.slots ? el('a', { href: '#/game/' + encodeURIComponent(g.code), text: 'Crew sheet' }) : el('span', { class: 'small muted', text: 'No crew sheet yet' }),
          u.editor ? el('a', { href: '#/edit/' + encodeURIComponent(g.code), text: g.slots ? 'Edit crew' : 'Build crew' }) : null)),
      el('div', { class: 'avail' }, seg, note));
  }

  /* ============================== branding ============================== */

  function networkKey(n) { return String(n || '').toUpperCase().replace(/\s+/g, ''); }
  function networkBadge(g) {
    var label = !g.crews.Broadcast && !g.network ? 'Videoboard Only' : (g.network || '');
    if (!label) return null;
    var map = BRAND.networkLogos || {}, src = null;
    Object.keys(map).forEach(function (k) { if (networkKey(k) === networkKey(label)) src = map[k]; });
    var text = el('span', { class: 'net-text', text: label });
    if (!src) return text;
    var img = el('img', { class: 'net-logo', src: src, alt: label, style: 'height:' + (Number(BRAND.networkLogoHeight) || 44) + 'px' });
    img.addEventListener('error', function () { img.replaceWith(text); });
    return img;
  }
  function applyBrand() {
    var c = BRAND.colors || {}, root = document.documentElement.style;
    var vars = { '--navy': c.header, '--navy-2': c.headerHover, '--header-text': c.headerText, '--accent': c.accent,
      '--accent-ink': c.accentText, '--bg': c.background, '--live': c.liveDot, '--sheet-bar': c.sheetBar,
      '--sheet-bar-text': c.sheetBarText, '--sheet-rule': c.sheetRule };
    Object.keys(vars).forEach(function (k) { if (vars[k]) root.setProperty(k, vars[k]); });
    var f = BRAND.font || {};
    if (f.googleFontsUrl && /^https:\/\/fonts\.googleapis\.com\//.test(f.googleFontsUrl)) {
      document.head.appendChild(el('link', { rel: 'stylesheet', href: f.googleFontsUrl }));
    }
    if (f.family) root.setProperty('--font', f.family);
    if (BRAND.logo) {
      var lg = document.getElementById('brand-logo'); lg.src = BRAND.logo; lg.alt = SITE_NAME; lg.hidden = false;
      lg.addEventListener('error', function () { lg.hidden = true; document.querySelector('.brand-mark').hidden = false; });
      document.querySelector('.brand-mark').hidden = true;
    }
    if (BRAND.favicon) { var fi = document.querySelector('link[rel=icon]'); if (fi) fi.href = BRAND.favicon; }
  }

  /* ============================== view: crew sheet ============================== */

  function viewSheet(code) {
    return api('crewSheet', { game: code }).then(function (d) {
      var g = d.game, u = d.user;
      var calls = d.schedule.filter(function (r) { return r.crewCall; });
      var head = el('div', { class: 'sheet-head' },
        el('div', { class: 'logo-l' }, BRAND.logo ? el('img', { class: 'sheet-logo', src: BRAND.logo, alt: SITE_NAME }) : null),
        el('div', null, el('h1', { text: g.sport }), el('div', { class: 'opp', text: 'vs ' + g.opp }),
          el('div', { text: fmtDate(g.date, true) }), g.venue ? el('div', { class: 'muted', text: g.venue }) : null),
        el('dl', null,
          calls.map(function (r) { return [el('dt', { text: r.label.replace(/,.*$/, '') + ':' }), el('dd', { text: r.timeText })]; }),
          g.network ? [el('dt', { text: 'On Air:' }), el('dd', { text: (g.onAir || g.time) + ' · ' + g.network })] : null,
          [el('dt', { text: 'Game:' }), el('dd', { text: g.time })],
          [el('dt', { text: 'Code:' }), el('dd', { text: g.code })]),
        el('div', { class: 'logo-r' }, BRAND.sheetLogoRight ? el('img', { class: 'sheet-logo', src: BRAND.sheetLogoRight, alt: '' }) : null));
      // network logo sits between the title block and the times
      head.insertBefore(el('div', { class: 'net' }, networkBadge(g)), head.children[2]);
      var sections = CREWS.filter(function (c) { return g.crews[c]; }).map(function (c) {
        var rows = d.positions.filter(function (p) { return p.crew === c; });
        if (!rows.length) return null;
        var room = c === 'Broadcast' ? g.bcr : c === 'Videoboard' ? g.vcr : g.venue;
        var title = (c === 'Broadcast' ? 'Broadcast crew' + (g.network ? ' – ' + g.network : '') : c === 'On-Site' ? 'On site crew' : 'Videoboard crew') + (room ? ' (' + room + ')' : '');
        var hasCam = rows.some(function (p) { return p.isCamera; });
        return [el('div', { class: 'bar', text: title }),
          el('table', null, el('thead', null, el('tr', null, ['Position', 'Name', hasCam ? 'Cam / CCU' : null, 'Notes', 'Cell', 'Email'].filter(Boolean).map(function (h) { return el('th', { text: h }); }))),
            el('tbody', null, rows.map(function (p) {
              return el('tr', { class: p.me ? 'me' : '' }, el('td', { class: 'pos', text: p.slot }),
                p.name ? el('td', { text: p.name }) : el('td', { class: 'open', text: 'open' }),
                hasCam ? el('td', { class: 'cam', text: p.isCamera ? ['Cam ' + (p.camNum || '?'), p.ccu ? p.ccu : 'CCU –'].join(' · ') : '' }) : null,
                el('td', { text: p.notes || '' }),
                el('td', null, p.phone ? el('a', { href: 'tel:' + p.phone.replace(/[^\d+]/g, ''), text: p.phone }) : ''),
                el('td', null, p.email ? el('a', { href: 'mailto:' + p.email, text: p.email }) : ''));
            })))];
      });
      var cams = d.positions.filter(function (p) { return p.isCamera && p.cam; }).sort(function (a, b) { return (parseFloat(a.camNum) || 999) - (parseFloat(b.camNum) || 999); });
      var schedTable = d.schedule.length ? [el('div', { class: 'bar', text: 'Game day schedule' }),
        el('table', null, el('tbody', null, d.schedule.map(function (r) { return el('tr', null, el('td', { class: 'time', text: r.timeText }), el('td', { text: r.label.replace(/\{NETWORK\}/g, g.network || 'air') })); })))] : null;
      var camTable = cams.length ? [el('div', { class: 'bar', text: 'Camera assignments' }),
        el('table', null, el('thead', null, el('tr', null, ['Camera', 'Location', 'Type', 'Model', 'Lens', 'CCU', 'Pathway to PCR', 'Operator'].map(function (h) { return el('th', { text: h }); }))),
          el('tbody', null, cams.map(function (p) {
            return el('tr', { class: p.me ? 'me' : '' }, el('td', { class: 'pos', text: 'Camera ' + (p.camNum || '?') }), el('td', { text: p.cam.desc }),
              el('td', { text: p.cam.type }), el('td', { text: p.model || '' }), el('td', { text: p.lens || '' }), el('td', { class: 'pos', text: p.ccu || '' }), el('td', { class: 'path', text: p.cam.path }),
              el('td', { text: p.name || 'open' }));
          })))] : null;
      var povs = (d.pov || []).slice().sort(function (a, b) { return (parseFloat(a.camNum) || 999) - (parseFloat(b.camNum) || 999); });
      var povTable = povs.length ? [el('div', { class: 'bar', text: 'POV cameras' }),
        el('table', null, el('thead', null, el('tr', null, ['Camera', 'Location', 'Type', 'Model', 'Lens', 'FS', 'Pathway to PCR'].map(function (h) { return el('th', { text: h }); }))),
          el('tbody', null, povs.map(function (v) {
            var c = v.cam || { desc: '', type: '', path: '' };
            return el('tr', null, el('td', { class: 'pos', text: 'Camera ' + (v.camNum || '?') }), el('td', { text: c.desc + (v.notes ? ' – ' + v.notes : '') }),
              el('td', { text: c.type }), el('td', { text: v.model || '' }), el('td', { text: v.lens || '' }), el('td', { class: 'pos', text: v.fs || '' }), el('td', { class: 'path', text: c.path }));
          })))] : null;
      var strike = d.strike.length ? [el('div', { class: 'bar', text: 'Strike plan' }),
        el('table', null, el('tbody', null, d.strike.map(function (s) { return el('tr', null, el('td', { class: 'pos', text: s.dept }), el('td', { text: s.instr })); })))] : null;
      var actions = el('div', { class: 'sheet-actions' },
        el('a', { class: 'btn', href: '#/games', text: '← Games' }),
        el('button', { text: 'Copy link', onclick: function () {
          var url = location.href;
          (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () { toast('Link copied – crew must sign in to view it'); },
            function () { modal('Link to this crew sheet', el('input', { value: url, style: 'width:100%', readonly: true })); });
        } }),
        el('button', { text: 'Print / PDF', onclick: function () { try { window.print(); } catch (e) { toast('Printing is blocked here – open the site in its own tab to print.', true); } } }),
        u.editor ? el('a', { class: 'btn primary', href: '#/edit/' + encodeURIComponent(g.code), text: 'Edit crew' }) : null,
        g.locked ? chip('Locked', 'lock') : null);
      var empty = !d.positions.length ? el('div', { class: 'notice', text: 'No crew assigned yet for this game.' }) : null;
      mount([actions, d.scheduleIsDefault ? el('div', { class: 'notice warn no-print', text: 'Schedule shown is the sport default – it hasn’t been set for this game yet.' }) : null,
        el('div', { class: 'sheet' }, head, empty, sections, schedTable, camTable, povTable, strike)]);
      document.title = g.code + ' – crew sheet';
    });
  }

  /* ============================== view: editor ============================== */

  function viewEditor(code) {
    return api('editorData', { game: code }).then(function (d) { editor(d); });
  }

  function editor(d) {
    if (viewHash !== null && location.hash !== viewHash) return;
    var g = d.game, ro = !d.canEdit;
    var cat = {}; d.catalog.forEach(function (p) { cat[p.name] = p; });
    var cams = {}; d.cameras.forEach(function (c) { cams[c.id] = c; });
    var people = {}; d.people.forEach(function (p) { people[p.email] = p; });
    var rooms = d.locations.filter(function (l) { return l.type === 'Control Room'; }).map(function (l) { return l.name; });
    var uid = 0;
    var W = {
      crews: { Broadcast: g.crews.Broadcast, 'On-Site': g.crews['On-Site'], Videoboard: g.crews.Videoboard, bcr: g.bcr || '', vcr: g.vcr || '' },
      positions: d.positions.map(function (p) { return Object.assign({ _id: ++uid }, p); }),
      pov: (d.pov || []).map(function (v) { return Object.assign({ _id: ++uid }, v); }),
      schedule: d.schedule.map(function (r) { return Object.assign({ _id: ++uid }, r); }),
      strike: d.strike.map(function (s) { return Object.assign({ _id: ++uid }, s); }),
      copiedFrom: ''
    };
    var dirty = false, saving = false;
    function markDirty() { dirty = true; updateSaveBar(); }
    leaveGuard = function () { return !dirty; };
    window.onbeforeunload = function () { return dirty ? 'unsaved' : undefined; };

    function countsAs(pos) { return cat[pos] ? cat[pos].countsAs : pos; }
    function isCam(pos) { return countsAs(pos) === CAMERA_OP; }
    function keyFor(r) {
      if (isCam(r.position)) return cams[r.camId] ? 'Camera – ' + cams[r.camId].type : null;
      return countsAs(r.position);
    }
    function trainedFor(person, r) {
      var k = keyFor(r);
      if (k === null) return Object.keys(person.training).some(function (t) { return t.indexOf('Camera – ') === 0; }) ? '?' : false;
      return person.training[k] ? person.training[k] : false;
    }
    function runsFor(person, r) {
      var k = keyFor(r) || countsAs(r.position), x = person.runs[k];
      return x ? x.done : 0;
    }
    function label(pos, n, camNum) {
      var p = cat[pos], pat = p && p.pattern;
      if (!pat) return pos;
      return pat.replace('{n}', n).replace('{#}', camNum || '').replace(/\s+$/, '');
    }

    /* ----- layout skeleton ----- */
    var saveBar = el('div', { class: 'sticky-save' });
    var crewsBox = el('div', { class: 'card' });
    var slotsBox = el('div');
    var camBox = el('div', { class: 'card' });
    var schedBox = el('div', { class: 'card' });
    var strikeBox = el('div', { class: 'card' });
    var side = el('div', { class: 'side' });

    function updateSaveBar() {
      clear(saveBar);
      add(saveBar, [
        el('a', { class: 'btn', href: '#/game/' + encodeURIComponent(g.code), text: 'View sheet' }),
        el('button', { text: 'Copy from game…', disabled: ro, onclick: copyFrom }),
        d.user.admin ? el('button', { text: g.locked ? 'Unlock' : 'Lock', onclick: toggleLock }) : null,
        el('span', { class: 'spacer' }),
        dirty ? el('span', { class: 'row small' }, el('span', { class: 'dirty-dot' }), 'Unsaved changes') : el('span', { class: 'small muted', text: ro ? 'Read only' : 'All changes saved' }),
        el('button', { class: 'primary', text: saving ? 'Saving…' : 'Save', disabled: ro || saving || !dirty, onclick: save })
      ]);
    }

    /* ----- crews ----- */
    function renderCrews() {
      clear(crewsBox);
      add(crewsBox, el('div', { class: 'crews' }, CREWS.map(function (c) {
        var on = W.crews[c];
        var extra = c === 'Broadcast' ? roomSelect('bcr') : c === 'Videoboard' ? roomSelect('vcr') : el('div', { class: 'small muted', text: g.venue || 'Venue not set on Master Schedule' });
        var n = W.positions.filter(function (p) { return p.crew === c; }).length;
        return el('div', { class: 'crew-toggle' + (on ? '' : ' off') },
          el('label', { class: 'sw' }, el('input', { type: 'checkbox', checked: on, disabled: ro, onchange: function (e) { W.crews[c] = e.target.checked; markDirty(); renderCrews(); renderSlots(); } }), c + ' crew'),
          extra, el('div', { class: 'small muted', text: n + ' slot' + (n === 1 ? '' : 's') + (on || !n ? '' : ' – hidden on the crew sheet while off') }));
      })));
      function roomSelect(k) {
        return el('select', { value: W.crews[k], disabled: ro || !W.crews[k === 'bcr' ? 'Broadcast' : 'Videoboard'], onchange: function (e) { W.crews[k] = e.target.value; markDirty(); } },
          el('option', { value: '', text: 'Control room…' }), rooms.map(function (r) { return el('option', { value: r, text: r }); }));
      }
    }

    /* ----- slots ----- */
    function renderSlots() {
      var y = window.scrollY;
      clear(slotsBox);
      // duplicate people in this game
      var seen = {}, dups = {};
      W.positions.forEach(function (p) { if (p.email) { if (seen[p.email]) dups[p.email] = true; seen[p.email] = true; } });
      if (!W.positions.length) {
        var top = d.copyable[0];
        add(slotsBox, el('div', { class: 'notice' }, 'No crew slots yet. ',
          top && !ro ? [top.match === 'best' || top.match === 'sport' ? ['Closest match: ', el('b', { text: top.sport + ' vs ' + top.opp + ' (' + fmtDate(top.date) + ', ' + (top.network || 'no network') + ')' }), '. '] : null,
            el('button', { class: 'link', text: 'Copy crew from game…', onclick: copyFrom })] : null,
          ro ? null : ' Or add slots below.'));
      }
      CREWS.forEach(function (c) {
        if (!W.crews[c]) return;
        var rows = W.positions.filter(function (p) { return p.crew === c; });
        var filled = rows.filter(function (p) { return p.email; }).length;
        var tbody = el('tbody');
        rows.forEach(function (r, i) { add(tbody, slotRow(r, i, rows.length, dups)); });
        add(slotsBox, el('div', { class: 'crew-block' },
          el('div', { class: 'head' }, el('h3', { text: c + ' crew' }), el('span', { class: 'spacer' }), el('span', { class: 'small', text: filled + ' / ' + rows.length + ' filled' })),
          el('div', { class: 'body table-wrap' },
            rows.length ? el('table', { class: 'slots' }, el('thead', null, el('tr', null, ['', 'Slot', 'Position', 'Camera', 'Assigned', 'Notes', ''].map(function (h) { return el('th', { text: h }); }))), tbody)
              : el('p', { class: 'muted small', style: 'padding:.4rem', text: 'No slots in this crew.' }),
            ro ? null : addRowBar(c))));
      });
      renderCams();
      window.scrollTo(0, y);
    }

    /* ----- camera plan: CCU for manned cameras, FS for POV cameras ----- */
    function renderCams() {
      clear(camBox);
      var manned = W.positions.filter(function (p) { return W.crews[p.crew] && isCam(p.position); })
        .sort(function (a, b) { return (parseFloat(a.camNum) || 999) - (parseFloat(b.camNum) || 999); });
      var noCcu = manned.filter(function (p) { return !String(p.ccu || '').trim(); }).length;
      var noFs = W.pov.filter(function (v) { return !String(v.fs || '').trim(); }).length;
      function defPath(id) { return cams[id] ? cams[id].path || '' : ''; }
      var EQ = d.equipment || { models: [], lenses: [] };
      function gear(list, obj, key, what) {
        var opts = list.slice(); if (obj[key] && opts.indexOf(obj[key]) < 0) opts.push(obj[key]);
        var sel = el('select', { class: 'gear', disabled: ro, 'aria-label': what, onchange: function (e) { obj[key] = e.target.value; markDirty(); } },
          el('option', { value: '', text: key === 'model' ? 'Model…' : 'Lens…' }), opts.map(function (o) { return el('option', { value: o, text: o }); }));
        sel.value = obj[key] || '';
        return sel;
      }
      var mannedTable = manned.length ? el('table', { class: 'slots' },
        el('thead', null, el('tr', null, ['Camera', 'Slot', 'Position', 'Model', 'Lens', 'CCU', 'Pathway (override only if different)', 'Operator'].map(function (h) { return el('th', { text: h }); }))),
        el('tbody', null, manned.map(function (p) {
          var c = cams[p.camId];
          return el('tr', null,
            el('td', { class: 'pos', text: p.camNum ? 'Cam ' + p.camNum : '—' }),
            el('td', { text: p.slot }),
            el('td', { class: 'small', text: c ? c.desc + ' (' + c.type + ')' : 'Pick a camera position above' }),
            el('td', null, gear(EQ.models, p, 'model', 'Camera model for ' + p.slot)),
            el('td', null, gear(EQ.lenses, p, 'lens', 'Lens for ' + p.slot)),
            el('td', null, el('input', { class: 'ccu', value: p.ccu || '', placeholder: 'CCU #', disabled: ro, 'aria-label': 'CCU for ' + p.slot,
              oninput: function (e) { p.ccu = e.target.value; markDirty(); } })),
            el('td', null, el('input', { class: 'path', value: p.pathOverride || '', placeholder: defPath(p.camId) || 'pathway', title: defPath(p.camId), disabled: ro,
              'aria-label': 'Pathway override for ' + p.slot, oninput: function (e) { p.pathOverride = e.target.value; markDirty(); } })),
            el('td', { class: 'small', text: p.email && people[p.email] ? people[p.email].name : 'open' }));
        }))) : el('p', { class: 'muted small', text: 'No camera slots yet – add Camera Operator slots in a crew above.' });
      var povOpts = d.cameras.filter(function (c) { return c.active; }).slice().sort(function (a, b) {
        var ar = a.type === 'Static' || a.type === 'PTZ' ? 0 : 1, br = b.type === 'Static' || b.type === 'PTZ' ? 0 : 1; return ar - br;
      });
      var povTable = W.pov.length ? el('table', { class: 'slots' },
        el('thead', null, el('tr', null, ['', 'Camera #', 'Camera position', 'Model', 'Lens', 'FS', 'Pathway (override only if different)', 'Notes', ''].map(function (h) { return el('th', { text: h }); }))),
        el('tbody', null, W.pov.map(function (v, i) {
          return el('tr', null,
            el('td', { class: 'moves' },
              el('button', { class: 'icon', text: '↑', title: 'Move up', disabled: ro || i === 0, onclick: function () { swap(W.pov, i, i - 1); markDirty(); renderCams(); } }),
              el('button', { class: 'icon', text: '↓', title: 'Move down', disabled: ro || i === W.pov.length - 1, onclick: function () { swap(W.pov, i, i + 1); markDirty(); renderCams(); } })),
            el('td', null, el('input', { class: 'num', value: v.camNum || '', placeholder: '#', disabled: ro, 'aria-label': 'POV camera number', oninput: function (e) { v.camNum = e.target.value.trim(); markDirty(); } })),
            el('td', null, el('select', { class: 'cam wide', value: v.camId || '', disabled: ro, 'aria-label': 'POV camera position', onchange: function (e) { v.camId = e.target.value; markDirty(); renderCams(); } },
              el('option', { value: '', text: 'Camera position…' }), povOpts.map(function (c) { return el('option', { value: c.id, text: c.desc + ' (' + c.type + ')' }); }))),
            el('td', null, gear(EQ.models, v, 'model', 'POV camera model')),
            el('td', null, gear(EQ.lenses, v, 'lens', 'POV lens')),
            el('td', null, el('input', { class: 'ccu', value: v.fs || '', placeholder: 'FS #', disabled: ro, 'aria-label': 'FS', oninput: function (e) { v.fs = e.target.value; markDirty(); } })),
            el('td', null, el('input', { class: 'path', value: v.pathOverride || '', placeholder: defPath(v.camId) || 'pathway', title: defPath(v.camId), disabled: ro, 'aria-label': 'POV pathway override',
              oninput: function (e) { v.pathOverride = e.target.value; markDirty(); } })),
            el('td', null, el('input', { class: 'note', value: v.notes || '', disabled: ro, 'aria-label': 'POV notes', oninput: function (e) { v.notes = e.target.value; markDirty(); } })),
            el('td', null, el('button', { class: 'icon danger', text: '✕', title: 'Remove', disabled: ro, onclick: function () { W.pov.splice(i, 1); markDirty(); renderCams(); } })));
        }))) : el('p', { class: 'muted small', text: 'No POV cameras on this game yet.' });
      add(camBox, [
        el('div', { class: 'row' }, el('h2', { style: 'margin:0', text: 'Camera plan' }), el('span', { class: 'spacer' }),
          manned.length ? chip(noCcu ? noCcu + ' without CCU' : 'All CCUs set', noCcu ? 'warn' : 'ok') : null,
          W.pov.length ? chip(noFs ? noFs + ' POV without FS' : 'All FS set', noFs ? 'warn' : 'ok') : null),
        el('p', { class: 'small muted', text: 'Model and lens come from the Equipment tab and are copied with the crew. CCUs and FS change every game, so they start blank and are never copied. Pathways come from Camera Positions – type an override only when this game is different.' }),
        el('h3', { text: 'Manned cameras – CCU' }), el('div', { class: 'table-wrap' }, mannedTable),
        el('h3', { text: 'POV cameras (unmanned) – FS' }), el('div', { class: 'table-wrap' }, povTable),
        ro ? null : el('div', { class: 'add-row' }, el('button', { text: '+ Add POV camera', onclick: function () {
          W.pov.push({ _id: ++uid, camNum: '', camId: '', model: '', lens: '', fs: '', pathOverride: '', notes: '' }); markDirty(); renderCams();
        } }))
      ]);
    }

    function slotRow(r, i, n, dups) {
      var camera = isCam(r.position);
      var whoSel = personSelect(r);
      var info = el('div', { class: 'who-info' });
      function drawInfo() {
        clear(info);
        if (!r.email) return;
        var p = people[r.email];
        if (!p) { add(info, chip('Not an active member', 'bad')); return; }
        var av = d.availability[r.email];
        add(info, av ? chip(av.status, av.status === 'Available' ? 'ok' : av.status === 'Maybe' ? 'warn' : 'bad') : chip('No response'));
        var t = trainedFor(p, r);
        add(info, t === '?' ? chip('Pick camera to check training') : t ? chip('Trained', 'ok') : chip('Not trained', 'warn'));
        var rn = runsFor(p, r); add(info, chip(rn + (rn === 1 ? ' run' : ' runs')));
        if (dups[r.email]) add(info, chip('Twice in this game', 'bad'));
        if (p.sameDay.length) add(info, chip('Also: ' + p.sameDay.join(', '), 'bad'));
        if (av && av.note) add(info, el('span', { class: 'small muted', text: '“' + av.note + '”' }));
      }
      drawInfo();
      var posOpts = d.catalog.filter(function (p) { return p.active || p.name === r.position; });
      return el('tr', { class: r.email && dups[r.email] ? 'dup' : '' },
        el('td', { class: 'moves' },
          el('button', { class: 'icon', title: 'Move up', text: '↑', disabled: ro || i === 0, onclick: function () { move(r, -1); } }),
          el('button', { class: 'icon', title: 'Move down', text: '↓', disabled: ro || i === n - 1, onclick: function () { move(r, 1); } })),
        el('td', null, el('input', { class: 'label', value: r.slot, disabled: ro, 'aria-label': 'Slot label',
          oninput: function (e) { r.slot = e.target.value; r._auto = false; markDirty(); } }), null),
        el('td', null, el('select', { class: 'pos', value: r.position, disabled: ro, 'aria-label': 'Position', onchange: function (e) {
          r.position = e.target.value; if (r._auto) r.slot = label(r.position, r._n || 1, r.camNum);
          if (!isCam(r.position)) { r.camNum = ''; r.camId = ''; r.model = ''; r.lens = ''; r.ccu = ''; r.pathOverride = ''; }
          markDirty(); renderSlots();
        } }, posOpts.map(function (p) { return el('option', { value: p.name, text: p.name + (p.active ? '' : ' (retired)') }); }))),
        el('td', null, camera ? el('div', { class: 'row', style: 'gap:.3rem;flex-wrap:nowrap' },
          el('input', { class: 'num', value: r.camNum, placeholder: '#', disabled: ro, 'aria-label': 'Camera number', oninput: function (e) {
            r.camNum = e.target.value.trim(); markDirty();
            if (r._auto) { r.slot = label(r.position, r._n || 1, r.camNum); e.target.closest('tr').querySelector('input.label').value = r.slot; }
            renderCams();
          } }),
          el('select', { class: 'cam', value: r.camId, disabled: ro, 'aria-label': 'Camera position', onchange: function (e) { r.camId = e.target.value; markDirty(); renderSlots(); } },
            el('option', { value: '', text: 'Camera position…' }),
            camOptions().map(function (c) { return el('option', { value: c.id, text: c.desc + ' (' + c.type + ')' }); }))) : el('span', { class: 'muted small', text: '—' })),
        el('td', null, whoSel, info),
        el('td', null, el('input', { class: 'note', value: r.notes, disabled: ro, 'aria-label': 'Notes', oninput: function (e) { r.notes = e.target.value; markDirty(); } })),
        el('td', null, el('button', { class: 'icon danger', title: 'Remove slot', text: '✕', disabled: ro, onclick: function () {
          W.positions = W.positions.filter(function (x) { return x !== r; }); markDirty(); renderSlots(); renderCrews();
        } })));
    }

    function camOptions() {
      var list = d.cameras.filter(function (c) { return c.active; });
      var atVenue = list.filter(function (c) { return g.venue && c.venue === g.venue; });
      return atVenue.length ? atVenue : list;
    }

    function personSelect(r) {
      var groups = { Available: [], Maybe: [], 'No response': [], Unavailable: [] };
      d.people.forEach(function (p) {
        var av = d.availability[p.email], k = av ? av.status : 'No response';
        (groups[k] || groups['No response']).push(p);
      });
      function opt(p) {
        var t = trainedFor(p, r);
        var bits = [p.name + ' (' + p.title + ')', t === true || (t && t !== '?') ? '✓ trained' : '', runsFor(p, r) + (runsFor(p, r) === 1 ? ' run' : ' runs'), p.sameDay.length ? '⚠ busy same day' : ''];
        return el('option', { value: p.email, text: bits.filter(Boolean).join(' · ') });
      }
      var s = el('select', { class: 'who', disabled: ro, 'aria-label': 'Assigned person', onchange: function (e) { r.email = e.target.value; markDirty(); renderSlots(); } },
        el('option', { value: '', text: '— open —' }),
        Object.keys(groups).map(function (k) {
          if (!groups[k].length) return null;
          return el('optgroup', { label: k + ' (' + groups[k].length + ')' }, groups[k].map(opt));
        }),
        r.email && !people[r.email] ? el('option', { value: r.email, text: r.email + ' (not active)' }) : null);
      s.value = r.email || '';
      return s;
    }

    function move(r, dir) {
      var same = W.positions.filter(function (p) { return p.crew === r.crew; });
      var i = same.indexOf(r), other = same[i + dir]; if (!other) return;
      var a = W.positions.indexOf(r), b = W.positions.indexOf(other);
      W.positions[a] = other; W.positions[b] = r; markDirty(); renderSlots();
    }

    function addRowBar(crew) {
      var opts = d.catalog.filter(function (p) { return p.active; }).slice().sort(function (a, b) {
        var ac = a.crew === crew ? 0 : 1, bc = b.crew === crew ? 0 : 1; return ac - bc || a.order - b.order;
      });
      var sel = el('select', { 'aria-label': 'Position to add' },
        el('optgroup', { label: crew + ' positions' }, opts.filter(function (p) { return p.crew === crew; }).map(function (p) { return el('option', { value: p.name, text: p.name }); })),
        el('optgroup', { label: 'Other positions' }, opts.filter(function (p) { return p.crew !== crew; }).map(function (p) { return el('option', { value: p.name, text: p.name }); })));
      var cnt = el('input', { type: 'number', min: '1', max: '20', value: '1', class: 'num', 'aria-label': 'How many' });
      return el('div', { class: 'add-row' }, el('span', { class: 'small muted', text: 'Add' }), cnt, sel,
        el('button', { text: '+ Add', onclick: function () {
          var pos = sel.value, k = Math.max(1, Math.min(20, parseInt(cnt.value, 10) || 1));
          var existing = W.positions.filter(function (p) { return p.position === pos; }).length;
          // insert after the last slot of this crew
          var at = -1; W.positions.forEach(function (p, i) { if (p.crew === crew) at = i; });
          var rows = [];
          for (var i = 1; i <= k; i++) {
            var n = existing + i;
            rows.push({ _id: ++uid, _auto: true, _n: n, crew: crew, slot: label(pos, n, ''), position: pos, camNum: '', camId: '', model: '', lens: '', ccu: '', pathOverride: '', email: '', source: 'Added', copiedFrom: '', notes: '' });
          }
          Array.prototype.splice.apply(W.positions, [at + 1, 0].concat(rows));
          markDirty(); renderSlots(); renderCrews();
        } }));
    }

    /* ----- schedule ----- */
    function renderSched() {
      clear(schedBox);
      var tb = el('tbody');
      W.schedule.forEach(function (r, i) {
        var t = el('td', { class: 't', text: rowTime(g, r) });
        function retime() { t.textContent = rowTime(g, r); }
        var SHORT = { Broadcast: 'BC', 'On-Site': 'OS', Videoboard: 'VB' };
        var forBox = el('span', { class: 'cc' }, CREWS.map(function (c) {
          var list = String(r.crewCallFor || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
          return el('label', { class: 'small', title: c + ' crew' }, el('input', { type: 'checkbox', checked: list.indexOf(c) >= 0, disabled: ro || !r.crewCall, onchange: function (e) {
            var l = String(r.crewCallFor || '').split(',').map(function (x) { return x.trim(); }).filter(function (x) { return x && x !== c; });
            if (e.target.checked) l.push(c);
            r.crewCallFor = CREWS.filter(function (x) { return l.indexOf(x) >= 0; }).join(', '); markDirty();
          } }), SHORT[c]);
        }));
        add(tb, el('tr', null,
          el('td', { class: 'moves' },
            el('button', { class: 'icon', text: '↑', title: 'Move up', disabled: ro || i === 0, onclick: function () { swap(W.schedule, i, i - 1); markDirty(); renderSched(); } }),
            el('button', { class: 'icon', text: '↓', title: 'Move down', disabled: ro || i === W.schedule.length - 1, onclick: function () { swap(W.schedule, i, i + 1); markDirty(); renderSched(); } })),
          t,
          el('td', null, el('input', { class: 'lbl', value: r.label, disabled: ro, 'aria-label': 'Schedule item', oninput: function (e) { r.label = e.target.value; markDirty(); } })),
          el('td', null, el('select', { value: r.anchor, disabled: ro, 'aria-label': 'Anchor', onchange: function (e) { r.anchor = e.target.value; markDirty(); retime(); } },
            el('option', { value: 'Tip/Game Time', text: 'Game time' }), el('option', { value: 'On-Air', text: 'On-air' }))),
          el('td', null, el('input', { class: 'off', value: r.offset, placeholder: '-4:00', disabled: ro, 'aria-label': 'Offset', oninput: function (e) {
            r.offset = e.target.value.trim(); e.target.style.borderColor = r.offset && parseOffset(r.offset) === null ? '#b42318' : ''; markDirty(); retime();
          } })),
          el('td', null, el('input', { class: 'ovr', value: r.override, placeholder: 'fixed', disabled: ro, 'aria-label': 'Fixed time', oninput: function (e) { r.override = e.target.value.trim(); markDirty(); retime(); } })),
          el('td', null, el('span', { class: 'cc' }, el('label', { class: 'small' }, el('input', { type: 'checkbox', checked: r.crewCall, disabled: ro, onchange: function (e) { r.crewCall = e.target.checked; markDirty(); renderSched(); } }), 'Call'), r.crewCall ? ['→', forBox] : null)),
          el('td', null, el('button', { class: 'icon danger', text: '✕', title: 'Remove', disabled: ro, onclick: function () { W.schedule.splice(i, 1); markDirty(); renderSched(); } }))));
      });
      add(schedBox, [
        el('div', { class: 'row' }, el('h2', { style: 'margin:0', text: 'Game day schedule' }), el('span', { class: 'spacer' }),
          el('span', { class: 'small muted', text: 'Game time ' + (g.time || 'TBD') + (g.onAir ? ' · On-air ' + g.onAir : '') })),
        d.scheduleIsDefault && !dirty ? el('div', { class: 'notice warn', text: 'This is the ' + (g.sportCode || '') + ' default schedule. It is saved to this game when you save.' }) : null,
        el('p', { class: 'small muted', text: 'Offsets are from game time or on-air: -4:45 = 4 hours 45 minutes before. A fixed time (e.g. 6:00 AM) overrides the offset.' }),
        el('div', { class: 'table-wrap' }, el('table', { class: 'slots sched' },
          el('thead', null, el('tr', null, ['', 'Time', 'Item', 'From', 'Offset', 'Fixed', 'Crew call', ''].map(function (h) { return el('th', { text: h }); }))), tb)),
        ro ? null : el('div', { class: 'add-row' },
          el('button', { text: '+ Add item', onclick: function () { W.schedule.push({ _id: ++uid, label: '', anchor: 'Tip/Game Time', offset: '', override: '', crewCall: false, crewCallFor: '', source: 'Added', notes: '' }); markDirty(); renderSched(); } }),
          el('button', { text: 'Reset to sport default', onclick: resetSchedule }))
      ]);
    }
    function swap(arr, a, b) { var t = arr[a]; arr[a] = arr[b]; arr[b] = t; }
    function resetSchedule() {
      confirmBox('Reset schedule?', 'Replace this game’s schedule with the ' + (g.sportCode || 'sport') + ' default?', 'Replace').then(function (ok) {
        if (!ok) return;
        var rows = d.defaultSchedule || [];
        if (!rows.length) { toast('This sport has no default schedule yet – add one on the Default Schedule tab.', true); return; }
        W.schedule = rows.map(function (r) { return Object.assign({ _id: ++uid }, r, { source: 'Default' }); }); markDirty(); renderSched();
      });
    }

    /* ----- strike ----- */
    function renderStrike() {
      clear(strikeBox);
      add(strikeBox, [el('h2', { style: 'margin-top:0', text: 'Strike plan' }),
        W.strike.length ? el('table', { class: 'slots' }, el('tbody', null, W.strike.map(function (s, i) {
          return el('tr', null,
            el('td', null, el('input', { value: s.dept, placeholder: 'Department', disabled: ro, style: 'width:140px', 'aria-label': 'Department', oninput: function (e) { s.dept = e.target.value; markDirty(); } })),
            el('td', { style: 'width:100%' }, el('input', { value: s.instr, placeholder: 'Instruction', disabled: ro, style: 'width:100%', 'aria-label': 'Instruction', oninput: function (e) { s.instr = e.target.value; markDirty(); } })),
            el('td', null, el('button', { class: 'icon danger', text: '✕', disabled: ro, onclick: function () { W.strike.splice(i, 1); markDirty(); renderStrike(); } })));
        }))) : el('p', { class: 'muted small', text: 'No strike plan for this game yet.' }),
        ro ? null : el('div', { class: 'add-row' }, el('button', { text: '+ Add line', onclick: function () { W.strike.push({ _id: ++uid, dept: '', instr: '' }); markDirty(); renderStrike(); } }))]);
    }

    /* ----- side panel: availability ----- */
    function renderSide() {
      clear(side);
      var by = { Available: [], Maybe: [], Unavailable: [] };
      Object.keys(d.availability).forEach(function (e) {
        var a = d.availability[e], p = people[e];
        if (by[a.status] && p) by[a.status].push({ p: p, a: a });
      });
      var responded = Object.keys(d.availability).length;
      add(side, el('div', { class: 'card' }, el('h3', { text: 'Availability' }),
        el('p', { class: 'small muted', text: responded + ' of ' + d.people.length + ' active members responded.' }),
        ['Available', 'Maybe', 'Unavailable'].map(function (k) {
          return [el('div', { class: 'small', style: 'margin-top:.6rem;font-weight:700', text: k + ' (' + by[k].length + ')' }),
            by[k].map(function (x) {
              var on = W.positions.filter(function (p) { return p.email === x.p.email; }).map(function (p) { return p.slot; });
              return el('div', { class: 'resp' }, el('span', { class: 'n', text: x.p.name }), ' ', chip(x.p.title),
                on.length ? [' ', chip(on.join(', '), 'me')] : null,
                x.a.note ? el('div', { class: 'small muted', text: x.a.note }) : null);
            })];
        })));
    }

    /* ----- actions ----- */
    function copyFrom() {
      var list = d.copyable;   // server sorts: best match, same sport, same network type, others; newest first
      if (!list.length) { toast('No other game has a crew sheet yet.', true); return; }
      var NET = { 'ESPN+': 'ESPN+', STREAM: 'Stream', LINEAR: 'Linear', VIDEOBOARD: 'Videoboard only' };
      var groups = [['best', 'Best match – same sport and network type'], ['sport', 'Same sport, different network type'],
        ['network', 'Same network type, different sport'], ['other', 'Other games']];
      var sel = el('select', { style: 'width:100%' }, groups.map(function (gr) {
        var items = list.filter(function (x) { return x.match === gr[0]; });
        if (!items.length) return null;
        return el('optgroup', { label: gr[1] }, items.map(function (x) {
          return el('option', { value: x.code, text: fmtDate(x.date) + ' · ' + x.sport + ' vs ' + x.opp + ' · ' + (x.netClass === 'VIDEOBOARD' ? 'Videoboard only' : x.network || 'no network') +
            ' (' + x.slots + ' slots' + (x.pov ? ', ' + x.pov + ' POV' : '') + ')' });
        }));
      }));
      sel.value = list[0].code;
      var cSlots = el('input', { type: 'checkbox', checked: true }), cPeople = el('input', { type: 'checkbox' }),
        cSched = el('input', { type: 'checkbox', checked: true }), cStrike = el('input', { type: 'checkbox', checked: true });
      modal('Copy crew from game', el('div', { style: 'display:grid;gap:.6rem' },
        el('p', { class: 'small muted', text: 'This game: ' + g.sport + ' · ' + (g.network || 'no network') + (d.netClass ? ' (' + NET[d.netClass] + ')' : '') +
          '. Linear networks (ESPN, ESPN2, FS1, CBS…) share crews; ESPN+, Stream and Videoboard-only games are each their own type. Men\u2019s and women\u2019s basketball count as the same sport.' }),
        sel,
        el('label', { class: 'row' }, cSlots, 'Crew slots, camera numbers, camera positions and POV cameras'),
        el('label', { class: 'row', style: 'margin-left:1.4rem' }, cPeople, 'Also copy who was assigned'),
        el('label', { class: 'row' }, cSched, 'Schedule'), el('label', { class: 'row' }, cStrike, 'Strike plan'),
        el('p', { class: 'small muted', text: 'CCUs and FS are left blank. This replaces what\u2019s on this game in the editor; nothing is saved until you click Save.' })),
        [{ label: 'Cancel', value: false }, { label: 'Copy', value: true, primary: true }]).then(function (ok) {
        if (!ok) return;
        api('gameRows', { game: sel.value }).then(function (x) {
          if (cSlots.checked) {
            W.positions = x.positions.map(function (p) {
              return Object.assign({ _id: ++uid }, p, { ccu: '', email: cPeople.checked && people[p.email] ? p.email : '', source: 'Copied', copiedFrom: x.game.code });
            });
            W.pov = (x.pov || []).map(function (v) { return Object.assign({ _id: ++uid }, v, { fs: '' }); });
          }
          if (cSched.checked) W.schedule = x.schedule.map(function (r) { return Object.assign({ _id: ++uid }, r, { source: 'Copied' }); });
          if (cStrike.checked) W.strike = x.strike.map(function (s) { return Object.assign({ _id: ++uid }, s); });
          W.copiedFrom = x.game.code;
          markDirty(); renderAll(); toast('Copied from ' + x.game.code + ' – add CCUs and FS, then Save');
        }).catch(function (e) { toast(e.message, true); });
      });
    }

    function payload() {
      var ordered = [];
      CREWS.forEach(function (c) { W.positions.forEach(function (p) { if (p.crew === c) ordered.push(p); }); });
      return {
        game: g.code, version: d.version, crews: W.crews, copiedFrom: W.copiedFrom,
        positions: ordered.map(function (p) { return { crew: p.crew, slot: p.slot, position: p.position, camNum: p.camNum, camId: p.camId, model: p.model, lens: p.lens, ccu: p.ccu, pathOverride: p.pathOverride, email: p.email, source: p.source, copiedFrom: p.copiedFrom, notes: p.notes }; }),
        pov: W.pov.map(function (v) { return { camNum: v.camNum, camId: v.camId, model: v.model, lens: v.lens, fs: v.fs, pathOverride: v.pathOverride, notes: v.notes }; }),
        schedule: W.schedule.map(function (r) { return { label: r.label, anchor: r.anchor, offset: r.offset, override: r.override, crewCall: !!r.crewCall, crewCallFor: r.crewCallFor, source: r.source, notes: r.notes }; }),
        strike: W.strike.map(function (s) { return { dept: s.dept, instr: s.instr }; })
      };
    }

    function save() {
      var badOff = W.schedule.filter(function (r) { return r.offset && parseOffset(r.offset) === null; });
      if (badOff.length) { toast('Fix the schedule offset "' + badOff[0].offset + '" (use -4:45 or +0:15).', true); return; }
      var missingCam = W.positions.filter(function (p) { return W.crews[p.crew] && isCam(p.position) && (!p.camNum || !p.camId); });
      saving = true; updateSaveBar();
      api('saveGame', payload()).then(function (r) {
        dirty = false; saving = false; toast('Saved ' + r.saved + ' slots');
        if (missingCam.length) toast(missingCam.length + ' camera slot(s) have no camera number or position yet.', true);
        return api('editorData', { game: g.code }).then(function (nd) { var y = window.scrollY; editor(nd); window.scrollTo(0, y); });
      }).catch(function (e) {
        saving = false; updateSaveBar();
        if (e.code === 'CONFLICT') {
          confirmBox('Someone else saved first', e.message + ' Your unsaved changes will be lost.', 'Reload').then(function (ok) {
            if (ok) { dirty = false; route(); }
          });
        } else toast(e.message, true);
      });
    }

    function toggleLock() {
      var to = !g.locked;
      (dirty ? confirmBox((to ? 'Lock' : 'Unlock') + ' without saving?', 'Your unsaved changes will be lost.', to ? 'Lock' : 'Unlock') : Promise.resolve(true)).then(function (ok) {
        if (!ok) return;
        api('setLock', { game: g.code, locked: to }).then(function () {
          dirty = false; toast(to ? 'Locked' : 'Unlocked'); route();
        }).catch(function (e) { toast(e.message, true); });
      });
    }

    function renderAll() { renderCrews(); renderSlots(); renderSched(); renderStrike(); renderSide(); updateSaveBar(); }

    mount([
      el('div', { class: 'ed-top' },
        el('div', null, el('h1', { text: g.sport + ' vs ' + g.opp }),
          el('div', { class: 'muted', text: fmtDate(g.date, true) + ' · ' + (g.time || 'TBD') + (g.network ? ' · ' + g.network : '') + ' · ' + g.code })),
        el('span', { class: 'spacer' }), g.locked ? chip('Locked', 'lock') : null, g.copiedFrom ? chip('Copied from ' + g.copiedFrom) : null),
      ro ? el('div', { class: 'notice warn', text: 'Read only: ' + d.whyNot }) : null,
      saveBar,
      el('div', { class: 'grid2' },
        el('div', null, crewsBox, slotsBox, el('div', { style: 'height:1rem' }), camBox, el('div', { style: 'height:1rem' }), schedBox, el('div', { style: 'height:1rem' }), strikeBox),
        side)
    ]);
    renderAll();
    document.title = 'Edit ' + g.code;
  }

  /* ============================== view: me ============================== */

  function viewMe() {
    return api('myProfile').then(function (d) {
      var up = d.assignments.filter(function (a) { return a.upcoming; }), past = d.assignments.filter(function (a) { return !a.upcoming; }).reverse();
      function list(rows) {
        if (!rows.length) return el('p', { class: 'muted', text: 'None.' });
        return el('table', { class: 'list' }, el('tbody', null, rows.map(function (a) {
          return el('tr', null, el('td', { text: fmtDate(a.date) }), el('td', { text: a.time }), el('td', null, el('a', { href: '#/game/' + encodeURIComponent(a.code), text: a.sport + ' vs ' + a.opp })),
            el('td', null, chip(a.slot, 'me')), el('td', { class: 'muted small', text: a.crew }));
        })));
      }
      var keys = Object.keys(d.runs).sort();
      mount([el('h1', { text: d.user.name }), el('p', { class: 'muted', text: d.user.title + ' · ' + d.user.email }),
        el('div', { class: 'grid2' },
          el('div', null,
            el('div', { class: 'card' }, el('h2', { style: 'margin-top:0', text: 'Upcoming assignments' }), list(up)),
            el('div', { class: 'card' }, el('h2', { style: 'margin-top:0', text: 'Past assignments' }), list(past.slice(0, 30)))),
          el('div', null,
            el('div', { class: 'card' }, el('h3', { text: 'Times run' }),
              keys.length ? el('table', { class: 'list' }, el('thead', null, el('tr', null, el('th', { text: 'Position' }), el('th', { text: 'Done' }), el('th', { text: 'Scheduled' }))),
                el('tbody', null, keys.map(function (k) { return el('tr', null, el('td', { text: k }), el('td', { text: d.runs[k].done }), el('td', { text: d.runs[k].sched })); })))
                : el('p', { class: 'muted', text: 'No runs yet.' })),
            el('div', { class: 'card' }, el('h3', { text: 'Training' }),
              el('div', { class: 'kv small' }, d.trainKeys.map(function (k) {
                return [el('span', { text: k }), d.training[k] ? chip(d.training[k], 'ok') : el('span', { class: 'muted', text: 'Not trained' })];
              })))))]);
    });
  }

  /* ============================== view: people ============================== */

  function viewPeople() {
    return api('people').then(function (d) {
      var u = d.user, q = '';
      var pending = d.people.filter(function (p) { return p.status === 'Pending'; });
      var tbody = el('tbody');
      function decide(p, decision) {
        api('approve', { email: p.email, decision: decision }).then(function () { toast(p.name + (decision === 'approve' ? ' approved' : ' denied')); route(); })
          .catch(function (e) { toast(e.message, true); });
      }
      function draw() {
        clear(tbody);
        d.people.filter(function (p) { return !q || (p.name + ' ' + p.email + ' ' + p.title).toLowerCase().indexOf(q) >= 0; }).forEach(function (p) {
          var detail = el('tr', { class: 'person-detail', hidden: true }, el('td', { colspan: '6' },
            el('div', { class: 'grid2', style: 'grid-template-columns:1fr 1fr' },
              el('div', null, el('h3', { text: 'Times run' }), el('div', { class: 'kv small' }, Object.keys(p.runs).sort().map(function (k) {
                return [el('span', { text: k }), el('span', { text: p.runs[k].done + ' done · ' + p.runs[k].sched + ' scheduled' })];
              })), !Object.keys(p.runs).length ? el('p', { class: 'muted small', text: 'No runs yet.' }) : null),
              el('div', null, el('h3', { text: 'Training' }), el('div', { class: 'kv small' }, d.trainKeys.filter(function (k) { return p.training[k]; }).map(function (k) {
                return [el('span', { text: k }), chip(p.training[k], 'ok')];
              })), !Object.keys(p.training).length ? el('p', { class: 'muted small', text: 'No training recorded.' }) : null))));
          add(tbody, [el('tr', { style: 'cursor:pointer', onclick: function () { detail.hidden = !detail.hidden; } },
            el('td', { text: p.name }), el('td', { class: 'small', text: p.email }), el('td', { text: p.title }),
            el('td', null, chip(p.status, p.status === 'Active' ? 'ok' : p.status === 'Pending' ? 'warn' : '')),
            el('td', { class: 'small', text: p.admin ? 'Admin' : p.editor ? 'Editor' : '' }),
            el('td', { text: p.done + ' done · ' + p.sched + ' sched.' })), detail]);
        });
      }
      draw();
      mount([el('h1', { text: 'People' }),
        pending.length ? el('div', { class: 'card' }, el('h2', { style: 'margin-top:0', text: 'Waiting for approval (' + pending.length + ')' }),
          pending.map(function (p) {
            return el('div', { class: 'row', style: 'padding:.4rem 0;border-top:1px solid var(--line)' },
              el('b', { text: p.name }), el('span', { class: 'muted', text: p.email }), chip(p.title), p.phone ? el('span', { class: 'small', text: p.phone }) : null,
              el('span', { class: 'spacer' }),
              u.admin ? [el('button', { class: 'primary', text: 'Approve', onclick: function () { decide(p, 'approve'); } }),
                el('button', { class: 'danger', text: 'Deny', onclick: function () { decide(p, 'deny'); } })] : el('span', { class: 'small muted', text: 'An admin can approve' }));
          })) : null,
        el('div', { class: 'card' }, el('div', { class: 'row' }, el('h2', { style: 'margin:0', text: 'Roster' }), el('span', { class: 'spacer' }),
          el('input', { class: 'search', type: 'search', placeholder: 'Search name, email, title', oninput: function (e) { q = e.target.value.toLowerCase(); draw(); } })),
          el('p', { class: 'small muted', text: 'Click a person to see their run counts and training. Edit roster details and training dates in the Sheet.' }),
          el('div', { class: 'table-wrap' }, el('table', { class: 'list' },
            el('thead', null, el('tr', null, ['Name', 'Email', 'Title', 'Status', 'Role', 'Runs'].map(function (h) { return el('th', { text: h }); }))), tbody)))]);
    });
  }

  /* ============================== boot ============================== */

  applyBrand();
  document.getElementById('brand-name').textContent = SITE_NAME;
  document.title = SITE_NAME;
  if (DEMO) {
    var b = document.getElementById('demo-banner'); b.hidden = false;
    add(b, ['Demo mode – sample data in this browser only. ', el('button', { text: 'Reset demo data', onclick: function () {
      try { localStorage.removeItem('crew.demo.db'); } catch (e) {} Store.clear(); location.hash = '#/'; location.reload();
    } })]);
  }
  window.addEventListener('hashchange', route);
  route();
})();
