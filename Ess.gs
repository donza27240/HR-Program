/**
 * Ess.gs — employee self-service portal (open the web app URL with ?app=ess).
 *
 * Login: the employee types the e-mail saved in Staff, receives a 6-digit code by e-mail (valid 10 minutes,
 * 5 tries), and gets a session token valid 6 hours. Every ess* function checks the token and only returns
 * that employee's own data. Back-office functions (Api.gs, Hr.gs) refuse ESS users via requireUser_().
 *
 * Deploy a second web app for ESS: Execute as: Me, Who has access: Anyone with Google account (or Anyone).
 */

var ESS_CODE_TTL = 600;       // seconds
var ESS_SESSION_TTL = 21600;  // seconds (CacheService maximum)
var ESS_MAX_CODES_PER_HOUR = 5;
var ESS_MAX_TRIES = 5;

function essHash_(s) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s).toLowerCase().trim());
  return Utilities.base64EncodeWebSafe(bytes).substr(0, 40);
}

function essEnabled_() {
  if (String(config_().ess_enabled) !== '1') throw new Error('พอร์ทัลพนักงานปิดใช้งานอยู่');
}

function essStaffByEmail_(email) {
  email = String(email || '').toLowerCase().trim();
  if (!email) return null;
  return readTable_('Staff').filter(function (s) { return s.active !== '0' && String(s.email).toLowerCase().trim() === email; })[0] || null;
}

function essRandomCode_() {
  var hex = Utilities.getUuid().replace(/-/g, '');
  return ('000000' + (parseInt(hex.substr(0, 12), 16) % 1000000)).slice(-6);
}

/** Always answers the same way, so nobody can test which e-mails exist. */
function essRequestCode(email) {
  essEnabled_();
  var cache = CacheService.getScriptCache();
  var h = essHash_(email);
  var cntKey = 'ess_cnt_' + h;
  var cnt = +(cache.get(cntKey) || 0);
  if (cnt >= ESS_MAX_CODES_PER_HOUR) throw new Error('ขอรหัสบ่อยเกินไป ลองใหม่ในอีก 1 ชั่วโมง');
  cache.put(cntKey, String(cnt + 1), 3600);
  var staff = essStaffByEmail_(email);
  if (staff) {
    var code = essRandomCode_();
    cache.put('ess_otp_' + h, JSON.stringify({ code: code, tries: 0, staff_id: staff.id }), ESS_CODE_TTL);
    MailApp.sendEmail({
      to: staff.email,
      subject: 'รหัสเข้าใช้พอร์ทัลพนักงาน: ' + code,
      body: 'รหัสเข้าใช้ของคุณคือ ' + code + '\nใช้ได้ภายใน 10 นาที\n\nถ้าคุณไม่ได้ขอรหัสนี้ ไม่ต้องทำอะไร',
      name: config_().mail_sender_name || 'ฝ่ายบุคคล'
    });
  }
  return 'ถ้าอีเมลนี้อยู่ในระบบ จะได้รับรหัส 6 หลักทางอีเมลภายในไม่กี่นาที';
}

function essVerify(email, code) {
  essEnabled_();
  var cache = CacheService.getScriptCache();
  var key = 'ess_otp_' + essHash_(email);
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
  var token = Utilities.getUuid() + Utilities.getUuid();
  cache.put('ess_tok_' + token, String(o.staff_id), ESS_SESSION_TTL);
  audit_('ESS เข้าระบบ', 'staff ' + o.staff_id);
  return token;
}

function essStaff_(token) {
  essEnabled_();
  var id = token ? CacheService.getScriptCache().get('ess_tok_' + token) : null;
  if (!id) throw new Error('SESSION_EXPIRED');
  var s = readTable_('Staff').filter(function (x) { return x.id === id && x.active !== '0'; })[0];
  if (!s) throw new Error('SESSION_EXPIRED');
  return s;
}

function essLogout(token) {
  if (token) CacheService.getScriptCache().remove('ess_tok_' + token);
  return true;
}

function essHome(token) {
  var me = essStaff_(token);
  var ctx = loadContext_();
  var year = ctx.today.substr(0, 4);
  var period = periodOfStaff(ctx.today, me, num_(ctx.c, 'cycle_start_day', 26));
  var sm = summaryFor_(me, period, ctx);
  var bal = leaveBalance([me], ctx.daysByStaff, ctx.leaveKinds, readTable_('LeaveAdjust'), year)[0];
  var reqs = readTable_('Requests');
  var company = ctx.companies.filter(function (c) { return c.code === me.company_code; })[0];
  return {
    profile: { name: me.name, code: me.emp_code || me.scan_id, position: me.position, department: me.department,
      company: company ? company.name : '', email: me.email, phone: me.phone, start_date: me.start_date },
    period: period,
    attendance: {
      start: sm.start, end: sm.end, scanned: sm.scanned, lateCount: sm.lateCount, lateMin: sm.lateMin, otMin: sm.otMin + sm.manualOtMin,
      leavePaid: sm.leavePaid, leaveUnpaid: sm.leaveUnpaid,
      days: sm.days.map(function (d) { return { date: d.date, inMin: d.inMin, outMin: d.outMin, arrival: d.arrival, leave: d.leave, isOff: d.isOff, flags: d.flags }; })
    },
    leaveKinds: ctx.leaveKinds.map(function (k) { return k.name; }),
    leave: bal,
    welfareKinds: readTable_('WelfareKinds'),
    welfareUsed: welfareUsed_(reqs, me.id, year),
    requests: reqs.filter(function (r) { return r.staff_id === me.id; }).reverse().slice(0, 30),
    slips: latestSlipsOf_(me.id).map(function (s) { return { id: s.id, period: s.period, doc_no: s.doc_no, net: s.net }; })
  };
}

function latestSlipsOf_(staffId) {
  var last = {};
  readTable_('Payslips').forEach(function (s) { if (s.staff_id === String(staffId)) last[s.period] = s; });
  return Object.keys(last).sort().reverse().map(function (k) { return last[k]; });
}

/** Returns the PDF as base64 so the employee does not need Drive access. */
function essSlipPdf(token, slipId) {
  var me = essStaff_(token);
  var slip = readTable_('Payslips').filter(function (s) { return s.id === String(slipId) && s.staff_id === me.id; })[0];
  if (!slip) throw new Error('ไม่พบสลิป');
  var blob = DriveApp.getFileById(slip.pdf_file_id).getBlob();
  return { name: blob.getName(), data: Utilities.base64Encode(blob.getBytes()) };
}

function essSubmitRequest(token, req) {
  var me = essStaff_(token);
  return createRequest_({
    type: req.type, staff_id: me.id, date_from: req.date_from, date_to: req.date_to, leave_name: req.leave_name,
    welfare_name: req.welfare_name, amount: req.amount, detail: req.detail
  }, 'ESS:' + me.email);
}

function essCancelRequest(token, id) {
  var me = essStaff_(token);
  var r = readTable_('Requests').filter(function (x) { return x.id === String(id) && x.staff_id === me.id; })[0];
  if (!r) throw new Error('ไม่พบคำขอ');
  if (r.status !== 'รออนุมัติ') throw new Error('ยกเลิกได้เฉพาะคำขอที่รออนุมัติ');
  r.status = 'ยกเลิก';
  r.decided_at = nowText_();
  r.decided_by = 'ESS:' + me.email;
  updateObject_('Requests', r);
  return true;
}

/** Employee calendar of one month: holidays and events of the employee's company, and the employee's own leave only. */
function essCalendar(token, month) {
  var me = essStaff_(token);
  var dates = monthDates_(month);
  var days = companyDays_(dates, me.company_code || '');
  dates.forEach(function (d) { days[d].leave = []; });
  readDays_(dates[0], dates[dates.length - 1]).forEach(function (row) {
    if (row.staff_id !== me.id || !days[row.date]) return;
    var e = effectiveDay(row);
    if (e.leave) days[row.date].leave.push({ name: me.name, leave: e.leave });
  });
  return { month: month, dates: dates, days: days };
}
