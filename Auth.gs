/**
 * Auth.gs — one login page for everybody.
 *
 * People get the web app link, type their e-mail, receive a 6-digit code by e-mail and are in.
 * HR users (Users tab, admin_emails, owner) land in the HR system; employees (e-mail in Staff) land in the
 * employee portal. Both pages show the same login form, so one link is enough.
 * Who may log in is the Users tab (Settings > ผู้ใช้ระบบ), plus Config.admin_emails and the owner.
 * Roles:
 *   admin  - everything, also manages users
 *   hr     - everything except managing users
 *   viewer - read only (pages, reports on screen); cannot save, create slips, send e-mail or make files
 *
 * The web page calls every back-office function through apiCall(token, name, args). With a valid token the
 * call runs as that user and the role is checked here. Without a token the old check in requireUser_()
 * applies (owner, or a Google account listed in admin_emails), so existing deployments keep working.
 *
 * Deploy as: Execute as: Me, Who has access: Anyone (or Anyone with Google account).
 * Then the people you add do not need access to the spreadsheet itself.
 */

var HR_SESSION_TTL = 21600; // 6 hours (CacheService maximum)
var CURRENT_USER = null;    // { email, name, role } while apiCall runs

var ROLES = { admin: 'ผู้ดูแลระบบ', hr: 'ฝ่ายบุคคล', viewer: 'ดูอย่างเดียว' };

/** Functions a viewer may call. Report functions only without saving a file. */
var VIEWER_FNS = ['apiInit', 'apiSummary', 'apiDays', 'apiSchedule', 'apiStaff', 'apiPayroll', 'apiSlips', 'apiImportLog',
  'apiLeaveBalance', 'apiSettings', 'apiRequests', 'apiRecruit', 'apiStaffDetail', 'apiDashboard', 'apiCostTrend', 'apiLoans',
  'apiSsoReport', 'apiPnd1Report', 'apiBankFile', 'apiFormatTemplate', 'apiCalendar', 'apiSsoSummary', 'apiBonusReview', 'apiExtraCostReport', 'apiWhtPending', 'apiPnd3Report', 'apiRegistrations'];
var SAVE_ARG = { apiSsoReport: 2, apiPnd1Report: 2, apiBankFile: 3, apiSsoSummary: 3, apiPnd3Report: 3 };
var NOT_CALLABLE = ['apiCall', 'apiLoginRequest', 'apiLoginVerify', 'apiLoginHandoff', 'apiLogout'];

function ownerEmail_() {
  try { return String(PropertiesService.getScriptProperties().getProperty('owner_email') || '').toLowerCase(); } catch (e) { return ''; }
}

/** Role of an e-mail, or '' when the e-mail may not log in. */
function hrRole_(email) {
  email = String(email || '').toLowerCase().trim();
  if (!email) return '';
  if (email === ownerEmail_()) return 'admin';
  var admins = String(config_().admin_emails || '').split(',').map(function (s) { return s.trim().toLowerCase(); });
  if (admins.indexOf(email) >= 0) return 'admin';
  var u = readTable_('Users').filter(function (x) { return String(x.email).toLowerCase().trim() === email && x.active !== '0'; })[0];
  return u && ROLES[u.role] ? u.role : '';
}

function hrUserName_(email) {
  var u = readTable_('Users').filter(function (x) { return String(x.email).toLowerCase().trim() === email; })[0];
  return u ? u.name : '';
}

/** Which app an e-mail may use: 'hr', 'ess', or '' (none). `prefer` decides for someone who is both. */
function loginApp_(email, prefer) {
  var hr = !!hrRole_(email);
  var ess = String(config_().ess_enabled) === '1' && !!essStaffByEmail_(email);
  if (hr && ess) return prefer === 'ess' ? 'ess' : 'hr';
  return hr ? 'hr' : ess ? 'ess' : '';
}

/** Creates a session for `app` and returns its token. */
function loginToken_(app, email) {
  var cache = CacheService.getScriptCache();
  var token = Utilities.getUuid() + Utilities.getUuid();
  if (app === 'hr') {
    cache.put('hr_tok_' + token, email, HR_SESSION_TTL);
    CURRENT_USER = { email: email, role: hrRole_(email), name: hrUserName_(email) };
    audit_('เข้าระบบ HR', email);
    CURRENT_USER = null;
  } else {
    var staff = essStaffByEmail_(email);
    if (!staff) throw new Error('บัญชีนี้ไม่มีสิทธิ์ใช้ระบบ');
    cache.put('ess_tok_' + token, String(staff.id), ESS_SESSION_TTL);
    audit_('ESS เข้าระบบ', 'staff ' + staff.id);
  }
  return token;
}

/**
 * Step 1 of the one-link login. Works for HR users (Users tab, admin_emails, owner) and for employees
 * (e-mail in Staff, when ess_enabled = 1). Always answers the same way, so nobody can test which e-mails exist.
 */
function apiLoginRequest(email) {
  email = String(email || '').toLowerCase().trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('อีเมลไม่ถูกต้อง');
  var cache = CacheService.getScriptCache();
  var h = essHash_('hr:' + email);
  var cnt = +(cache.get('hr_cnt_' + h) || 0);
  if (cnt >= ESS_MAX_CODES_PER_HOUR) throw new Error('ขอรหัสบ่อยเกินไป ลองใหม่ในอีก 1 ชั่วโมง');
  cache.put('hr_cnt_' + h, String(cnt + 1), 3600);
  if (loginApp_(email)) {
    var code = essRandomCode_();
    cache.put('hr_otp_' + h, JSON.stringify({ code: code, tries: 0 }), ESS_CODE_TTL);
    MailApp.sendEmail({
      to: email,
      subject: 'รหัสเข้าระบบ: ' + code,
      body: 'รหัสเข้าระบบของคุณคือ ' + code + '\nใช้ได้ภายใน 10 นาที\n\nถ้าคุณไม่ได้ขอรหัสนี้ ไม่ต้องทำอะไร',
      name: config_().mail_sender_name || 'ฝ่ายบุคคล'
    });
  }
  return 'ถ้าอีเมลนี้มีสิทธิ์ใช้ระบบ จะได้รับรหัส 6 หลักทางอีเมลภายในไม่กี่นาที';
}

/**
 * Step 2. `here` is the page the person is on ('hr' = main link, 'ess' = ?app=ess).
 * HR users go to the HR system, employees to the portal. Someone who is both goes to the page they opened.
 * Returns { app, token } when the person stays on this page, or { app, url } to open the other page:
 * the url carries a one-time key (2 minutes) that the other page swaps for a session with apiLoginHandoff.
 */
function apiLoginVerify(email, code, here) {
  email = String(email || '').toLowerCase().trim();
  here = here === 'ess' ? 'ess' : 'hr';
  var cache = CacheService.getScriptCache();
  var key = 'hr_otp_' + essHash_('hr:' + email);
  var raw = cache.get(key);
  if (!raw) throw new Error('รหัสหมดอายุหรือยังไม่ได้ขอรหัส');
  var o = JSON.parse(raw);
  if (o.tries >= ESS_MAX_TRIES) { cache.remove(key); throw new Error('ใส่รหัสผิดเกินกำหนด ขอรหัสใหม่'); }
  if (String(code).trim() !== o.code) {
    o.tries++;
    cache.put(key, JSON.stringify(o), ESS_CODE_TTL);
    throw new Error('รหัสไม่ถูกต้อง');
  }
  cache.remove(key);
  var app = loginApp_(email, here);
  if (!app) throw new Error('บัญชีนี้ไม่มีสิทธิ์ใช้ระบบ');
  if (app === here) return { app: app, token: loginToken_(app, email) };
  var k = Utilities.getUuid().replace(/-/g, '');
  cache.put('hand_' + k, JSON.stringify({ app: app, email: email }), 120);
  var url = '';
  try { url = ScriptApp.getService().getUrl() || ''; } catch (e) { url = ''; }
  return { app: app, url: url + (app === 'ess' ? '?app=ess&k=' : '?k=') + k };
}

/** Swaps the one-time key from apiLoginVerify for a session on this page. */
function apiLoginHandoff(k, here) {
  var cache = CacheService.getScriptCache();
  var raw = k ? cache.get('hand_' + k) : null;
  if (!raw) throw new Error('ลิงก์เข้าระบบหมดอายุ กรุณาเข้าระบบใหม่');
  cache.remove('hand_' + k);
  var o = JSON.parse(raw);
  if (o.app !== (here === 'ess' ? 'ess' : 'hr') || !loginApp_(o.email, o.app)) throw new Error('บัญชีนี้ไม่มีสิทธิ์ใช้ระบบ');
  return { app: o.app, token: loginToken_(o.app, o.email) };
}

function apiLogout(token) {
  if (token) CacheService.getScriptCache().remove('hr_tok_' + token);
  return true;
}

/** Entry point of the web page. Runs api function `name` with `args` as the logged-in user. */
function apiCall(token, name, args) {
  CURRENT_USER = null;
  if (typeof name !== 'string' || !/^api[A-Z]\w*$/.test(name) || NOT_CALLABLE.indexOf(name) >= 0) throw new Error('ไม่พบคำสั่ง ' + name);
  var fn = (function () { return this; })()[name];
  if (typeof fn !== 'function') throw new Error('ไม่พบคำสั่ง ' + name);
  args = args || [];
  if (token) {
    var email = CacheService.getScriptCache().get('hr_tok_' + token);
    var role = email ? hrRole_(email) : '';
    if (!role) throw new Error('LOGIN: หมดเวลาใช้งานหรือไม่มีสิทธิ์ กรุณาเข้าระบบใหม่');
    CURRENT_USER = { email: email, role: role, name: hrUserName_(email) };
    if (role === 'viewer') {
      var ok = VIEWER_FNS.indexOf(name) >= 0 && !(name in SAVE_ARG && args[SAVE_ARG[name]]);
      if (!ok) throw new Error('บัญชีนี้มีสิทธิ์ดูอย่างเดียว');
    }
  } else {
    // No login token: Google-account check (owner / admin_emails). Throws LOGIN so the page shows the login form.
    try { requireUser_(); } catch (e) { throw new Error('LOGIN: ' + e.message); }
  }
  try { return fn.apply(null, args); } finally { CURRENT_USER = null; }
}

/** Current user for the page header. */
function currentUser_() {
  if (CURRENT_USER) return CURRENT_USER;
  var me = '';
  try { me = (Session.getActiveUser().getEmail() || '').toLowerCase(); } catch (e) { me = ''; }
  return { email: me, role: 'admin', name: hrUserName_(me) };
}

function requireAdmin_() {
  if (currentUser_().role !== 'admin') throw new Error('เฉพาะผู้ดูแลระบบเท่านั้น');
}
