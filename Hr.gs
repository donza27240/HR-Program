/**
 * Hr.gs — HR modules beyond time and payroll:
 *   requests (leave / welfare) with approval, recruitment, onboarding checklist,
 *   performance reviews (KPI), training records, and the management dashboard.
 */

/* ------------------------------------------------------------------ requests */

/** Shared by the back office and the ESS portal. Returns the new request id. */
function createRequest_(req, by) {
  if (['leave', 'welfare'].indexOf(req.type) < 0) throw new Error('ประเภทคำขอไม่ถูกต้อง');
  if (!req.staff_id) throw new Error('ไม่ระบุพนักงาน');
  if (req.type === 'leave') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(req.date_from || '')) throw new Error('วันที่เริ่มลาไม่ถูกต้อง');
    req.date_to = req.date_to || req.date_from;
    if (req.date_to < req.date_from) throw new Error('วันที่สิ้นสุดต้องไม่ก่อนวันที่เริ่ม');
    if (isoDiff_(req.date_from, req.date_to) > 60) throw new Error('ลาได้ครั้งละไม่เกิน 60 วัน');
    if (!readTable_('LeaveKinds').some(function (k) { return k.name === req.leave_name; })) throw new Error('ไม่พบประเภทการลา');
  } else {
    var amt = parseFloat(String(req.amount).replace(/,/g, ''));
    if (isNaN(amt) || amt <= 0) throw new Error('จำนวนเงินไม่ถูกต้อง');
    req.amount = amt;
    if (!readTable_('WelfareKinds').some(function (k) { return k.name === req.welfare_name; })) throw new Error('ไม่พบประเภทสวัสดิการ');
  }
  var rows = readTable_('Requests');
  var row = {
    id: nextId_(rows), type: req.type, staff_id: String(req.staff_id), date_from: req.date_from || '', date_to: req.date_to || '',
    leave_name: req.leave_name || '', welfare_name: req.welfare_name || '', amount: req.amount || '',
    detail: String(req.detail || '').substr(0, 500), status: 'รออนุมัติ', created_at: nowText_(), created_by: by,
    decided_by: '', decided_at: '', decision_note: '', period: ''
  };
  appendObjects_('Requests', [row]);
  audit_('ยื่นคำขอ', row.type + ' #' + row.id + ' staff ' + row.staff_id + ' โดย ' + by);
  return row.id;
}

function isoDiff_(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }

function isoRange_(a, b) {
  var out = [], d = a;
  while (d <= b) { out.push(d); d = isoAddDays(d, 1); }
  return out;
}

/** Welfare used this year per staff and kind (approved requests only). */
function welfareUsed_(requests, staffId, year) {
  var used = {};
  requests.forEach(function (r) {
    if (r.type === 'welfare' && r.status === 'อนุมัติ' && r.staff_id === String(staffId) && String(r.created_at).substr(0, 4) === String(year)) {
      used[r.welfare_name] = (used[r.welfare_name] || 0) + (+r.amount || 0);
    }
  });
  return used;
}

function apiRequests(status) {
  requireUser_();
  var staff = {};
  readTable_('Staff').forEach(function (s) { staff[s.id] = s; });
  var all = readTable_('Requests');
  var year = todayIso_().substr(0, 4);
  return {
    rows: all.filter(function (r) { return !status || r.status === status; }).reverse().slice(0, 300).map(function (r) {
      r.staff_name = (staff[r.staff_id] || {}).name || r.staff_id;
      if (r.type === 'welfare') r.used_this_year = welfareUsed_(all, r.staff_id, year)[r.welfare_name] || 0;
      return r;
    }),
    welfareKinds: readTable_('WelfareKinds'),
    pending: all.filter(function (r) { return r.status === 'รออนุมัติ'; }).length
  };
}

function apiCreateRequest(req) {
  var me = requireUser_();
  return createRequest_(req, me);
}

/**
 * Approve or reject. Approved leave writes fix_leave on each day (creates the day if missing).
 * Approved welfare becomes a PayItems income in the given pay period.
 */
function apiDecideRequest(id, approve, note, period) {
  var me = requireUser_();
  var req = readTable_('Requests').filter(function (r) { return r.id === String(id); })[0];
  if (!req) throw new Error('ไม่พบคำขอ');
  if (req.status !== 'รออนุมัติ') throw new Error('คำขอนี้ ' + req.status + ' แล้ว');
  if (approve) {
    if (req.type === 'leave') {
      var days = readTable_('Days');
      var byKey = {};
      days.forEach(function (d) { byKey[d.key] = d; });
      var add = [];
      isoRange_(req.date_from, req.date_to).forEach(function (iso) { assertOpenDate_(iso); });
      isoRange_(req.date_from, req.date_to).forEach(function (iso) {
        var key = req.staff_id + '|' + iso;
        var d = byKey[key];
        if (d) {
          if (effectiveDay(d).isOff) return; // no leave on a day off
          d.fix_leave = req.leave_name;
          d.note = (d.note ? d.note + ' ' : '') + 'คำขอ #' + req.id;
          updateObject_('Days', d);
        } else {
          add.push({ key: key, staff_id: req.staff_id, date: iso, day_off: '0', fix_leave: req.leave_name, note: 'คำขอ #' + req.id });
        }
      });
      if (add.length) appendObjects_('Days', add);
    } else {
      var c = config_();
      var who = readTable_('Staff').filter(function (x) { return x.id === String(req.staff_id); })[0];
      req.period = period || periodOfStaff(todayIso_(), who, num_(c, 'cycle_start_day', 26));
      assertOpenPeriod_(req.period);
      var items = readTable_('PayItems');
      appendObjects_('PayItems', [{ id: nextId_(items), period: req.period, staff_id: req.staff_id, kind: 'income',
        label: 'สวัสดิการ: ' + req.welfare_name + (req.detail ? ' (' + req.detail.substr(0, 40) + ')' : ''), amount: req.amount }]);
    }
  }
  req.status = approve ? 'อนุมัติ' : 'ไม่อนุมัติ';
  req.decided_by = me;
  req.decided_at = nowText_();
  req.decision_note = note || '';
  updateObject_('Requests', req);
  audit_(approve ? 'อนุมัติคำขอ' : 'ไม่อนุมัติคำขอ', req.type + ' #' + req.id + ' ' + (note || ''));
  return true;
}

/* ------------------------------------------------------------------ recruitment + onboarding */

var STAGES = ['สมัครใหม่', 'คัดกรอง', 'นัดสัมภาษณ์', 'สัมภาษณ์แล้ว', 'เสนองาน', 'รับเข้าทำงาน', 'ไม่ผ่าน', 'ถอนตัว'];

function apiRecruit() {
  requireUser_();
  return { jobs: readTable_('Jobs').reverse(), candidates: readTable_('Candidates').reverse(), stages: STAGES, companies: readTable_('Companies') };
}

function apiSaveJob(job) {
  requireUser_();
  if (!job.id && !job.title) throw new Error('ต้องมีชื่อตำแหน่ง');
  return saveRow_('Jobs', job, { status: 'เปิดรับ', opened_at: todayIso_() });
}

function apiSaveCandidate(cand) {
  requireUser_();
  if (!cand.id && !cand.name) throw new Error('ต้องมีชื่อผู้สมัคร');
  return saveRow_('Candidates', cand, { stage: 'สมัครใหม่', created_at: nowText_() });
}

/** Insert (no id) or update (id) a row. `defaults` fill empty fields on insert. */
function saveRow_(table, obj, defaults) {
  var rows = readTable_(table);
  if (obj.id) {
    var row = rows.filter(function (r) { return r.id === String(obj.id); })[0];
    if (!row) throw new Error('ไม่พบรายการ');
    TABLES[table].forEach(function (k) { if (k !== 'id' && k in obj) row[k] = obj[k]; });
    updateObject_(table, row);
    return row.id;
  }
  var o = {};
  TABLES[table].forEach(function (k) { o[k] = obj[k] != null && obj[k] !== '' ? obj[k] : ((defaults || {})[k] || ''); });
  o.id = String(nextId_(rows));
  appendObjects_(table, [o]);
  return o.id;
}

/** Hire: create a Staff row from the candidate and start the onboarding checklist. */
function apiHireCandidate(candId, startDate, companyCode) {
  requireUser_();
  var cand = readTable_('Candidates').filter(function (r) { return r.id === String(candId); })[0];
  if (!cand) throw new Error('ไม่พบผู้สมัคร');
  if (cand.staff_id) throw new Error('ผู้สมัครคนนี้รับเข้าแล้ว');
  var job = readTable_('Jobs').filter(function (j) { return j.id === cand.job_id; })[0] || {};
  var staffId = apiSaveStaff({
    name: cand.name, phone: cand.phone, email: cand.email, position: job.title || '', department: job.department || '',
    company_code: companyCode || job.company_code || '', pay_type: 'รายเดือน', sso: '1', active: '1',
    start_date: startDate || '', probation_end: startDate ? isoAddDays(startDate, 119) : ''
  });
  cand.staff_id = staffId;
  cand.stage = 'รับเข้าทำงาน';
  updateObject_('Candidates', cand);
  startOnboarding_(staffId);
  audit_('รับผู้สมัครเข้าทำงาน', cand.name + ' staff ' + staffId);
  return staffId;
}

function startOnboarding_(staffId) {
  var rows = readTable_('Onboarding');
  if (rows.some(function (r) { return r.staff_id === String(staffId); })) return;
  var items = String(config_().onboarding_items || '').split(',').map(function (s) { return s.trim(); }).filter(String);
  var id = nextId_(rows);
  appendObjects_('Onboarding', items.map(function (it) { return { id: id++, staff_id: staffId, item: it, done: '0' }; }));
}

/* ------------------------------------------------------------------ staff profile page */

function apiStaffDetail(staffId) {
  requireUser_();
  function mine(t) { return readTable_(t).filter(function (r) { return r.staff_id === String(staffId); }); }
  var year = todayIso_().substr(0, 4);
  return {
    onboarding: mine('Onboarding'), reviews: mine('Reviews').reverse(), trainings: mine('Trainings').reverse(),
    requests: mine('Requests').reverse().slice(0, 20),
    welfareUsed: welfareUsed_(readTable_('Requests'), staffId, year)
  };
}

function apiStartOnboarding(staffId) { requireUser_(); startOnboarding_(staffId); return true; }

function apiToggleOnboarding(id, done) {
  var me = requireUser_();
  var row = readTable_('Onboarding').filter(function (r) { return r.id === String(id); })[0];
  if (!row) throw new Error('ไม่พบรายการ');
  row.done = done ? '1' : '0';
  row.done_at = done ? nowText_() : '';
  row.by = done ? me : '';
  updateObject_('Onboarding', row);
  return true;
}

/* ------------------------------------------------------------------ performance + training */

/** kpis: [{name, weight, score}] score 0-100. Total = weighted average. */
function scoreReview(kpis, gradeScale) {
  var w = 0, sum = 0;
  kpis.forEach(function (k) { var wt = +k.weight || 0; w += wt; sum += wt * (+k.score || 0); });
  var score = w ? Math.round(sum / w * 100) / 100 : 0;
  var grade = '';
  String(gradeScale || '').split(',').map(function (p) { var a = p.split(':'); return { min: +a[0], g: (a[1] || '').trim() }; })
    .sort(function (a, b) { return b.min - a.min; })
    .some(function (x) { if (score >= x.min) { grade = x.g; return true; } return false; });
  return { score: score, grade: grade };
}

function apiSaveReview(review) {
  var me = requireUser_();
  if (!review.staff_id || !review.round) throw new Error('ระบุพนักงานและรอบประเมิน');
  var kpis = (review.kpis || []).filter(function (k) { return k.name; });
  if (!kpis.length) throw new Error('ใส่ KPI อย่างน้อย 1 ข้อ');
  var r = scoreReview(kpis, config_().grade_scale);
  return saveRow_('Reviews', {
    id: review.id || '', staff_id: review.staff_id, round: review.round, kpi_json: JSON.stringify(kpis), score: r.score,
    grade: r.grade, reviewer: review.reviewer || me, comment: review.comment || '', created_at: nowText_()
  });
}

function apiSaveTraining(t) {
  requireUser_();
  if (!t.staff_id || !t.course) throw new Error('ระบุพนักงานและหลักสูตร');
  return saveRow_('Trainings', t);
}

function apiDeleteRow(table, id) {
  requireUser_();
  if (['Reviews', 'Trainings', 'Jobs', 'Candidates'].indexOf(table) < 0) throw new Error('ลบตารางนี้ไม่ได้');
  var row = readTable_(table).filter(function (r) { return r.id === String(id); })[0];
  if (row) { deleteRow_(table, row._row); audit_('ลบ ' + table, id); }
  return true;
}

/* ------------------------------------------------------------------ dashboard */

function roundCosts_(costs) {
  Object.keys(costs).forEach(function (k) {
    var o = costs[k];
    Object.keys(o).forEach(function (f) { if (typeof o[f] === 'number') o[f] = money(o[f]); });
  });
  return costs;
}

function apiDashboard(period) {
  requireUser_();
  var ctx = loadContext_({ period: period });
  var year = period.substr(0, 4);
  var active = ctx.staff.filter(function (s) { return s.active !== '0'; });
  var byCompany = {}, totals = { gross: 0, net: 0, sso: 0, otMin: 0, lateCount: 0, leaveDays: 0, noData: 0, ready: 0 };
  // Company cost of the period. 'ALL' = every company; other keys = company code ('' = no company).
  var COST_KEYS = ['headcount', 'salaryPay', 'otPay', 'otherPay', 'wages', 'sso', 'ssoEmployer', 'ewf', 'ewfEmployer', 'pvd', 'pvdEmployer',
    'tax', 'net', 'employerCost', 'ewfStaff', 'pvdStaff'];
  var costs = {};
  function costOf(key, name) {
    if (!costs[key]) {
      costs[key] = { name: name };
      COST_KEYS.forEach(function (k) { costs[key][k] = 0; });
    }
    return costs[key];
  }
  costOf('ALL', 'ทุกบริษัท');
  ctx.companies.forEach(function (c) {
    var o = costOf(c.code, c.name);
    o.ewfApplies = ewfApplies_(c.code, period, ctx);
    o.staffInPeriod = companyHeadcount_(c.code, period, ctx);
  });
  costs.ALL.ewfApplies = ctx.companies.some(function (c) { return costs[c.code].ewfApplies; });
  var counted = 0;
  active.forEach(function (s) {
    var comp = (ctx.companies.filter(function (c) { return c.code === s.company_code; })[0] || {}).name || 'ยังไม่ระบุบริษัท';
    // A month also counts weekly staff by the weeks paid in it; a week counts weekly staff only.
    var sms = staffSummaries_(s, period, ctx);
    if (!sms.length) return;
    counted++;
    [costs.ALL, costOf(s.company_code || '', comp)].forEach(function (o) { o.headcount++; });
    var b = byCompany[comp] = byCompany[comp] || { headcount: 0, gross: 0, net: 0, otMin: 0 };
    b.headcount++;
    if (sms.every(function (sm) { return sm.status === 'พร้อม'; })) totals.ready++;
    sms.forEach(function (sm) {
    [costs.ALL, costOf(s.company_code || '', comp)].forEach(function (o) {
      o.salaryPay += sm.salaryPay; o.otPay += sm.otPay; o.otherPay += sm.wages - sm.salaryPay - sm.otPay; o.wages += sm.wages;
      o.sso += sm.sso; o.ssoEmployer += sm.ssoEmployer; o.ewf += sm.ewf; o.ewfEmployer += sm.ewfEmployer;
      o.pvd += sm.pvd; o.pvdEmployer += sm.pvdEmployer; o.tax += sm.tax; o.net += sm.net; o.employerCost += sm.employerCost;
      if (sm.ewf) o.ewfStaff++;
      if (sm.pvd) o.pvdStaff++;
    });
    b.gross += sm.gross; b.net += sm.net; b.otMin += sm.otMin + sm.manualOtMin + sm.holidayOtMin;
    totals.gross += sm.gross; totals.net += sm.net; totals.sso += sm.sso; totals.otMin += sm.otMin + sm.manualOtMin + sm.holidayOtMin;
    totals.lateCount += sm.lateCount; totals.leaveDays += sm.leavePaid + sm.leaveUnpaid; totals.noData += sm.noData;
    });
  });
  var hires = ctx.staff.filter(function (s) { return s.start_date && s.start_date.substr(0, 4) === year; }).length;
  var leavers = ctx.staff.filter(function (s) { return s.end_date && s.end_date.substr(0, 4) === year; }).length;
  var today = ctx.today, soon = isoAddDays(today, 30);
  var probation = active.filter(function (s) { return s.probation_end && s.probation_end >= today && s.probation_end <= soon; })
    .map(function (s) { return { name: s.name, date: s.probation_end }; });
  var contracts = active.filter(function (s) { return s.end_date && s.end_date >= today && s.end_date <= soon; })
    .map(function (s) { return { name: s.name, date: s.end_date }; });
  var birthdays = active.filter(function (s) { return s.birth_date && s.birth_date.substr(5, 2) === today.substr(5, 2); })
    .map(function (s) { return { name: s.name, date: s.birth_date.substr(5) }; });
  var stages = {};
  readTable_('Candidates').forEach(function (c) { stages[c.stage] = (stages[c.stage] || 0) + 1; });
  return {
    period: period, headcount: counted, byCompany: byCompany, totals: totals, costs: roundCosts_(costs),
    ewf: { start: ctx.c.ewf_start_period, min: num_(ctx.c, 'ewf_min_staff', 10), rate: ctx.c.ewf_rate, employerRate: ctx.c.ewf_employer_rate },
    hires: hires, leavers: leavers, turnoverPct: active.length ? Math.round(leavers / active.length * 1000) / 10 : 0,
    pendingRequests: readTable_('Requests').filter(function (r) { return r.status === 'รออนุมัติ'; }).length,
    probation: probation, contracts: contracts, birthdays: birthdays, candidateStages: stages, today: todayStatus_(ctx, active),
    openJobs: readTable_('Jobs').filter(function (j) { return j.status === 'เปิดรับ'; }).length
  };
}

/**
 * Today for the dashboard, from data that changes as soon as HR or staff save it (not from scans):
 * list: one row per active staff, state work (shift label in detail), leave (leave name) or off;
 * pending: leave requests waiting for approval that cover today; days: holidays and events of today.
 */
function todayStatus_(ctx, active) {
  var today = ctx.today, rows = {};
  readDays_(today, today).forEach(function (d) { rows[d.staff_id] = d; });
  var byId = {}, list = [];
  active.forEach(function (s) {
    if ((s.start_date && today < s.start_date) || (s.end_date && today > s.end_date)) return;
    byId[s.id] = s;
    var hol = ctx.holidays.filter(function (h) { return h.date === today && (!h.company_code || h.company_code === s.company_code); })[0];
    var row = rows[s.id] || { key: s.id + '|' + today, staff_id: String(s.id), date: today, day_off: '0', virtual: true };
    var e = effectiveDay(row), state, detail = '';
    if (e.leave) { state = 'leave'; detail = e.leave; }
    else if (e.isOff || hol) { state = 'off'; detail = hol ? hol.name || 'วันหยุดนักขัตฤกษ์' : ''; }
    else {
      state = 'work';
      detail = row.plan_shift && row.plan_shift !== 'OFF' ? row.plan_shift : e.shiftIn != null ? minToHHMM(e.shiftIn) + '-' + minToHHMM(e.shiftOut) : 'ไม่ระบุกะ';
    }
    list.push({ name: s.name, company_code: s.company_code || '', state: state, detail: detail });
  });
  var pending = readTable_('Requests').filter(function (r) {
    return r.type === 'leave' && r.status === 'รออนุมัติ' && byId[r.staff_id] && r.date_from <= today && (r.date_to || r.date_from) >= today;
  }).map(function (r) { var s = byId[r.staff_id]; return { name: s.name, company_code: s.company_code || '', leave: r.leave_name }; });
  return { date: today, list: list, pending: pending, days: companyDays_([today], '')[today] };
}

/** Company cost of the 6 periods up to `period`, per company ('ALL' = every company): [{period, costs: {key: {wages, employerCost, net}}}]. */
function apiCostTrend(period) {
  requireUser_();
  var week = isWeekPeriod(period);
  if (!week && !/^\d{4}-\d{2}$/.test(String(period))) throw new Error('รอบไม่ถูกต้อง');
  var periods = [];
  for (var i = 5; i >= 0; i--) {
    if (week) { periods.push(addDaysIso_(period, -7 * i)); continue; }
    var m = +period.substr(0, 4) * 12 + (+period.substr(5, 2) - 1) - i;
    periods.push(Math.floor(m / 12) + '-' + pad2(m % 12 + 1));
  }
  var startDay = num_(config_(), 'cycle_start_day', 26);
  // Read days from the first week paid in the first month (weekly social security adds up over a month) to the last day shown.
  var first = week ? weeksPaidIn(payDate(periods[0]).substr(0, 7))[0] : [periodRange(periods[0], startDay).start].concat(weeksPaidIn(periods[0])).sort()[0];
  var lastWeeks = week ? [] : weeksPaidIn(period);
  var to = periodRange(period, startDay).end;
  if (lastWeeks.length && addDaysIso_(lastWeeks[lastWeeks.length - 1], 6) > to) to = addDaysIso_(lastWeeks[lastWeeks.length - 1], 6);
  var ctx = loadContext_({ from: first, to: to });
  return periods.map(function (p) {
    var r = periodRange(p, startDay), costs = {};
    ctx.staff.forEach(function (s) {
      // Staff employed during the period: active now, or left on/after its first day.
      if (s.active === '0' && !(s.end_date && s.end_date >= r.start)) return;
      if ((s.start_date && s.start_date > r.end) || (s.end_date && s.end_date < r.start)) return;
      staffSummaries_(s, p, ctx).forEach(function (sm) {
        ['ALL', s.company_code || ''].forEach(function (k) {
          var o = costs[k] = costs[k] || { wages: 0, employerCost: 0, net: 0 };
          o.wages += sm.wages; o.employerCost += sm.employerCost; o.net += sm.net;
        });
      });
    });
    for (var k in costs) for (var f in costs[k]) costs[k][f] = money(costs[k][f]);
    return { period: p, costs: costs };
  });
}

/* ------------------------------------------------------------------ company calendar */

/** Dates (ISO) of a calendar month 'yyyy-mm'. */
function monthDates_(month) {
  if (!/^\d{4}-\d{2}$/.test(String(month))) throw new Error('เดือนไม่ถูกต้อง');
  var y = +month.substr(0, 4), m = +month.substr(5, 2);
  var last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  var out = [];
  for (var d = 1; d <= last; d++) out.push(month + '-' + pad2(d));
  return out;
}

/** Holidays and events of a company ('' = every company) on the given dates: {date: {holidays: [], events: []}}. */
function companyDays_(dates, companyCode) {
  var out = {};
  dates.forEach(function (d) { out[d] = { holidays: [], events: [] }; });
  function forCompany(code) { return !code || !companyCode || code === companyCode; }
  readTable_('Holidays').forEach(function (h) {
    if (out[h.date] && forCompany(h.company_code)) out[h.date].holidays.push(h.name || 'วันหยุดนักขัตฤกษ์');
  });
  readTable_('Events').forEach(function (e) {
    if (!forCompany(e.company_code)) return;
    var end = e.end_date && e.end_date > e.date ? e.end_date : e.date;
    dates.forEach(function (d) {
      if (d >= e.date && d <= end) out[d].events.push({ id: e.id, title: e.title, note: e.note, company_code: e.company_code, date: e.date, end_date: e.end_date });
    });
  });
  return out;
}

/**
 * HR calendar of one month: holidays, company events, who is on leave, birthdays and who works which shift.
 * companyCode '' = every company.
 */
function apiCalendar(month, companyCode) {
  requireUser_();
  var dates = monthDates_(month);
  var days = companyDays_(dates, companyCode);
  var staff = readTable_('Staff').filter(function (s) { return s.active !== '0' && (!companyCode || s.company_code === companyCode); });
  var byId = {};
  staff.forEach(function (s) { byId[s.id] = s; });
  dates.forEach(function (d) { days[d].leave = []; days[d].birthdays = []; days[d].shifts = {}; });
  readDays_(dates[0], dates[dates.length - 1]).forEach(function (row) {
    var s = byId[row.staff_id];
    if (!s || !days[row.date]) return;
    var e = effectiveDay(row);
    var cell = days[row.date];
    if (e.leave) cell.leave.push({ name: s.name, leave: e.leave });
    else if (!e.isOff && e.shiftIn != null) {
      var label = row.plan_shift && row.plan_shift !== 'OFF' ? row.plan_shift : minToHHMM(e.shiftIn) + '-' + minToHHMM(e.shiftOut);
      (cell.shifts[label] = cell.shifts[label] || []).push(s.name);
    }
  });
  staff.forEach(function (s) {
    if (!s.birth_date) return;
    var d = month + '-' + s.birth_date.substr(8, 2);
    if (s.birth_date.substr(5, 2) === month.substr(5, 2) && days[d]) days[d].birthdays.push(s.name);
  });
  return { month: month, dates: dates, days: days, companies: readTable_('Companies') };
}

/** Add or edit a company event. ev: {id?, date, end_date, title, company_code, note} */
function apiSaveEvent(ev) {
  var me = requireUser_();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ev.date || ''))) throw new Error('วันที่ไม่ถูกต้อง');
  if (ev.end_date && (!/^\d{4}-\d{2}-\d{2}$/.test(ev.end_date) || ev.end_date < ev.date)) throw new Error('วันสิ้นสุดต้องไม่ก่อนวันเริ่ม');
  if (!String(ev.title || '').trim()) throw new Error('ต้องมีชื่อกิจกรรม');
  var id = saveRow_('Events', ev, { created_by: me, created_at: nowText_() });
  audit_('บันทึกกิจกรรมปฏิทิน', ev.date + ' ' + ev.title);
  return id;
}

function apiDeleteEvent(id) {
  requireUser_();
  var row = readTable_('Events').filter(function (r) { return r.id === String(id); })[0];
  if (row) { deleteRow_('Events', row._row); audit_('ลบกิจกรรมปฏิทิน', row.date + ' ' + row.title); }
  return true;
}

/* ------------------------------------------------------------------ diligence / performance review */

/** Diligence and performance items of a monthly period: per person what the rules give and HR's decision. */
function apiBonusReview(period) {
  requireUser_();
  if (isWeekPeriod(period)) return { period: period, weekly: true, rows: [], companies: [] };
  var ctx = loadContext_({ period: period });
  var ids = {};
  ctx.allowances.forEach(function (a) { if (a.kind === 'diligence' || a.kind === 'performance') ids[a.staff_id] = 1; });
  var rows = [];
  ctx.staff.forEach(function (s) {
    if (!ids[s.id] || !inPeriodKind_(s, period)) return;
    var sm = summaryFor_(s, period, ctx);
    if (!sm.days.length) return;
    (sm.allowReview || []).forEach(function (r) {
      r.staff_id = s.id; r.emp_code = s.emp_code || s.scan_id || ''; r.staff_name = s.name; r.company = s.company_code;
      rows.push(r);
    });
  });
  var companies = ctx.companies.map(function (c) {
    var sc = ctx.audits.filter(function (x) { return x.period === period && x.company_code === c.code; }).pop();
    return { code: c.code, name: c.name, passScore: c.audit_pass_score, score: sc ? sc.score : '', note: sc ? sc.note : '' };
  });
  return { period: period, locked: !!lockedMap_()[period], rows: rows, companies: companies };
}

/**
 * HR decision on one person's item: 'อนุมัติ' (diligence), 'งดจ่าย' (diligence or performance) or '' (clear).
 * The step and amount are taken from the current data, not from the page.
 */
function apiBonusDecide(period, staffId, allowanceId, status, note) {
  requireUser_();
  assertOpenPeriod_(period);
  if (['อนุมัติ', 'งดจ่าย', ''].indexOf(status) < 0) throw new Error('สถานะไม่ถูกต้อง');
  if (status === 'งดจ่าย' && !String(note || '').trim()) throw new Error('ใส่เหตุผลที่งดจ่าย');
  var ctx = loadContext_({ period: period });
  var s = ctx.staffById[staffId];
  if (!s) throw new Error('ไม่พบพนักงาน');
  var log = readTable_('BonusLog');
  log.filter(function (b) { return b.period === period && b.staff_id === String(staffId) && b.allowance_id === String(allowanceId); })
    .reverse().forEach(function (b) { deleteRow_('BonusLog', b._row); });
  ctx.bonusLog = ctx.bonusLog.filter(function (b) { return !(b.period === period && b.staff_id === String(staffId) && b.allowance_id === String(allowanceId)); });
  var r = (summaryFor_(s, period, ctx).allowReview || []).filter(function (x) { return x.id === String(allowanceId); })[0];
  if (!r) throw new Error('ไม่พบรายการเงินพิเศษนี้');
  if (status === 'อนุมัติ' && (r.kind !== 'diligence' || !r.step)) throw new Error(r.name + ' ของ ' + s.name + ' ไม่ผ่านเงื่อนไข อนุมัติไม่ได้');
  if (status) {
    appendObjects_('BonusLog', [{ id: nextId_(log), period: period, staff_id: s.id, allowance_id: r.id, kind: r.kind, step: r.step || '',
      amount: r.amount, status: status, note: note || '', by: (currentUser_() || {}).email || '', at: nowText_() }]);
  }
  audit_('เงินพิเศษ ' + (status || 'ล้างการตัดสิน'), period + ' ' + s.name + ' ' + r.name + ' ' + (r.amount || '') + (note ? ' (' + note + ')' : ''));
  return true;
}

/** Approve every diligence item that passed and has no decision yet. */
function apiBonusApproveAll(period) {
  requireUser_();
  var n = 0;
  apiBonusReview(period).rows.forEach(function (r) {
    if (r.kind === 'diligence' && r.step && r.status === 'รอตรวจ') { apiBonusDecide(period, r.staff_id, r.id, 'อนุมัติ', ''); n++; }
  });
  return n;
}

/** Audit score of a company for a monthly period ('' clears it). */
function apiSaveAuditScore(period, companyCode, score, note) {
  requireUser_();
  assertOpenPeriod_(period);
  score = String(score == null ? '' : score).trim();
  if (score !== '' && isNaN(+score)) throw new Error('คะแนนไม่ถูกต้อง');
  var rows = readTable_('AuditScores').filter(function (x) { return x.period === period && x.company_code === String(companyCode); });
  rows.reverse().forEach(function (x) { deleteRow_('AuditScores', x._row); });
  if (score !== '') appendObjects_('AuditScores', [{ period: period, company_code: String(companyCode), score: score, note: note || '', by: (currentUser_() || {}).email || '', at: nowText_() }]);
  audit_('คะแนน audit', period + ' บริษัท ' + companyCode + ' = ' + (score || '-'));
  return true;
}

/* ------------------------------------------------------------------ extra cost: work on days off, OT, extra pay */

/**
 * Per person over pay months `from`..`to` (quarter, year...): days worked beyond the agreed days off, the pay for
 * work on days off, OT pay and each kind of extra pay (StaffAllowances name), with company totals.
 * Days off: from the roster (OFF) or the day-off status of the time file when the round has them; otherwise worked days are
 * compared with work_days_week (expected = days employed x days per week / 7). Without either the round is
 * not counted ("ต้องตั้งวันทำงาน/สัปดาห์").
 */
function apiExtraCostReport(from, to, companyCode) {
  requireUser_();
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) throw new Error('ช่วงเดือนไม่ถูกต้อง');
  var months = [];
  for (var m = from; m <= to; m = nextMonth_(m)) months.push(m);
  if (months.length > 24) throw new Error('เลือกได้ไม่เกิน 24 เดือน');
  var people = {}, cats = {}, companies = {};
  months.forEach(function (month) {
    var ctx = loadContext_({ period: month });
    ctx.staff.forEach(function (s) {
      if (companyCode && s.company_code !== companyCode) return;
      staffSummaries_(s, month, ctx).forEach(function (sm) {
        if (!sm.days.length) return;
        var p = people[s.id] || (people[s.id] = { staff_id: s.id, emp_code: s.emp_code || s.scan_id || '', name: s.name, company: s.company_code,
          workDaysWeek: s.work_days_week || '', worked: 0, expected: 0, extraDays: 0, holidayPay: 0, estimate: 0, otPay: 0, extra: {}, rounds: 0, noBasis: 0, methods: {} });
        p.rounds++;
        var worked = sm.scanned + sm.holidayWork + sm.publicHolidayWork;
        // Days off known from the roster (OFF / shifts) or from the day-off status of the time file.
        var roster = sm.days.some(function (d) { return d.plan_shift || d.isOff; });
        var hol = 0;
        // Pay for work on days off and public holidays (holiday OT is in otPay).
        sm.incomes.forEach(function (x) { if (/^ทำงานวันหยุด|^ทำงานวันนักขัตฤกษ์/.test(x[0])) hol += x[1]; });
        p.worked += worked;
        if (roster) {
          p.methods['ตามกะ / วันหยุด'] = 1;
          p.extraDays += sm.holidayWork + sm.publicHolidayWork;
          p.expected += worked - sm.holidayWork - sm.publicHolidayWork;
        } else if (+s.work_days_week > 0) {
          p.methods['ตามวัน/สัปดาห์'] = 1;
          var exp = Math.round(sm.employedDays * +s.work_days_week / 7);
          var over = Math.max(0, worked - exp);
          p.expected += exp; p.extraDays += over;
          // Pay the slip did not include (no roster = the system does not know which days were days off).
          var unpaid = Math.max(0, over - sm.holidayWork - sm.publicHolidayWork);
          p.estimate += unpaid * (sm.dayRate || 0);
        } else p.noBasis++;
        p.holidayPay += hol;
        p.otPay += sm.otPay || 0;
        (sm.allowLines || []).forEach(function (x) {
          var k = String(x[0]).split(' (')[0];
          cats[k] = 1; p.extra[k] = (p.extra[k] || 0) + x[1];
        });
      });
    });
  });
  var catList = Object.keys(cats).sort();
  var rows = Object.keys(people).map(function (k) {
    var p = people[k], extraTotal = 0;
    catList.forEach(function (c) { p.extra[c] = money(p.extra[c] || 0); extraTotal += p.extra[c]; });
    var r = { staff_id: p.staff_id, emp_code: p.emp_code, name: p.name, company: p.company, workDaysWeek: p.workDaysWeek,
      method: Object.keys(p.methods).join(', ') || '-', noBasis: p.noBasis, rounds: p.rounds,
      worked: p.worked, expected: p.expected, extraDays: p.extraDays, holidayPay: money(p.holidayPay), estimate: money(p.estimate),
      otPay: money(p.otPay), extra: p.extra, extraTotal: money(extraTotal) };
    r.total = money(r.holidayPay + r.otPay + r.extraTotal);
    var co = companies[p.company] || (companies[p.company] = { code: p.company, people: 0, extraDays: 0, holidayPay: 0, estimate: 0, otPay: 0, extra: {}, extraTotal: 0, total: 0 });
    co.people++; co.extraDays += r.extraDays; co.holidayPay += r.holidayPay; co.estimate += r.estimate; co.otPay += r.otPay; co.extraTotal += r.extraTotal; co.total += r.total;
    catList.forEach(function (c) { co.extra[c] = (co.extra[c] || 0) + r.extra[c]; });
    return r;
  }).filter(function (r) { return r.extraDays || r.total || r.noBasis; })
    .sort(function (a, b) { return b.extraDays - a.extraDays || b.total - a.total; });
  var coList = Object.keys(companies).sort().map(function (k) {
    var c = companies[k];
    ['holidayPay', 'estimate', 'otPay', 'extraTotal', 'total'].forEach(function (f) { c[f] = money(c[f]); });
    catList.forEach(function (x) { c.extra[x] = money(c.extra[x]); });
    c.name = k ? (companyOf_(k) || {}).name || k : 'ยังไม่ระบุบริษัท';
    return c;
  });
  return { from: from, to: to, months: months.length, categories: catList, rows: rows, companies: coList };
}

function nextMonth_(m) {
  var y = +m.substr(0, 4), n = +m.substr(5, 2) + 1;
  if (n > 12) { y++; n = 1; }
  return y + '-' + ('0' + n).slice(-2);
}

/* ------------------------------------------------------------------ self registration of new staff */

// Fields a new staff member fills in. Pay, welfare and codes are set by HR when approving.
var REG_FIELDS = ['name', 'nickname', 'id_card', 'birth_date', 'phone', 'email', 'address', 'emergency_contact', 'bank_code', 'bank_account'];
var REG_DAYS = 14;

function regHash_(token) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(token)).map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

/** HR: a one-person link, valid REG_DAYS days, for one submission. */
function apiCreateRegLink(note) {
  requireUser_();
  var token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').substr(0, 8);
  var rows = readTable_('Registrations');
  var exp = new Date(Date.now() + REG_DAYS * 86400000);
  var url = '';
  try { url = ScriptApp.getService().getUrl() || ''; } catch (e) { url = ''; }
  url += '?reg=' + token;
  appendObjects_('Registrations', [{ id: nextId_(rows), token_hash: regHash_(token), note: String(note || '').substr(0, 100), created_at: nowText_(),
    created_by: (currentUser_() || {}).email || '', expires_at: Utilities.formatDate(exp, Session.getScriptTimeZone(), 'yyyy-MM-dd'), status: 'รอกรอก', link: url }]);
  audit_('สร้างลิงก์กรอกข้อมูลพนักงานใหม่', note || '');
  return { url: url, expires: Utilities.formatDate(exp, Session.getScriptTimeZone(), 'yyyy-MM-dd') };
}

/** HR: registrations, newest first (data only for submitted ones). */
function apiRegistrations() {
  requireUser_();
  return readTable_('Registrations').map(function (r) {
    var d = {};
    try { d = JSON.parse(r.data_json || '{}'); } catch (e) { d = {}; }
    return { id: r.id, note: r.note, created_at: r.created_at, expires_at: r.expires_at, status: r.status, submitted_at: r.submitted_at,
      data: d, staff_id: r.staff_id, link: r.status === 'รอกรอก' ? r.link : '', expired: r.status === 'รอกรอก' && r.expires_at < todayIso_() };
  }).reverse();
}

/** HR: reject, or cancel an unused link. */
function apiRejectRegistration(id) {
  requireUser_();
  var r = readTable_('Registrations').filter(function (x) { return x.id === String(id); })[0];
  if (!r) throw new Error('ไม่พบรายการ');
  if (r.status === 'อนุมัติ') throw new Error('อนุมัติไปแล้ว');
  r.status = 'ปฏิเสธ'; r.decided_by = (currentUser_() || {}).email || ''; r.decided_at = nowText_();
  updateObject_('Registrations', r);
  audit_('ปฏิเสธข้อมูลพนักงานใหม่', r.id + ' ' + r.note);
  return true;
}

/** Called by apiSaveStaff when HR saves a new staff member made from a registration. */
function markRegistrationApproved_(regId, staffId) {
  var r = readTable_('Registrations').filter(function (x) { return x.id === String(regId); })[0];
  if (!r || r.status !== 'รอตรวจ') return;
  r.status = 'อนุมัติ'; r.staff_id = String(staffId); r.decided_by = (currentUser_() || {}).email || ''; r.decided_at = nowText_();
  updateObject_('Registrations', r);
}

function regRow_(token) {
  var h = regHash_(String(token || ''));
  var r = readTable_('Registrations').filter(function (x) { return x.token_hash === h; })[0];
  if (!r || !token) throw new Error('ลิงก์ไม่ถูกต้อง กรุณาติดต่อฝ่ายบุคคล');
  if (r.status !== 'รอกรอก') throw new Error(r.status === 'รอตรวจ' || r.status === 'อนุมัติ' ? 'ส่งข้อมูลแล้ว ฝ่ายบุคคลกำลังตรวจสอบ' : 'ลิงก์นี้ถูกยกเลิกแล้ว กรุณาติดต่อฝ่ายบุคคล');
  if (r.expires_at < todayIso_()) throw new Error('ลิงก์หมดอายุ กรุณาขอลิงก์ใหม่จากฝ่ายบุคคล');
  return r;
}

/** Public (registration page, no login): check the link and give the bank list. */
function regInfo(token) {
  var r = regRow_(token);
  var co = readTable_('Companies')[0] || {};
  return { banks: BANKS, note: r.note, expires: r.expires_at, company: co.name || '' };
}

/** Public: save the form once. Only REG_FIELDS are kept; everything is checked here. */
function regSubmit(token, data) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var r = regRow_(token);
    data = data || {};
    var d = {};
    REG_FIELDS.forEach(function (k) { d[k] = String(data[k] == null ? '' : data[k]).trim().substr(0, k === 'address' ? 300 : 100); });
    d.id_card = d.id_card.replace(/\D/g, '');
    d.bank_account = d.bank_account.replace(/[^0-9]/g, '');
    if (!d.name || d.name.split(/\s+/).length < 2) throw new Error('กรอกชื่อและนามสกุล');
    if (!/^\d{13}$/.test(d.id_card) || !thaiIdOk_(d.id_card)) throw new Error('เลขบัตรประชาชนไม่ถูกต้อง');
    if (d.birth_date && !/^\d{4}-\d{2}-\d{2}$/.test(d.birth_date)) throw new Error('วันเกิดไม่ถูกต้อง');
    if (!/^0\d{8,9}$/.test(d.phone.replace(/\D/g, ''))) throw new Error('เบอร์โทรไม่ถูกต้อง');
    if (d.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) throw new Error('อีเมลไม่ถูกต้อง');
    if (!d.address) throw new Error('กรอกที่อยู่');
    if (d.bank_code && !BANKS.some(function (b) { return b[0] === d.bank_code; })) throw new Error('เลือกธนาคารจากรายการ');
    if (d.bank_code && d.bank_account.length < 10) throw new Error('เลขบัญชีต้องมีอย่างน้อย 10 หลัก');
    r.data_json = JSON.stringify(d); r.status = 'รอตรวจ'; r.submitted_at = nowText_();
    updateObject_('Registrations', r);
    audit_('พนักงานใหม่ส่งข้อมูล', r.id + ' ' + d.name);
    return true;
  } finally { lock.releaseLock(); }
}

/** Thai national ID check digit. */
function thaiIdOk_(id) {
  var sum = 0;
  for (var i = 0; i < 12; i++) sum += +id.charAt(i) * (13 - i);
  return (11 - sum % 11) % 10 === +id.charAt(12);
}
