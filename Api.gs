/**
 * Api.gs — web app entry points (doGet, sheet menu) and the functions the web page calls with google.script.run.
 */

/** ?app=ess serves the employee portal; anything else serves the HR back office. */
function doGet(e) {
  if (e && e.parameter && e.parameter.reg) {
    var t = HtmlService.createTemplateFromFile('Register');
    t.token = String(e.parameter.reg).replace(/[^A-Za-z0-9-]/g, '').substr(0, 64);
    return t.evaluate().setTitle('กรอกข้อมูลพนักงานใหม่').addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  var ess = e && e.parameter && e.parameter.app === 'ess';
  return HtmlService.createHtmlOutputFromFile(ess ? 'Portal' : 'Index')
    .setTitle(ess ? 'พอร์ทัลพนักงาน' : 'ระบบ HR')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('ระบบ HR')
    .addItem('ตั้งค่าครั้งแรก (สร้างชีท)', 'setupHR')
    .addItem('เปิดระบบ HR ในหน้าต่างนี้', 'openHRDialog')
    .addToUi();
}

function openHRDialog() {
  var html = HtmlService.createHtmlOutputFromFile('Index').setWidth(1400).setHeight(800);
  SpreadsheetApp.getUi().showModalDialog(html, 'ระบบ HR');
}

/**
 * Back-office access check. Fails closed:
 *  - no signed-in e-mail (e.g. an outside user on the ESS deployment) -> blocked
 *  - Config.admin_emails filled in -> only those e-mails
 *  - admin_emails empty -> only when the script runs as that same user (the "Execute as: User accessing"
 *    deployment, where the user also needs edit access to the sheet) or the owner.
 * Employees use the ESS portal (Ess.gs), which has its own login and never calls these functions.
 */
function requireUser_() {
  if (CURRENT_USER) return CURRENT_USER.email; // logged in through apiCall (Auth.gs)
  var me = (Session.getActiveUser().getEmail() || '').toLowerCase();
  if (me && me === ownerEmail_()) return me;
  if (!me) throw new Error('ไม่มีสิทธิ์: ต้องล็อกอินบัญชี Google ที่ได้รับอนุญาต');
  var list = String(config_().admin_emails || '').split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(String);
  if (list.length) {
    if (list.indexOf(me) < 0) throw new Error('บัญชี ' + me + ' ไม่มีสิทธิ์ใช้ระบบหลังบ้าน');
    return me;
  }
  var effective = (Session.getEffectiveUser().getEmail() || '').toLowerCase();
  if (me !== effective) throw new Error('บัญชี ' + me + ' ไม่มีสิทธิ์ใช้ระบบหลังบ้าน (ให้ผู้ดูแลเพิ่มใน admin_emails)');
  return me;
}

/* ------------------------------------------------------------------ context */

/**
 * Everything the pay calculation needs. opts limits the Days rows that are read (the slow part):
 *   {period: 'yyyy-mm'} = the dates of that pay period (summaryFor_ reads the whole year itself
 *                         for the leave balance of staff leaving in the period)
 *   {year: 'yyyy'}      = that calendar year
 *   {days: false}       = no Days rows
 *   none                = all Days rows
 */
function loadContext_(opts) {
  opts = opts || {};
  var c = config_();
  var rules = readTable_('ArrivalRules').sort(function (a, b) { return +a.from_min - +b.from_min; });
  var levels = {};
  readTable_('SalaryLevels').forEach(function (l) { levels[l.level] = l.base_salary; });
  var staff = readTable_('Staff');
  var staffById = {};
  staff.forEach(function (s) { staffById[s.id] = s; });
  var daysByStaff = {};
  var dayRows, range = null;
  if (opts.days === false) dayRows = [];
  else if (opts.period) {
    var pr = periodRange(opts.period, num_(c, 'cycle_start_day', 26));
    // Also the weeks paid in the same month: weekly social security adds up over them, and month views include them.
    var weeks = weeksPaidIn(isWeekPeriod(opts.period) ? payDate(opts.period).substr(0, 7) : opts.period);
    var from = weeks.length && weeks[0] < pr.start ? weeks[0] : pr.start;
    var to = !isWeekPeriod(opts.period) && weeks.length && addDaysIso_(weeks[weeks.length - 1], 6) > pr.end ? addDaysIso_(weeks[weeks.length - 1], 6) : pr.end;
    dayRows = readDays_(from, to);
    range = { from: from, to: to };
  } else if (opts.from) {
    dayRows = readDays_(opts.from, opts.to);
    range = { from: opts.from, to: opts.to };
  } else if (opts.year) dayRows = readDays_(opts.year + '-01-01', opts.year + '-12-31');
  else dayRows = readTable_('Days');
  dayRows.forEach(function (d) { (daysByStaff[d.staff_id] = daysByStaff[d.staff_id] || []).push(d); });
  return {
    c: c, rules: rules, levels: levels, leaveKinds: readTable_('LeaveKinds'), companies: readTable_('Companies'),
    staff: staff, staffById: staffById, daysByStaff: daysByStaff, items: readTable_('PayItems'), today: todayIso_(),
    holidays: readTable_('Holidays'), loans: readTable_('Loans'), adjusts: readTable_('LeaveAdjust'),
    allowances: readTable_('StaffAllowances'), bonusLog: readTable_('BonusLog'), audits: readTable_('AuditScores'), whtDecisions: readTable_('WhtDecisions'),
    range: range // null = every Days row was read
  };
}

/** Monthly staff with a level take the base salary of that level. */
function payStaff_(staff, levels) {
  if (!staff.level || isDailyPaid(staff)) return staff;
  var s = {};
  for (var k in staff) s[k] = staff[k];
  s.base_salary = levels[staff.level] || '';
  return s;
}

function monthsBetween_(p1, p2) {
  return (+p2.substr(0, 4) - +p1.substr(0, 4)) * 12 + (+p2.substr(5, 2) - +p1.substr(5, 2));
}

/** Installment of each open loan for this period: [label, amount, note]. */
function loanDeducts_(loans, staffId, period) {
  var out = [];
  loans.forEach(function (l) {
    if (l.staff_id !== String(staffId) || l.status === 'ปิด' || !l.start_period) return;
    var k = monthsBetween_(l.start_period, period);
    var amount = +l.amount || 0, inst = +l.installment || amount;
    if (k < 0 || !inst) return;
    var left = money(amount - inst * k);
    if (left <= 0) return;
    var pay = money(Math.min(inst, left));
    out.push([(l.kind || 'เงินกู้') + (l.note ? ' (' + l.note + ')' : ''), pay, 'งวดที่ ' + (k + 1) + ' คงเหลือหลังหัก ' + money(left - pay).toFixed(2)]);
  });
  return out;
}

function summaryFor_(staff, period, ctx) {
  // Weekly summaries are kept on ctx: each week reads the earlier weeks of its month.
  var memo = isWeekPeriod(period) ? (ctx._sm = ctx._sm || {}) : {}, mk = staff.id + '|' + period;
  if (memo[mk]) return memo[mk];
  staff = payStaff_(staff, ctx.levels);
  var items = ctx.items.filter(function (i) { return i.period === period && i.staff_id === String(staff.id); });
  var loanPeriod = period, ssoMonth = null;
  if (isWeekPeriod(period)) {
    // Weekly pay: loan installments come off the first week paid in each month; social security adds up over the month.
    var month = payDate(period).substr(0, 7), weeks = weeksPaidIn(month);
    loanPeriod = weeks[0] === period ? month : null;
    ssoMonth = { base: 0, sso: 0, employer: 0 };
    weeks.filter(function (w) { return w < period; }).forEach(function (w) {
      var p = summaryFor_(staff, w, ctx);
      ssoMonth.base += p.ssoBase; ssoMonth.sso += p.sso; ssoMonth.employer += p.ssoEmployer;
    });
  }
  var opts = { loans: loanPeriod ? loanDeducts_(ctx.loans || [], staff.id, loanPeriod) : [], annualLeft: null,
    ewf: ewfApplies_(staff.company_code, period, ctx), ssoMonth: ssoMonth, allow: allowCtx_(staff, period, ctx),
    wht: (ctx.whtDecisions || []).filter(function (w) { return w.period === period && w.staff_id === String(staff.id); }).pop() || null };
  if (staff.end_date) {
    var annual = ctx.c.annual_leave_name || 'ลาพักร้อน';
    var kinds = ctx.leaveKinds.filter(function (k) { return k.name === annual; });
    if (kinds.length) {
      var y = staff.end_date.substr(0, 4);
      var lb = leaveBalance([staff], yearDaysByStaff_(ctx, y), kinds, ctx.adjusts || [], y)[0];
      opts.annualLeft = Math.max(0, lb.left[annual] || 0);
    }
  }
  return (memo[mk] = summarize(staff, period, ctx.daysByStaff[staff.id] || [], items, ctx.c, ctx.rules, ctx.leaveKinds, ctx.today, ctx.holidays, opts));
}

/** Month before 'yyyy-mm'. */
function prevMonth_(m) {
  var y = +m.substr(0, 4), n = +m.substr(5, 2) - 1;
  if (!n) { y--; n = 12; }
  return y + '-' + ('0' + n).slice(-2);
}

/** Last BonusLog row of each allowance of one person in one period. */
function bonusDecisions_(log, staffId, period) {
  var out = {};
  (log || []).forEach(function (b) { if (b.period === period && b.staff_id === String(staffId)) out[b.allowance_id] = b; });
  return out;
}

/** Input of allowanceLines_ (Calc.gs) for one person and round. */
function allowCtx_(staff, period, ctx) {
  var list = (ctx.allowances || []).filter(function (a) { return a.staff_id === String(staff.id); });
  if (!list.length) return null;
  var A = { list: list, prevStep: {}, decision: {}, audit: null, leaveOk: {} };
  (ctx.leaveKinds || []).forEach(function (k) { if (k.diligence_ok === '1') A.leaveOk[k.name] = true; });
  if (isWeekPeriod(period)) return A;
  var prev = bonusDecisions_(ctx.bonusLog, staff.id, prevMonth_(period));
  Object.keys(prev).forEach(function (id) { if (prev[id].status === 'อนุมัติ') A.prevStep[id] = +prev[id].step || 0; });
  A.decision = bonusDecisions_(ctx.bonusLog, staff.id, period);
  var sc = (ctx.audits || []).filter(function (x) { return x.period === period && x.company_code === staff.company_code && x.score !== ''; }).pop();
  if (sc) {
    var co = (ctx.companies || []).filter(function (x) { return x.code === staff.company_code; })[0] || {};
    A.audit = { score: +sc.score, passScore: +co.audit_pass_score || 0, pass: co.audit_pass_score !== '' && co.audit_pass_score != null && +sc.score >= +co.audit_pass_score };
  }
  return A;
}

/** Weekly staff belong to weekly periods only, everyone else to monthly periods only. */
function inPeriodKind_(staff, period) { return isWeekPeriod(period) === isWeeklyStaff(staff); }

/**
 * Summaries that make up one period for one staff member (company cost views):
 * a monthly period also counts weekly staff, by the weeks paid in that month.
 */
function staffSummaries_(staff, period, ctx) {
  if (inPeriodKind_(staff, period)) return [summaryFor_(staff, period, ctx)];
  if (isWeekPeriod(period)) return [];
  return weeksPaidIn(period).map(function (w) { return summaryFor_(staff, w, ctx); });
}

/** Staff of a company employed on any day of the period. Cached on ctx. */
function companyHeadcount_(code, period, ctx) {
  var cache = ctx._heads = ctx._heads || {};
  var key = period + '|' + code;
  if (!(key in cache)) {
    var r = periodRange(period, num_(ctx.c, 'cycle_start_day', 26));
    cache[key] = ctx.staff.filter(function (s) {
      return s.company_code === code && (s.active !== '0' || (s.end_date && s.end_date >= r.start)) &&
        employedDays_(s, r.start, r.end).days > 0;
    }).length;
  }
  return cache[key];
}

/** Employee Welfare Fund applies from ewf_start_period to companies with at least ewf_min_staff staff. */
function ewfApplies_(code, period, ctx) {
  var start = String(ctx.c.ewf_start_period || '');
  if (!code || !start || period < start) return false;
  return companyHeadcount_(code, period, ctx) >= num_(ctx.c, 'ewf_min_staff', 10);
}

/** Days of a whole calendar year grouped by staff. Uses ctx when it already holds every row, else reads once per year. */
function yearDaysByStaff_(ctx, year) {
  if (!ctx.range) return ctx.daysByStaff;
  ctx._years = ctx._years || {};
  if (!ctx._years[year]) {
    var by = {};
    readDays_(year + '-01-01', year + '-12-31').forEach(function (d) { (by[d.staff_id] = by[d.staff_id] || []).push(d); });
    ctx._years[year] = by;
  }
  return ctx._years[year];
}

function periodsFrom_(ctx, dates) {
  var startDay = num_(ctx.c, 'cycle_start_day', 26);
  var set = {};
  set[periodOf(ctx.today, startDay)] = true;
  dates.forEach(function (d) { set[periodOf(d, startDay)] = true; });
  return Object.keys(set).sort().reverse();
}

/** Weekly periods (Mondays) of the dates and of today; empty when nobody is paid weekly. */
function weeksFrom_(ctx, dates) {
  if (!ctx.staff.some(isWeeklyStaff)) return [];
  var set = {};
  set[weekOf(ctx.today)] = true;
  dates.forEach(function (d) { set[weekOf(d)] = true; });
  return Object.keys(set).sort().reverse();
}

function stripDays_(sm) {
  var o = {};
  for (var k in sm) if (k !== 'days') o[k] = sm[k];
  return o;
}

/* ------------------------------------------------------------------ API: pages */

function apiInit() {
  requireUser_();
  var ctx = loadContext_({ days: false });
  var dd = daysDates_();
  var periods = periodsFrom_(ctx, dd.dates);
  var latest = dd.latestScan;
  return {
    periods: periods, weeks: weeksFrom_(ctx, dd.dates),
    period: latest ? periodOf(latest, num_(ctx.c, 'cycle_start_day', 26)) : periods[0],
    companies: ctx.companies, leaveKinds: ctx.leaveKinds, rules: ctx.rules,
    levels: readTable_('SalaryLevels'),
    banks: BANKS, locked: Object.keys(lockedMap_()), me: currentUser_(), roles: ROLES,
    pendingRequests: readTable_('Requests').filter(function (q) { return q.status === 'รออนุมัติ'; }).length,
    staff: ctx.staff.filter(function (s) { return s.active !== '0'; })
      .map(function (s) { return { id: s.id, name: s.name, code: s.emp_code || s.scan_id }; })
  };
}

function apiSummary(period) {
  requireUser_();
  var ctx = loadContext_({ period: period });
  return ctx.staff.filter(function (s) { return s.active !== '0' && inPeriodKind_(s, period); }).map(function (s) {
    var company = ctx.companies.filter(function (x) { return x.code === s.company_code; })[0];
    return { staff: s, company: company ? company.name : '', sm: stripDays_(summaryFor_(s, period, ctx)) };
  });
}

function apiDays(staffId, period) {
  requireUser_();
  var ctx = loadContext_({ period: period });
  var s = ctx.staffById[staffId];
  if (!s) throw new Error('ไม่พบพนักงาน');
  return { staff: s, sm: summaryFor_(s, period, ctx), shifts: readTable_('Shifts') };
}

/**
 * Save one day typed by HR. Works for any date, also dates the scanner file does not have yet.
 * form: {in, out, leave, off, manual_ot, note}
 *   time box = scanner value -> keep using the scanner value
 *   time box empty           -> no time for that day (also hides a wrong scan)
 *   other time               -> HR's own time
 */
function apiSaveDay(key, form) {
  requireUser_();
  var date = String(key).split('|')[1] || '';
  var day = readDays_(date, date).filter(function (d) { return d.key === key; })[0];
  var isNew = !day;
  day = applyDayForm_(day, key, form, readTable_('Shifts'));
  if (isNew) appendObjects_('Days', [day]); else updateObject_('Days', day);
  audit_('แก้เวลา', key + ' เข้า ' + (day.fix_in || '-') + ' ออก ' + (day.fix_out || '-'));
  return true;
}

/** Save many days at once (button "บันทึกทั้งหมด"). list: [{key, form}]. Checks every row before writing any. */
function apiSaveDays(list) {
  requireUser_();
  list = list || [];
  if (!list.length) return 0;
  var dates = list.map(function (x) { return String(x.key).split('|')[1] || ''; }).sort();
  var days = readDays_(dates[0], dates[dates.length - 1]), shifts = readTable_('Shifts');
  var byKey = {};
  days.forEach(function (d) { byKey[d.key] = d; });
  var updates = [], adds = [];
  list.forEach(function (x) {
    var old = byKey[x.key];
    try {
      var day = applyDayForm_(old, x.key, x.form || {}, shifts);
    } catch (e) {
      throw new Error((String(x.key).split('|')[1] || x.key) + ': ' + e.message);
    }
    (old ? updates : adds).push(day);
  });
  updates.forEach(function (d) { updateObject_('Days', d); });
  if (adds.length) appendObjects_('Days', adds);
  audit_('แก้เวลา (บันทึกทั้งหมด)', list.length + ' วัน: ' + list.map(function (x) { return x.key; }).join(', '));
  return list.length;
}

/** Apply the daily-page form to one Days row (new row when day is null). Throws on a bad time or a closed period. */
function applyDayForm_(day, key, form, shiftRows) {
  var parts = String(key).split('|');
  if (parts.length !== 2 || !/^\d{4}-\d{2}-\d{2}$/.test(parts[1])) throw new Error('วันที่ไม่ถูกต้อง');
  assertOpenDate_(parts[1], parts[0]);
  if (!day) day = { key: key, staff_id: parts[0], date: parts[1], day_off: '0' };
  function t(v) {
    v = String(v || '').trim();
    if (!v) return '';
    var m = parseTimeToMin(v);
    if (m == null) throw new Error('เวลา "' + v + '" ไม่ถูกต้อง ใช้รูปแบบ HH:MM');
    return minToHHMM(m);
  }
  function fixFor(typed, scan) {
    if (typed === (scan || '')) return '';
    if (!typed) return scan ? 'NONE' : '';
    return typed;
  }
  // Shift picked on the daily page: '' = shift from the scanner file (a roster OFF stays OFF).
  if (form.shift !== undefined) {
    var code = String(form.shift || '');
    if (code === 'OFF') code = '';
    if (code) {
      var sh = shiftRows.filter(function (x) { return x.code === code; })[0];
      if (!sh) throw new Error('ไม่พบกะ ' + code);
      day.plan_shift = code; day.plan_in = sh.start; day.plan_out = sh.end;
    } else if (day.plan_shift !== 'OFF') {
      day.plan_shift = ''; day.plan_in = ''; day.plan_out = '';
    }
  }
  day.fix_in = fixFor(t(form['in']), day.scan_in);
  day.fix_out = fixFor(t(form.out), day.scan_out);
  var leave = form.leave || '';
  day.fix_leave = leave === (day.scan_leave || '') ? '' : (leave || 'NONE');
  var off = form.off ? '1' : '0';
  var planned = effectiveDay({ day_off: day.day_off, plan_shift: day.plan_shift, plan_in: day.plan_in }).isOff ? '1' : '0';
  day.fix_day_off = off === planned ? '' : off;
  day.manual_ot_min = form.manual_ot ? String(parseInt(form.manual_ot, 10) || 0) : '';
  day.note = form.note || '';
  return day;
}

/** Undo HR changes of one day: back to the scanner values. A row with nothing left is removed. */
function apiResetDay(key) {
  requireUser_();
  var date = String(key).split('|')[1] || '';
  assertOpenDate_(date, String(key).split('|')[0]);
  var day = readDays_(date, date).filter(function (d) { return d.key === key; })[0];
  if (!day) return true;
  ['fix_in', 'fix_out', 'fix_leave', 'fix_day_off', 'manual_ot_min', 'note'].forEach(function (k) { day[k] = ''; });
  if (!day.import_id && !day.scan_in && !day.scan_out && !day.plan_shift) deleteRow_('Days', day._row);
  else updateObject_('Days', day);
  audit_('คืนค่าเวลา', key);
  return true;
}

/* ------------------------------------------------------------------ shift roster */

function apiSchedule(from, to, companyCode) {
  requireUser_();
  if (!from || !to || to < from) throw new Error('ช่วงวันที่ไม่ถูกต้อง');
  if (isoDiff_(from, to) > 62) throw new Error('จัดกะได้ครั้งละไม่เกิน 62 วัน');
  var staff = readTable_('Staff').filter(function (s) { return s.active !== '0' && (!companyCode || s.company_code === companyCode); });
  var ids = {};
  staff.forEach(function (s) { ids[s.id] = true; });
  var cells = {};
  readDays_(from, to).forEach(function (d) {
    if (!ids[d.staff_id]) return;
    var e = effectiveDay(d);
    cells[d.key] = { plan: d.plan_shift || '', scanShift: d.shift_in ? d.shift_in + '-' + d.shift_out : '', scanOff: flag(d.day_off),
      hasScan: e.inMin != null || e.outMin != null, leave: e.leave };
  });
  return {
    dates: isoRange_(from, to), cells: cells, shifts: readTable_('Shifts'),
    staff: staff.map(function (s) { return { id: s.id, name: s.name, code: s.emp_code || s.scan_id, start: s.start_date, end: s.end_date }; })
  };
}

/** changes: [{staff_id, date, code}] code = shift code, 'OFF', or '' to remove the plan. */
function apiSaveSchedule(changes) {
  requireUser_();
  var shifts = {};
  readTable_('Shifts').forEach(function (x) { shifts[x.code] = x; });
  var days = readTable_('Days');
  var byKey = {};
  days.forEach(function (d) { byKey[d.key] = d; });
  var add = [], n = 0, isLocked = lockChecker_(), staffById = {};
  readTable_('Staff').forEach(function (x) { staffById[x.id] = x; });
  changes.forEach(function (ch) {
    var code = String(ch.code || '');
    if (code && code !== 'OFF' && !shifts[code]) throw new Error('ไม่พบกะ ' + code);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ch.date || '')) throw new Error('วันที่ไม่ถูกต้อง');
    if (isLocked(ch.date, staffById[ch.staff_id])) throw new Error('วันที่ ' + ch.date + ' อยู่ในรอบที่ปิดแล้ว');
    var key = ch.staff_id + '|' + ch.date;
    var d = byKey[key];
    if (!d) {
      if (!code) return;
      d = byKey[key] = { key: key, staff_id: String(ch.staff_id), date: ch.date, day_off: '0' };
      add.push(d);
    }
    d.plan_shift = code;
    d.plan_in = code && code !== 'OFF' ? shifts[code].start : '';
    d.plan_out = code && code !== 'OFF' ? shifts[code].end : '';
    d._changed = true;
    n++;
  });
  days.forEach(function (d) { if (d._changed && d._row) updateObject_('Days', d); });
  if (add.length) appendObjects_('Days', add);
  audit_('จัดกะ', n + ' ช่อง');
  return n;
}

/** pattern: 7 codes for Mon..Sun ('' = leave that weekday unchanged). */
function apiApplyPattern(staffIds, from, to, pattern) {
  requireUser_();
  if (isoDiff_(from, to) > 62) throw new Error('จัดกะได้ครั้งละไม่เกิน 62 วัน');
  var changes = [];
  isoRange_(from, to).forEach(function (iso) {
    var wd = (new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7; // Monday = 0
    var code = pattern[wd];
    if (code === '' || code == null) return;
    staffIds.forEach(function (id) { changes.push({ staff_id: id, date: iso, code: code === 'CLEAR' ? '' : code }); });
  });
  return apiSaveSchedule(changes);
}

function apiStaff() {
  requireUser_();
  return { staff: readTable_('Staff'), companies: readTable_('Companies'), levels: readTable_('SalaryLevels'), allowances: readTable_('StaffAllowances') };
}

var ALLOWANCE_KINDS = { month: 'รายเดือน', day: 'รายวัน (ตามวันที่มาทำงาน)', diligence: 'เบี้ยขยันขั้นบันได', performance: 'ค่าผลงาน (ตาม audit)' };

/** Replace the StaffAllowances rows of one person. */
function saveAllowances_(staffId, list) {
  var all = readTable_('StaffAllowances');
  var keep = all.filter(function (a) { return a.staff_id !== String(staffId); });
  var mine = all.filter(function (a) { return a.staff_id === String(staffId); });
  var next = nextId_(all);
  var rows = (list || []).filter(function (a) { return String(a.name || '').trim() && a.amount !== ''; }).map(function (a) {
    if (!ALLOWANCE_KINDS[a.kind]) throw new Error('ประเภทเงินพิเศษ "' + a.kind + '" ไม่ถูกต้อง');
    var o = { id: a.id && mine.some(function (m) { return m.id === String(a.id); }) ? String(a.id) : String(next++), staff_id: String(staffId),
      name: String(a.name).trim(), kind: a.kind, before_probation: a.before_probation === '1' ? '1' : '0' };
    ['amount', 'amount2', 'amount3'].forEach(function (k) {
      var v = String(a[k] == null ? '' : a[k]).replace(/,/g, '').trim();
      if (v !== '' && !(+v >= 0)) throw new Error(o.name + ': จำนวนเงิน "' + a[k] + '" ไม่ถูกต้อง');
      o[k] = a.kind === 'diligence' || k === 'amount' ? v : '';
    });
    if (a.kind === 'diligence' && (o.amount2 === '' || o.amount3 === '')) throw new Error(o.name + ': เบี้ยขยันต้องใส่ครบ 3 ขั้น');
    return o;
  });
  writeAll_('StaffAllowances', keep.concat(rows));
}

function apiSaveStaff(obj) {
  requireUser_();
  if (!obj.name) throw new Error('ต้องมีชื่อ');
  var rows = readTable_('Staff');
  ['emp_code', 'scan_id'].forEach(function (k) {
    if (obj[k] && rows.some(function (r) { return r[k] === obj[k] && r.id !== String(obj.id); })) {
      throw new Error(k + ' "' + obj[k] + '" ซ้ำกับพนักงานคนอื่น');
    }
  });
  var allowances = obj.allowances, regId = obj.reg_id;
  delete obj.allowances; delete obj.reg_id;
  if (obj.id) {
    var row = rows.filter(function (r) { return r.id === String(obj.id); })[0];
    if (!row) throw new Error('ไม่พบพนักงาน');
    TABLES.Staff.forEach(function (k) { if (k !== 'id' && k in obj) row[k] = obj[k]; });
    updateObject_('Staff', row);
  } else {
    obj.id = String(nextId_(rows));
    appendObjects_('Staff', [obj]);
  }
  if (allowances) saveAllowances_(obj.id, allowances);
  if (regId) markRegistrationApproved_(regId, obj.id);
  audit_('แก้ข้อมูลพนักงาน', obj.name);
  return obj.id;
}

function apiPayroll(staffId, period) {
  requireUser_();
  var ctx = loadContext_({ period: period });
  var s = ctx.staffById[staffId];
  return {
    staff: s, sm: stripDays_(summaryFor_(s, period, ctx)),
    items: ctx.items.filter(function (i) { return i.period === period && i.staff_id === String(staffId); }),
    slips: readTable_('Payslips').filter(function (x) { return x.period === period && x.staff_id === String(staffId); })
  };
}

function apiAddItem(period, staffId, kind, label, amount) {
  requireUser_();
  assertOpenPeriod_(period);
  var amt = parseFloat(String(amount).replace(/,/g, ''));
  if (isNaN(amt)) throw new Error('จำนวนเงินไม่ถูกต้อง');
  var rows = readTable_('PayItems');
  appendObjects_('PayItems', [{ id: nextId_(rows), period: period, staff_id: staffId, kind: kind, label: label || '-', amount: amt }]);
  return true;
}

function apiDeleteItem(id) {
  requireUser_();
  var row = readTable_('PayItems').filter(function (r) { return r.id === String(id); })[0];
  if (row) { assertOpenPeriod_(row.period); deleteRow_('PayItems', row._row); }
  return true;
}

function apiCreateSlip(staffId, period) {
  requireUser_();
  return createSlip_(staffId, period);
}

function apiCreateAllSlips(period) {
  requireUser_();
  assertOpenPeriod_(period);
  var ctx = loadContext_({ period: period });
  var ok = 0, skipped = [];
  ctx.staff.filter(function (s) { return s.active !== '0' && inPeriodKind_(s, period); }).forEach(function (s) {
    var sm = summaryFor_(s, period, ctx);
    if (sm.status !== 'พร้อม') { skipped.push(s.name + ' (' + sm.status + ')'); return; }
    try { createSlip_(s.id, period, ctx); ok++; } catch (e) { skipped.push(s.name + ' (' + e.message + ')'); }
  });
  return { ok: ok, skipped: skipped };
}

/* ------------------------------------------------------------------ closed periods */

function lockedMap_() {
  var m = {};
  readTable_('PeriodLocks').forEach(function (r) { m[r.period] = r; });
  return m;
}
/** Returns fn(dateIso, staff) = true when the date is in a closed period of that staff member (week or month). Reads the locks once. */
function lockChecker_() {
  var map = lockedMap_(), start = num_(config_(), 'cycle_start_day', 26);
  return function (iso, staff) { return !!map[periodOfStaff(iso, staff, start)]; };
}
function assertOpenPeriod_(period) {
  if (lockedMap_()[period]) throw new Error('รอบ ' + period + ' ปิดแล้ว แก้ไขไม่ได้ (เปิดรอบได้ที่หน้า สรุปรอบ)');
}
function assertOpenDate_(iso, staffId) {
  var staff = staffId ? readTable_('Staff').filter(function (s) { return s.id === String(staffId); })[0] : null;
  assertOpenPeriod_(periodOfStaff(iso, staff, num_(config_(), 'cycle_start_day', 26)));
}

/** Close (or reopen) a pay period. Closed = days, pay items, roster and slips of that period cannot change. */
function apiClosePeriod(period, close) {
  var me = requireUser_();
  if (!/^\d{4}-\d{2}$/.test(period || '') && !isWeekPeriod(period)) throw new Error('รอบไม่ถูกต้อง');
  var row = readTable_('PeriodLocks').filter(function (r) { return r.period === period; })[0];
  if (close && !row) appendObjects_('PeriodLocks', [{ period: period, locked_at: nowText_(), by: me }]);
  if (!close && row) deleteRow_('PeriodLocks', row._row);
  audit_(close ? 'ปิดรอบ' : 'เปิดรอบ', period);
  return true;
}

/* ------------------------------------------------------------------ bank transfer file */

/**
 * Salary transfer list of one period for one bank (from the latest slip of each person).
 * Saves a CSV (UTF-8 with BOM, opens in Excel) next to the slips in Drive.
 * Bank upload formats differ per bank and per service: check the columns against the bank's own template.
 */
function apiBankFile(period, bankCode, companyCode, save) {
  requireUser_();
  var all = bankCode === 'ALL'; // every bank: summary list (one CSV with a bank column), not a bank upload file
  var bankName = {};
  BANKS.forEach(function (b) { bankName[b[0]] = b[1]; });
  var bank = all ? ['ALL', 'ทุกธนาคาร'] : BANKS.filter(function (b) { return b[0] === bankCode; })[0];
  if (!bank) throw new Error('ไม่พบธนาคาร ' + bankCode);
  var staff = {};
  readTable_('Staff').forEach(function (s) { staff[s.id] = s; });
  var rows = [], other = [], problems = [], total = 0;
  latestSlips_(period).forEach(function (sl) {
    var s = staff[sl.staff_id] || {};
    if (companyCode && s.company_code !== companyCode) return;
    var acc = String(s.bank_account || '').replace(/[^0-9]/g, '');
    var item = { emp_code: s.emp_code || s.scan_id || '', name: s.name || sl.name, account: acc, bank: s.bank_code || '',
      bankName: bankName[s.bank_code] || s.bank_code || '', amount: +sl.net };
    if (!s.bank_code) problems.push(item.name + ': ยังไม่ได้เลือกธนาคาร');
    else if (!all && s.bank_code !== bankCode) other.push(item);
    else if (acc.length < 10) problems.push(item.name + ': เลขบัญชีไม่ครบ 10 หลัก (' + (s.bank_account || '-') + ')');
    else { rows.push(item); total += item.amount; }
  });
  // Totals per bank, in the order of BANKS.
  var byBank = BANKS.map(function (b) {
    var rs = rows.filter(function (r) { return r.bank === b[0]; });
    return { code: b[0], name: b[1], count: rs.length, total: money(rs.reduce(function (t, r) { return t + r.amount; }, 0)) };
  }).filter(function (b) { return b.count; });
  if (all) rows.sort(function (a, b) { return byBank.map(function (x) { return x.code; }).indexOf(a.bank) - byBank.map(function (x) { return x.code; }).indexOf(b.bank); });
  var res = { bank: bank[1], all: all, period: period, locked: !!lockedMap_()[period], rows: rows, other: other, problems: problems, total: money(total), byBank: byBank };
  if (save) {
    if (!rows.length) throw new Error('ไม่มีรายการโอนเข้า ' + bank[1]);
    var table = all
      ? [['ลำดับ', 'ธนาคาร', 'เลขที่บัญชี', 'ชื่อบัญชี', 'จำนวนเงิน', 'รหัสพนักงาน']].concat(rows.map(function (r, i) {
          return [i + 1, r.bankName, r.account, r.name, r.amount.toFixed(2), r.emp_code];
        }), [[]], [['', 'สรุปตามธนาคาร', 'จำนวนคน', '', 'ยอดรวม']], byBank.map(function (b) {
          return ['', b.name, b.count, '', b.total.toFixed(2)];
        }), [['', 'รวมทั้งหมด', rows.length, '', money(total).toFixed(2)]])
      : [['ลำดับ', 'เลขที่บัญชี', 'ชื่อบัญชี', 'จำนวนเงิน', 'รหัสพนักงาน']].concat(rows.map(function (r, i) {
          return [i + 1, r.account, r.name, r.amount.toFixed(2), r.emp_code];
        }));
    var csv = '﻿' + table.map(function (line) {
      return line.map(function (v) { v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(',');
    }).join('\r\n');
    var name = 'โอนเงินเดือน_' + bankCode + (companyCode ? '_' + companyCode : '') + '_' + period + '.csv';
    var file = slipFolder_(period).createFile(Utilities.newBlob(csv, 'text/csv', name));
    res.url = 'https://drive.google.com/file/d/' + file.getId() + '/view';
    res.fileName = name;
    audit_('ไฟล์โอนเงิน', name + ' ' + rows.length + ' รายการ ' + res.total);
  }
  return res;
}

function latestSlips_(period) {
  var last = {};
  readTable_('Payslips').forEach(function (s) { if (s.period === period) last[s.staff_id] = s; });
  return Object.keys(last).map(function (k) { return last[k]; }).sort(function (a, b) { return a.doc_no < b.doc_no ? -1 : 1; });
}

function apiSlips(period) {
  requireUser_();
  var staff = {};
  readTable_('Staff').forEach(function (s) { staff[s.id] = s; });
  return latestSlips_(period).map(function (s) {
    s.email = (staff[s.staff_id] || {}).email || '';
    s.url = 'https://drive.google.com/file/d/' + s.pdf_file_id + '/view';
    return s;
  });
}

function apiSendSlips(period, slipId) {
  requireUser_();
  var ctx = loadContext_();
  var list = latestSlips_(period).filter(function (s) { return slipId ? s.id === String(slipId) : s.email_status !== 'ส่งแล้ว'; });
  var ok = 0, failed = [];
  list.forEach(function (s) {
    try { sendSlip_(s, ctx); ok++; } catch (e) {
      s.email_status = ('ส่งไม่สำเร็จ: ' + e.message).substr(0, 200);
      updateObject_('Payslips', s);
      failed.push(s.name + ': ' + e.message);
    }
  });
  return { ok: ok, failed: failed, quotaLeft: MailApp.getRemainingDailyQuota() };
}

function apiImportLog() {
  requireUser_();
  return readTable_('ImportLog').reverse().slice(0, 10);
}

/** Quota per person = LeaveKinds.quota_days + LeaveAdjust days of that person, leave type and year. */
function leaveBalance(staffRows, daysByStaff, kinds, adjusts, year) {
  var from = year + '-01-01', to = year + '-12-31';
  return staffRows.map(function (s) {
    var used = {}, extra = {}, quota = {}, left = {};
    (daysByStaff[s.id] || []).forEach(function (d) {
      if (d.date < from || d.date > to) return;
      var e = effectiveDay(d);
      if (e.leave && !e.isOff) used[e.leave] = (used[e.leave] || 0) + 1;
    });
    adjusts.forEach(function (a) {
      if (a.staff_id === String(s.id) && String(a.year) === String(year)) extra[a.leave_name] = (extra[a.leave_name] || 0) + (+a.days || 0);
    });
    kinds.forEach(function (k) {
      var u = used[k.name] || 0;
      if (k.quota_days === '' || k.quota_days == null) { quota[k.name] = null; left[k.name] = null; return; }
      quota[k.name] = +k.quota_days + (extra[k.name] || 0);
      left[k.name] = quota[k.name] - u;
    });
    return { id: s.id, name: s.name, used: used, extra: extra, quota: quota, left: left };
  });
}

function apiLeaveBalance(year) {
  requireUser_();
  var ctx = loadContext_({ year: year });
  var adjusts = readTable_('LeaveAdjust');
  var active = ctx.staff.filter(function (s) { return s.active !== '0'; });
  var names = {};
  ctx.staff.forEach(function (s) { names[s.id] = s.name; });
  return {
    kinds: ctx.leaveKinds,
    rows: leaveBalance(active, ctx.daysByStaff, ctx.leaveKinds, adjusts, year),
    adjusts: adjusts.filter(function (a) { return String(a.year) === String(year); })
      .map(function (a) { a.staff_name = names[a.staff_id] || a.staff_id; return a; })
  };
}

function apiAddLeaveAdjust(year, staffId, leaveName, days, reason) {
  requireUser_();
  var n = parseFloat(days);
  if (isNaN(n) || !n) throw new Error('จำนวนวันไม่ถูกต้อง');
  if (!staffId || !leaveName) throw new Error('เลือกพนักงานและประเภทการลา');
  var rows = readTable_('LeaveAdjust');
  var user = Session.getActiveUser().getEmail() || 'script';
  appendObjects_('LeaveAdjust', [{ id: nextId_(rows), year: year, staff_id: staffId, leave_name: leaveName, days: n,
    reason: reason || '', by: user, at: nowText_() }]);
  audit_('ปรับสิทธิ์ลา', staffId + ' ' + leaveName + ' ' + n + ' วัน ปี ' + year + ' ' + (reason || ''));
  return true;
}

function apiDeleteLeaveAdjust(id) {
  requireUser_();
  var row = readTable_('LeaveAdjust').filter(function (r) { return r.id === String(id); })[0];
  if (row) {
    deleteRow_('LeaveAdjust', row._row);
    audit_('ลบการปรับสิทธิ์ลา', row.staff_id + ' ' + row.leave_name + ' ' + row.days);
  }
  return true;
}

function apiSettings() {
  requireUser_();
  return { config: readTable_('Config'), rules: readTable_('ArrivalRules'), levels: readTable_('SalaryLevels'), leaveKinds: readTable_('LeaveKinds'), companies: readTable_('Companies'), welfareKinds: readTable_('WelfareKinds'), shifts: readTable_('Shifts'),
    holidays: readTable_('Holidays').sort(function (a, b) { return a.date < b.date ? -1 : 1; }), banks: BANKS,
    users: currentUser_().role === 'admin' ? readTable_('Users') : null, roles: ROLES };
}

function apiSaveSettings(section, data) {
  requireUser_();
  if (section === 'config') {
    readTable_('Config').forEach(function (r) {
      if (r.key in data && data[r.key] !== r.value) { r.value = data[r.key]; updateObject_('Config', r); }
    });
  } else if (section === 'rules') {
    writeAll_('ArrivalRules', data.filter(function (r) { return r.label && r.from_min !== ''; })
      .sort(function (a, b) { return +a.from_min - +b.from_min; }));
  } else if (section === 'leave') {
    writeAll_('LeaveKinds', data.filter(function (r) { return r.name; }));
  } else if (section === 'shifts') {
    data = data.filter(function (r) { return r.code; });
    data.forEach(function (r) {
      if (r.code === 'OFF') throw new Error('ใช้รหัส OFF ไม่ได้ (สงวนไว้สำหรับวันหยุด)');
      ['start', 'end'].forEach(function (k) {
        var m = parseTimeToMin(r[k]);
        if (m == null) throw new Error('กะ ' + r.code + ': เวลา "' + r[k] + '" ไม่ถูกต้อง');
        r[k] = minToHHMM(m);
      });
    });
    writeAll_('Shifts', data);
  } else if (section === 'users') {
    requireAdmin_();
    data = data.filter(function (r) { return r.email; }).map(function (r) {
      var email = String(r.email).toLowerCase().trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('อีเมล "' + r.email + '" ไม่ถูกต้อง');
      var role = String(r.role || '').trim();
      if (!ROLES[role]) throw new Error(email + ': สิทธิ์ต้องเป็น admin, hr หรือ viewer');
      return { email: email, name: r.name || '', role: role, active: r.active === '0' ? '0' : '1', added_at: r.added_at || nowText_() };
    });
    writeAll_('Users', data);
  } else if (section === 'holidays') {
    data = data.filter(function (r) { return r.date; });
    data.forEach(function (r) {
      r.date = String(r.date).trim();
      var m = r.date.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (m) r.date = m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) throw new Error('วันหยุด: วันที่ "' + r.date + '" ไม่ถูกต้อง ใช้ วว/ดด/ปปปป (ค.ศ.)');
    });
    writeAll_('Holidays', data.sort(function (a, b) { return a.date < b.date ? -1 : 1; }));
  } else if (section === 'welfare') {
    writeAll_('WelfareKinds', data.filter(function (r) { return r.name; }));
  } else if (section === 'levels') {
    writeAll_('SalaryLevels', data.filter(function (r) { return r.level; }));
  } else if (section === 'companies') {
    // The grid has no signature column: keep each company's uploaded signature file.
    var sig = {};
    readTable_('Companies').forEach(function (r) { sig[r.code] = r.signature_file; });
    writeAll_('Companies', data.filter(function (r) { return r.code && r.name; })
      .map(function (r) { r.signature_file = sig[r.code] || ''; return r; }));
  } else throw new Error('unknown section');
  audit_('แก้ตั้งค่า', section);
  return true;
}

/** Upload (dataUrl = 'data:image/png;base64,...') or remove (dataUrl empty) the signature printed on a company's slips. */
function apiSaveSignature(code, dataUrl) {
  requireUser_();
  var co = readTable_('Companies').filter(function (r) { return r.code === String(code); })[0];
  if (!co) throw new Error('ไม่พบบริษัทรหัส ' + code);
  var id = '';
  if (dataUrl) {
    var m = String(dataUrl).match(/^data:(image\/(?:png|jpeg));base64,(.+)$/);
    if (!m) throw new Error('ใช้ไฟล์ PNG หรือ JPG เท่านั้น');
    var bytes = Utilities.base64Decode(m[2]);
    if (bytes.length > SIGNATURE_MAX_BYTES) throw new Error('ไฟล์ใหญ่เกิน 500 KB');
    id = signatureFolder_().createFile(Utilities.newBlob(bytes, m[1], 'signature_' + co.code + (m[1] === 'image/png' ? '.png' : '.jpg'))).getId();
  }
  if (co.signature_file) try { DriveApp.getFileById(co.signature_file).setTrashed(true); } catch (e) { /* already gone */ }
  co.signature_file = id;
  updateObject_('Companies', co);
  audit_(id ? 'อัปโหลดลายเซ็น' : 'ลบลายเซ็น', co.code + ' ' + co.name);
  return true;
}

/** Signature image of a company as a data URL for the settings preview. */
function apiSignature(code) {
  requireUser_();
  var co = readTable_('Companies').filter(function (r) { return r.code === String(code); })[0];
  return co ? signatureDataUrl_(co) : '';
}

/* ------------------------------------------------------------------ contractors: withholding rate per round */

/** Contractors (40(8)) of the period whose rate HR confirms each round, with the default rate and the decision. */
function apiWhtPending(period) {
  requireUser_();
  var ctx = loadContext_({ period: period });
  var out = [];
  ctx.staff.forEach(function (s) {
    if (!isContractor(s) || s.wht_mode === 'always' || s.active === '0' || !inPeriodKind_(s, period)) return;
    var sm = summaryFor_(s, period, ctx);
    if (!sm.days.length) return;
    var dec = ctx.whtDecisions.filter(function (w) { return w.period === period && w.staff_id === s.id; }).pop();
    out.push({ staff_id: s.id, emp_code: s.emp_code || s.scan_id || '', name: s.name, defaultRate: s.wht_rate === '' ? '3' : s.wht_rate,
      payment: money(sm.gross - sm.leaveDeduct), decided: !!dec, rate: dec ? dec.rate : '', tax: dec ? sm.tax : null, note: sm.whtNote });
  });
  return out;
}

/** HR confirms the withholding rate (%; '0' = none) of one contractor for one round. */
function apiWhtDecide(period, staffId, rate) {
  requireUser_();
  assertOpenPeriod_(period);
  rate = String(rate == null ? '' : rate).trim();
  if (rate === '' || isNaN(+rate) || +rate < 0 || +rate > 15) throw new Error('อัตราภาษีไม่ถูกต้อง (0-15%)');
  var s = readTable_('Staff').filter(function (x) { return x.id === String(staffId); })[0];
  if (!s || !isContractor(s)) throw new Error('ไม่ใช่ผู้รับจ้าง 40(8)');
  readTable_('WhtDecisions').filter(function (w) { return w.period === period && w.staff_id === s.id; })
    .reverse().forEach(function (w) { deleteRow_('WhtDecisions', w._row); });
  appendObjects_('WhtDecisions', [{ period: period, staff_id: s.id, rate: String(+rate), by: (currentUser_() || {}).email || '', at: nowText_() }]);
  audit_('ยืนยันภาษีหัก ณ ที่จ่าย', period + ' ' + s.name + ' ' + rate + '%');
  return true;
}
