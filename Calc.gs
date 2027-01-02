/**
 * Calc.gs — time and pay rules (Setting.md). Pure functions: no sheet access, so they are unit-tested in Node.
 * All settings come from the Config tab (object `c`), so HR can change the numbers without code changes.
 */

/* ------------------------------------------------------------------ periods */

/*
 * Two kinds of pay period:
 *   monthly 'yyyy-mm'    = cycle_start_day of the month before to the day before it in this month (label = pay month)
 *   weekly  'yyyy-mm-dd' = the Monday of a Monday-Sunday week, paid the Tuesday after (staff with pay_type รายวีค)
 */
var WEEKLY_PAY = 'รายวีค';
function isWeekPeriod(period) { return /^\d{4}-\d{2}-\d{2}$/.test(String(period)); }
function isWeeklyStaff(staff) { return !!staff && staff.pay_type === WEEKLY_PAY; }
/** Paid by the day: daily and weekly staff. */
function isDailyPaid(staff) { return staff.pay_type === 'รายวัน' || staff.pay_type === WEEKLY_PAY; }
/** Monday of the week of a date. */
function weekOf(iso) {
  var wd = new Date(iso + 'T00:00:00Z').getUTCDay(); // 0 = Sunday
  return addDaysIso_(iso, wd === 0 ? -6 : 1 - wd);
}
/** Period a date belongs to for this staff member. */
function periodOfStaff(iso, staff, startDay) { return isWeeklyStaff(staff) ? weekOf(iso) : periodOf(iso, startDay); }
/** Weekly periods paid in a pay month 'yyyy-mm' (pay day = Monday + 8 days). */
function weeksPaidIn(month) {
  var first = weekOf(addDaysIso_(month + '-01', -8)), out = [];
  for (var w = first; addDaysIso_(w, 8).substr(0, 7) <= month; w = addDaysIso_(w, 7)) {
    if (addDaysIso_(w, 8).substr(0, 7) === month) out.push(w);
  }
  return out;
}

/** '2026-11' -> {start: '2026-10-26', end: '2026-11-25'}. The label is the pay month. A week -> Monday to Sunday. */
function periodRange(period, startDay) {
  if (isWeekPeriod(period)) return { start: period, end: addDaysIso_(period, 6) };
  startDay = startDay || 26;
  var y = +period.substr(0, 4), m = +period.substr(5, 2);
  var start = new Date(Date.UTC(y, m - 2, startDay));
  var end = new Date(Date.UTC(y, m - 1, startDay) - 86400000);
  return { start: isoOf_(start), end: isoOf_(end) };
}

function periodOf(iso, startDay) {
  startDay = startDay || 26;
  var y = +iso.substr(0, 4), m = +iso.substr(5, 2), d = +iso.substr(8, 2);
  if (d >= startDay) { m++; if (m > 12) { m = 1; y++; } }
  return y + '-' + pad2(m);
}

function payDate(period, setting) {
  if (isWeekPeriod(period)) return addDaysIso_(period, 8); // Tuesday after the week
  var y = +period.substr(0, 4), m = +period.substr(5, 2);
  var last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  var day = /^\d+$/.test(String(setting || '').trim()) ? Math.min(+setting, last) : last;
  return y + '-' + pad2(m) + '-' + pad2(day);
}

function isoOf_(d) { return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()); }
function pad2(n) { return (n < 10 ? '0' : '') + n; }

function hhmm(m) {
  if (m === null || m === undefined || m === '') return '';
  m = Math.round(m);
  return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60);
}

function minOf(v) { return v === '' || v === null || v === undefined ? null : parseTimeToMin(v); }
function flag(v) { return v === true || v === '1' || v === 1 || String(v).toUpperCase() === 'TRUE'; }

/* ------------------------------------------------------------------ one day */

/** Scanner values merged with manual fixes. Manual fixes win. fix_leave 'NONE' clears the scanner leave. */
function effectiveDay(day) {
  var d = {};
  for (var k in day) d[k] = day[k];
  d.inMin = timeOf_(day.fix_in, day.scan_in);
  d.outMin = timeOf_(day.fix_out, day.scan_out);
  d.leave = day.fix_leave === 'NONE' ? '' : (day.fix_leave || day.scan_leave || '');
  // Priority for day off and shift: manual fix > planned roster > scanner file.
  var plan = day.plan_shift || '';
  if (day.fix_day_off !== '' && day.fix_day_off != null) d.isOff = flag(day.fix_day_off);
  else if (plan === 'OFF') d.isOff = true;
  else if (plan) d.isOff = false;
  else d.isOff = flag(day.day_off);
  var usePlan = plan && plan !== 'OFF' && day.plan_in;
  d.shiftIn = usePlan ? minOf(day.plan_in) : minOf(day.shift_in);
  d.shiftOut = usePlan ? minOf(day.plan_out) : minOf(day.shift_out);
  if (plan === 'OFF' && d.shiftIn == null) { d.shiftIn = minOf(day.shift_in); d.shiftOut = minOf(day.shift_out); }
  return d;
}

/** fix 'NONE' = time deleted by HR, fix 'HH:MM' = time entered by HR, empty = scanner value. */
function timeOf_(fix, scan) {
  if (fix === 'NONE') return null;
  if (fix !== '' && fix != null) return minOf(fix);
  return minOf(scan);
}

/** rules sorted by from_min. Pick the last rule whose from_min <= diff (like MATCH(..., 1)). */
function arrivalLabel(diff, rules) {
  var pick = null;
  rules.forEach(function (r) { if (+r.from_min <= diff) pick = r; });
  return pick ? { label: pick.label, group: pick.group } : { label: '', group: '' };
}

/** holidayName: name of the public holiday on this date for the staff member's company ('' = none). */
function calcDay(day, c, rules, today, holidayName) {
  var d = effectiveDay(day);
  d.publicHoliday = holidayName || '';
  var brk = num_(c, 'break_min', 60), minNet = num_(c, 'min_net_min', 480), thr = num_(c, 'ot_min_threshold', 30);
  var brkAfter = num_(c, 'ot_break_after', 120), otBrk = num_(c, 'ot_break_min', 20);
  var otStep = Math.max(1, num_(c, 'ot_round_min', 15));
  d.workedMin = null; d.netMin = null; d.hoursStatus = ''; d.arrival = ''; d.arrivalGroup = '';
  d.lateMin = 0; d.earlyMin = 0; d.overEndMin = 0; d.otAfterLate = 0; d.otBreak = 0; d.otMin = 0; d.holidayOtMin = 0;
  d.manualOtMin = +day.manual_ot_min || 0;
  d.flags = [];

  if (d.inMin != null && d.outMin != null) {
    d.workedMin = d.outMin - d.inMin + (d.outMin < d.inMin ? 1440 : 0);
    d.netMin = d.workedMin - brk;
    d.hoursStatus = d.netMin < minNet ? 'ทำงานไม่ครบชั่วโมง' : 'ปกติ';
  }
  if (d.inMin != null && d.shiftIn != null) {
    var diff = d.inMin - d.shiftIn;
    if (diff < -720) diff += 1440; else if (diff > 720) diff -= 1440;
    var a = arrivalLabel(diff, rules);
    d.arrival = a.label; d.arrivalGroup = a.group;
    d.lateMin = Math.max(0, diff);
    d.earlyMin = Math.max(0, -diff);
    if (d.outMin != null && d.shiftOut != null) {
      // Clock-out counted from the shift start = clock-in + time at work. Negative when the person left before the
      // shift began (wrong shift), which must not count as overtime.
      var relOut = diff + d.workedMin;
      var endRel = ((d.shiftOut - d.shiftIn) % 1440 + 1440) % 1440 || 1440;
      var over = Math.max(0, relOut - endRel);
      var afterLate = Math.max(0, over - d.lateMin);
      var otBreak = afterLate >= thr && afterLate > brkAfter ? otBrk : 0;
      var ot = afterLate < thr ? 0 : Math.floor((afterLate - otBreak) / otStep) * otStep;
      d.overEndMin = over; d.otAfterLate = afterLate; d.otBreak = otBreak;
      if (d.isOff || d.publicHoliday) d.holidayOtMin = ot; else d.otMin = ot;
    }
  }
  var hasScan = d.inMin != null || d.outMin != null;
  if (hasScan && d.outMin == null) d.flags.push('ไม่มีเวลาออก');
  if (hasScan && d.inMin == null) d.flags.push('ไม่มีเวลาเข้า');
  if (hasScan && d.isOff) d.flags.push('สแกนวันหยุด');
  if (!hasScan && !d.isOff && !d.leave && !d.publicHoliday && d.date <= today) d.flags.push('ไม่มีข้อมูล');
  if (flag(day.out_next_day) && !day.fix_out) d.flags.push('เวลาออกจากวันถัดไป (กะข้ามคืน)');
  d.hasScan = hasScan;
  return d;
}

/* ------------------------------------------------------------------ period summary + pay */

function addDaysIso_(iso, n) {
  var d = new Date(Date.UTC(+iso.substr(0, 4), +iso.substr(5, 2) - 1, +iso.substr(8, 2)) + n * 86400000);
  return isoOf_(d);
}

function money(x) { return Math.round((+x + 1e-9) * 100) / 100; }

function employedDays_(staff, start, end) {
  var a = staff.start_date && staff.start_date > start ? staff.start_date : start;
  var b = staff.end_date && staff.end_date < end ? staff.end_date : end;
  var n = Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
  return { days: Math.max(0, n), full: a === start && b === end };
}

/**
 * @param staff     Staff row
 * @param days      Days rows of this staff (any dates; filtered here)
 * @param items     PayItems rows of this staff and period
 * @param leaveKinds LeaveKinds rows
 */
/** holidays: rows of the Holidays tab (date, name, company_code; blank company = every company). */
/** opts: { loans: [[label, amount]], annualLeft: unused annual leave days in the leaving year (null = unknown) } */
function summarize(staff, period, days, items, c, rules, leaveKinds, today, holidays, opts) {
  var hol = {};
  (holidays || []).forEach(function (h) { if (!h.company_code || h.company_code === staff.company_code) hol[h.date] = h.name || 'วันหยุดนักขัตฤกษ์'; });
  var r = periodRange(period, num_(c, 'cycle_start_day', 26));
  var paidMap = {};
  leaveKinds.forEach(function (k) { paidMap[k.name] = flag(k.paid); });
  // Every date of the period inside the employment window gets a row, so a date without any data
  // counts as "ไม่มีข้อมูล" and HR can type times for it.
  var byDate = {};
  days.forEach(function (d) { if (d.date >= r.start && d.date <= r.end) byDate[d.date] = d; });
  var list = [];
  for (var iso = r.start; iso <= r.end; iso = addDaysIso_(iso, 1)) {
    if ((staff.start_date && iso < staff.start_date) || (staff.end_date && iso > staff.end_date)) continue;
    var row = byDate[iso] || { key: staff.id + '|' + iso, staff_id: String(staff.id), date: iso, day_off: '0', virtual: true };
    list.push(calcDay(row, c, rules, today, hol[iso]));
  }

  var sm = {
    period: period, start: r.start, end: r.end, days: list, scanned: 0, holidayWork: 0, publicHoliday: 0, publicHolidayWork: 0, noData: 0, missingScan: 0,
    shortHours: 0, lateCount: 0, lateMin: 0, earlyCount: 0, arrivalCounts: {}, leavePaid: 0, leaveUnpaid: 0,
    leaveUnknown: [], leaveByKind: {}, otMin: 0, holidayOtMin: 0, manualOtMin: 0
  };
  rules.forEach(function (x) { sm.arrivalCounts[x.label] = 0; });
  list.forEach(function (d) {
    if (d.publicHoliday) { if (d.hasScan) sm.publicHolidayWork++; else if (!d.isOff) sm.publicHoliday++; }
    else if (d.hasScan) { if (d.isOff) sm.holidayWork++; else sm.scanned++; }
    if (d.arrival) {
      sm.arrivalCounts[d.arrival] = (sm.arrivalCounts[d.arrival] || 0) + 1;
      if (d.arrivalGroup === 'สาย') { sm.lateCount++; sm.lateMin += d.lateMin; }
      else if (d.earlyMin > 0) sm.earlyCount++;
    }
    if (d.flags.indexOf('ไม่มีข้อมูล') >= 0) sm.noData++;
    if (d.flags.indexOf('ไม่มีเวลาออก') >= 0 || d.flags.indexOf('ไม่มีเวลาเข้า') >= 0) sm.missingScan++;
    if (d.hoursStatus === 'ทำงานไม่ครบชั่วโมง') sm.shortHours++;
    if (d.leave && !d.hasScan && !d.isOff) {
      var lk = sm.leaveByKind[d.leave] || (sm.leaveByKind[d.leave] = { days: 0, paid: !!paidMap[d.leave] });
      lk.days++;
      if (!(d.leave in paidMap)) sm.leaveUnknown.push(d.leave);
      else if (paidMap[d.leave]) sm.leavePaid++;
      else sm.leaveUnpaid++;
    }
    sm.otMin += d.otMin; sm.holidayOtMin += d.holidayOtMin; sm.manualOtMin += d.manualOtMin;
  });
  var p = pay_(staff, sm, items, c, opts || {});
  for (var k in p) sm[k] = p[k];
  return sm;
}

/** Thai personal income tax on a yearly net income (progressive rates). */
var TAX_STEPS = [[150000, 0], [300000, 0.05], [500000, 0.10], [750000, 0.15], [1000000, 0.20], [2000000, 0.25], [5000000, 0.30], [Infinity, 0.35]];
function yearTax_(net) {
  var tax = 0, low = 0;
  TAX_STEPS.forEach(function (st) {
    if (net > low) tax += (Math.min(net, st[0]) - low) * st[1];
    low = st[0];
  });
  return tax;
}

/**
 * Monthly withholding (Revenue Department method): regular pay x 12, minus expenses (50%, max 100,000),
 * personal allowance, social security for the year and the staff member's own extra allowances.
 * Tax of the year / 12 for the regular pay, plus the full extra tax caused by this month's irregular pay (OT, bonus...).
 */
function withholdingTax_(regular, irregular, sso, extraAllowance, c, perYear) {
  perYear = perYear || 12; // 52 for weekly pay
  function net(income) {
    var expense = Math.min(income * num_(c, 'tax_expense_rate', 0.5), num_(c, 'tax_expense_max', 100000));
    return Math.max(0, income - expense - num_(c, 'tax_personal_allowance', 60000) - sso * perYear - extraAllowance);
  }
  var yearly = Math.max(0, regular) * perYear;
  var base = yearTax_(net(yearly));
  var extra = irregular > 0 ? yearTax_(net(yearly + irregular)) - base : 0;
  return money(base / perYear + extra);
}

/**
 * Diligence (เบี้ยขยัน) of one month: reasons it is not earned. Empty = earned.
 * Late = any minute after the shift start; absent = a work day without scan or leave; leave = any kind
 * not ticked "ไม่ตัดเบี้ยขยัน" (LeaveKinds.diligence_ok). Full months only.
 */
function diligenceMiss_(sm, emp, leaveOk) {
  var late = 0, absent = 0, leave = {}, miss = [];
  sm.days.forEach(function (d) {
    if (d.hasScan && d.lateMin > 0) late++;
    if (d.isOff || d.publicHoliday || d.hasScan) return;
    if (d.leave) { if (!leaveOk[d.leave]) leave[d.leave] = (leave[d.leave] || 0) + 1; }
    else absent++;
  });
  if (!emp.full) miss.push('ทำงานไม่เต็มเดือน');
  if (late) miss.push('สาย ' + late + ' วัน');
  if (absent) miss.push('ขาด / ไม่มีเวลา ' + absent + ' วัน');
  Object.keys(leave).forEach(function (k) { miss.push(k + ' ' + leave[k] + ' วัน'); });
  return miss;
}

/**
 * Worked more days than work_days_week allows while the round has no day off at all (no roster OFF and no
 * day-off status in the time file): the days off were probably not entered, so pay for work on days off
 * would be missing. Returns { worked, expected } or null.
 */
function overQuota_(staff, sm, emp) {
  if (!(+staff.work_days_week > 0) || !sm.days.length) return null;
  if (sm.days.some(function (d) { return d.plan_shift || d.isOff; })) return null;
  var worked = sm.scanned + sm.holidayWork + sm.publicHolidayWork;
  var expected = Math.round(emp.days * +staff.work_days_week / 7);
  return worked > expected ? { worked: worked, expected: expected } : null;
}

/** True when probation is over by the end of the round (no probation date = over). */
function probationDone_(staff, end) { return !staff.probation_end || staff.probation_end <= end; }

/**
 * Pay lines of the person's StaffAllowances for one round.
 *  month:       monthly rounds, pro-rated by days employed in a part month
 *  day:         amount x days worked (every kind of round)
 *  diligence:   monthly rounds; steps amount -> amount2 -> amount3 for months earned in a row (stays at amount3);
 *               a month not earned pays 0 and the next earned month starts at step 1 again. Paid only after HR
 *               approves it (BonusLog), so an earned month without a decision is a problem (no slip yet).
 *  performance: monthly rounds; paid when the company's audit score of the month reaches its pass score,
 *               unless HR marked it งดจ่าย for this person.
 * Items with before_probation != '1' pay nothing until probation is over.
 * A = { list, prevStep: {allowance_id: step}, decision: {allowance_id: BonusLog row}, audit: {score, pass} | null, leaveOk }
 */
function allowanceLines_(staff, sm, emp, weekly, divisor, A) {
  var out = { lines: [], regular: 0, review: [], problems: [], hasDiligence: false };
  if (!A || !A.list || !A.list.length) return out;
  var worked = sm.scanned + sm.holidayWork + sm.publicHolidayWork;
  var probOk = probationDone_(staff, sm.end);
  A.list.forEach(function (a) {
    var amt = +String(a.amount || '').replace(/,/g, '') || 0, name = a.name || 'เงินพิเศษ';
    var probBlock = a.before_probation !== '1' && !probOk;
    if (a.kind === 'day') {
      if (amt && worked && !probBlock) out.lines.push([name + ' (' + worked + ' วัน x ' + money(amt) + ')', money(amt * worked)]);
      return;
    }
    if (weekly) return; // the other kinds are monthly
    if (a.kind === 'month') {
      if (!amt || probBlock || !emp.days) return;
      var v = money(emp.full ? amt : amt / divisor * emp.days);
      out.lines.push([emp.full ? name : name + ' (' + emp.days + ' วัน)', v]);
      out.regular += v;
    } else if (a.kind === 'diligence') {
      out.hasDiligence = true;
      var steps = [amt, +a.amount2 || amt, +a.amount3 || +a.amount2 || amt];
      var miss = probBlock ? ['ยังไม่ผ่านทดลองงาน'] : diligenceMiss_(sm, emp, A.leaveOk || {});
      var prev = (A.prevStep || {})[a.id] || 0;
      var step = miss.length ? 0 : Math.min(prev + 1, 3);
      var dec = (A.decision || {})[a.id];
      var r = { id: a.id, kind: 'diligence', name: name, steps: steps, prevStep: prev, prevAmount: prev ? steps[prev - 1] : 0,
        miss: miss, step: step, amount: step ? steps[step - 1] : 0, status: dec ? dec.status : (step ? 'รอตรวจ' : 'ไม่ได้'), note: dec ? dec.note : '' };
      out.review.push(r);
      if (step && !dec) out.problems.push('รอตรวจ' + name);
      else if (dec && dec.status === 'อนุมัติ' && (+dec.step !== step || money(+dec.amount) !== money(r.amount))) {
        r.status = 'ต้องตรวจใหม่';
        out.problems.push(name + ' ที่อนุมัติไว้ (ขั้น ' + dec.step + ') ไม่ตรงกับข้อมูลตอนนี้ (ขั้น ' + step + ') ให้ตรวจใหม่');
      }
      else if (step && dec.status === 'อนุมัติ') out.lines.push([name + ' (ขั้น ' + step + ')', money(r.amount), 'ไม่ขาด ไม่ลา ไม่สาย ' + step + ' เดือนติดกัน']);
    } else if (a.kind === 'performance') {
      var dp = (A.decision || {})[a.id], au = A.audit;
      var why = probBlock ? 'ยังไม่ผ่านทดลองงาน' : !au ? 'ยังไม่ใส่คะแนน audit' : !au.pass ? 'audit ไม่ผ่าน (' + au.score + ')' : dp && dp.status === 'งดจ่าย' ? 'งดจ่าย' : '';
      out.review.push({ id: a.id, kind: 'performance', name: name, amount: amt, audit: au, why: why, status: why ? (dp ? dp.status : 'ไม่ได้') : 'จ่าย', note: dp ? dp.note : '' });
      if (!why && amt) out.lines.push([name, money(amt), 'audit ' + au.score + ' คะแนน']);
    }
  });
  return out;
}

/** Days of wage for severance by years of service (Labour Protection Act s.118). */
function severanceDays_(serviceDays) {
  var y = serviceDays / 365;
  if (serviceDays < 120) return 0;
  if (y < 1) return 30;
  if (y < 3) return 90;
  if (y < 6) return 180;
  if (y < 10) return 240;
  if (y < 20) return 300;
  return 400;
}

/** Contractor (จ้างทำของ, income 40(8), ภ.ง.ด.3): no social security or funds, flat withholding tax. */
function isContractor(staff) { return staff.worker_type === '40(8)'; }
var WHT_MIN_PAYMENT = 1000; // no withholding on a payment under 1,000 baht

function pay_(staff, sm, items, c, opts) {
  var divisor = num_(c, 'day_divisor', 30) || 30, hours = num_(c, 'hours_per_day', 8) || 8;
  var emp = employedDays_(staff, sm.start, sm.end);
  var monthly = !isDailyPaid(staff), weekly = isWeeklyStaff(staff);
  var base = +staff.base_salary || 0, rate = +staff.daily_rate || 0;
  var dayRate = monthly ? base / divisor : rate;
  var hourly = dayRate / hours;
  var incomes = [], deducts = [], otPay = 0, problems_ = [];

  var contractor = isContractor(staff);
  if (monthly) {
    var baseLabel = contractor ? 'ค่าจ้างทำของ' : 'เงินเดือน';
    if (emp.full) incomes.push([baseLabel, money(base)]);
    else incomes.push([baseLabel + ' (' + emp.days + ' วัน)', money(dayRate * emp.days)]);
  } else {
    // Daily staff are paid for a public holiday they did not work (Labour Protection Act s.56).
    var paidDays = sm.scanned + sm.leavePaid + (num_(c, 'pay_daily_public_holiday', 1) ? sm.publicHoliday : 0);
    incomes.push(['ค่าแรงรายวัน (' + paidDays + ' วัน x ' + dayRate.toFixed(2) + ')', money(paidDays * dayRate)]);
  }
  var holRate = num_(c, 'holiday_work_rate', 1);
  if (sm.holidayWork) {
    var perDay = dayRate * (monthly ? holRate : 1 + holRate);
    if (perDay) incomes.push(['ทำงานวันหยุด (' + sm.holidayWork + ' วัน)', money(perDay * sm.holidayWork)]);
  }
  // Public holiday worked: the day is paid public_holiday_rate times the day rate in total.
  // Monthly staff already get that day in the salary, so they get (rate - 1) more.
  var phRate = num_(c, 'public_holiday_rate', 2);
  if (sm.publicHolidayWork) {
    var phDay = dayRate * (monthly ? phRate - 1 : phRate);
    if (phDay) incomes.push(['ทำงานวันนักขัตฤกษ์ (' + sm.publicHolidayWork + ' วัน)', money(phDay * sm.publicHolidayWork),
      'ค่าจ้างวันละ ' + money(dayRate).toFixed(2) + (monthly ? ' x ' + (phRate - 1) + ' (รวมเงินเดือนเป็น ' + phRate + ' เท่า)' : ' x ' + phRate)]);
  }
  if (num_(c, 'pay_ot', 1)) {
    var otRate = num_(c, 'ot_rate', 1.5), hotRate = num_(c, 'holiday_ot_rate', 3);
    var otTotal = sm.otMin + sm.manualOtMin;
    if (otTotal) incomes.push(['ค่าล่วงเวลา x' + otRate + ' (' + hhmm(otTotal) + ' ชม.)', money(otTotal / 60 * hourly * otRate),
      'ชั่วโมงละ ' + money(hourly).toFixed(2) + ' x ' + otRate]);
    if (sm.holidayOtMin) incomes.push(['ค่าล่วงเวลาวันหยุด x' + hotRate + ' (' + hhmm(sm.holidayOtMin) + ' ชม.)',
      money(sm.holidayOtMin / 60 * hourly * hotRate)]);
    otPay = money((otTotal ? money(otTotal / 60 * hourly * otRate) : 0) + (sm.holidayOtMin ? money(sm.holidayOtMin / 60 * hourly * hotRate) : 0));
  }
  // Extra pay agreed per person (StaffAllowances). Monthly amounts count as regular pay for tax.
  var al = allowanceLines_(staff, sm, emp, weekly, divisor, opts.allow);
  al.lines.forEach(function (x) { incomes.push(x); });
  var posPay = al.regular;
  sm.allowReview = al.review;
  // Attendance bonus of Config (diligence_amount, one amount for everybody); off when 0 or when the staff member
  // has a diligence step item of their own. Monthly rounds only.
  var dilAmt = al.hasDiligence ? 0 : num_(c, 'diligence_amount', 0);
  if (dilAmt && emp.full && !weekly) {
    var allowed = String(c.diligence_allow_leave || '').split(',').map(function (x) { return x.trim(); });
    var badLeave = Object.keys(sm.leaveByKind).filter(function (k) { return allowed.indexOf(k) < 0; });
    sm.diligenceMiss = [];
    if (sm.lateCount > num_(c, 'diligence_max_late', 0)) sm.diligenceMiss.push('สาย ' + sm.lateCount + ' ครั้ง');
    if (badLeave.length) sm.diligenceMiss.push('ลา ' + badLeave.join(', '));
    if (!sm.diligenceMiss.length) incomes.push(['เบี้ยขยัน', money(dilAmt)]);
  }
  // End of employment inside this period.
  var leaving = staff.end_date && staff.end_date >= sm.start && staff.end_date <= sm.end;
  var severance = 0;
  if (leaving) {
    if (staff.end_reason === 'เลิกจ้าง' && staff.start_date) {
      var svc = Math.round((Date.parse(staff.end_date) - Date.parse(staff.start_date)) / 86400000) + 1;
      var sevDays = severanceDays_(svc);
      severance = money(sevDays * dayRate);
      if (severance) incomes.push(['ค่าชดเชยเลิกจ้าง (' + sevDays + ' วัน)', severance, 'ทำงาน ' + (svc / 365).toFixed(1) + ' ปี x ค่าจ้างวันละ ' + money(dayRate).toFixed(2)]);
    }
    if (staff.end_reason !== 'เลิกจ้างมีความผิด' && opts.annualLeft > 0) {
      incomes.push(['ค่าพักร้อนคงเหลือ (' + opts.annualLeft + ' วัน)', money(opts.annualLeft * dayRate)]);
    }
  }
  var leaveDeduct = monthly ? money(sm.leaveUnpaid * dayRate) : 0;
  if (leaveDeduct) deducts.push(['หักลา/ขาดงาน (' + sm.leaveUnpaid + ' วัน)', leaveDeduct,
    money(base).toLocaleString('en-US') + ' ÷ ' + divisor + ' x ' + sm.leaveUnpaid + ' วัน']);
  items.forEach(function (a) { if (a.kind === 'income') incomes.push([a.label, money(a.amount)]); });
  var gross = money(incomes.reduce(function (s, x) { return s + x[1]; }, 0));
  // Late deduction: '' = off, minute = minutes late x wage per minute, time = fixed baht per late day.
  var lateMode = c.late_deduct_mode || '', lateMin = 0;
  sm.days.forEach(function (d) { if (d.arrivalGroup === 'สาย') lateMin += Math.max(0, d.lateMin - num_(c, 'late_grace_min', 0)); });
  var lateDeduct = 0;
  if (lateMode === 'minute' && lateMin && hourly) {
    lateDeduct = money(lateMin * hourly / 60);
    deducts.push(['หักมาสาย (' + lateMin + ' นาที)', lateDeduct, 'นาทีละ ' + (hourly / 60).toFixed(2)]);
  } else if (lateMode === 'time' && sm.lateCount && num_(c, 'late_deduct_rate', 0)) {
    lateDeduct = money(sm.lateCount * num_(c, 'late_deduct_rate', 0));
    deducts.push(['หักมาสาย (' + sm.lateCount + ' ครั้ง)', lateDeduct]);
  }

  var sso = 0, ssoEmployer = 0;
  if (flag(staff.sso) && !contractor) {
    var ssoRate = num_(c, 'sso_rate', 0.05);
    // Base = salary line only (monthly salary, pro-rated for a part month, or daily wages). No OT, holiday pay or other income.
    // Weekly staff: 5% every week; the base and the amount of all weeks paid in one month stay under the monthly caps
    // (opts.ssoMonth = totals of the earlier weeks paid in the same month).
    var done = weekly && opts.ssoMonth ? opts.ssoMonth : { base: 0, sso: 0, employer: 0 };
    var ssoMax = num_(c, 'sso_max', 850);
    var baseSso = Math.max(0, Math.min(Math.max(incomes[0][1], 0), num_(c, 'sso_max_base', 17000) - done.base));
    sso = Math.max(0, Math.min(Math.floor(baseSso * ssoRate + 0.5), ssoMax - done.sso));
    if (sso) deducts.push(['ประกันสังคม ' + (ssoRate * 100) + '%', sso]);
    ssoEmployer = Math.max(0, Math.min(Math.floor(baseSso * num_(c, 'sso_employer_rate', ssoRate) + 0.5), ssoMax - done.employer));
  }
  // Provident fund (optional, per staff) and Employee Welfare Fund (by law, opts.ewf decided by the caller).
  // Base = salary line after unpaid leave.
  var fundBase = Math.max(0, incomes[0][1] - leaveDeduct);
  var pvdRate = +staff.pvd_rate || 0, pvd = 0, pvdEmployer = 0;
  if (pvdRate > 0 && !contractor) {
    pvd = money(fundBase * pvdRate / 100);
    pvdEmployer = money(fundBase * (+staff.pvd_employer_rate || 0) / 100);
    if (pvd) deducts.push(['กองทุนสำรองเลี้ยงชีพ ' + pvdRate + '%', pvd]);
  }
  var ewf = 0, ewfEmployer = 0;
  if (opts.ewf && !contractor && !(pvdRate > 0 && num_(c, 'ewf_skip_pvd', 1))) {
    var ewfMax = num_(c, 'ewf_max_base', 0), ewfBase = ewfMax ? Math.min(fundBase, ewfMax) : fundBase;
    var ewfRate = num_(c, 'ewf_rate', 0.25);
    ewf = money(ewfBase * ewfRate / 100);
    ewfEmployer = money(ewfBase * num_(c, 'ewf_employer_rate', 0.25) / 100);
    if (ewf) deducts.push(['กองทุนสงเคราะห์ลูกจ้าง ' + ewfRate + '%', ewf]);
  }
  var tax = 0, manualTax = items.some(function (a) { return a.kind === 'tax'; });
  items.forEach(function (a) {
    if (a.kind === 'tax') { tax += +a.amount; deducts.push([a.label || 'ภาษีหัก ณ ที่จ่าย', money(a.amount)]); }
  });
  // Flat rate chosen per staff (wht_rate, %): '' = automatic below, 0 = none.
  var whtRate = String(staff.wht_rate == null ? '' : staff.wht_rate).trim();
  var whtNote = '';
  if (contractor && !manualTax) {
    // Contractor: wht_mode 'always' = the rate of the staff record every round; otherwise HR confirms the rate
    // of each round (opts.wht = WhtDecisions row) before the slip.
    if (staff.wht_mode !== 'always') {
      if (opts.wht) whtRate = String(opts.wht.rate);
      else { problems_.push('รอยืนยันภาษีหัก ณ ที่จ่าย (ผู้รับจ้าง) ที่หน้า สลิป'); whtRate = '0'; }
    } else if (whtRate === '') whtRate = '3';
    if (whtRate === '') whtRate = '0';
    var payment = gross - leaveDeduct - lateDeduct;
    if (+whtRate > 0 && payment < WHT_MIN_PAYMENT) { whtNote = 'ยอดจ่ายต่ำกว่า ' + WHT_MIN_PAYMENT + ' บาท ไม่หัก'; whtRate = '0'; }
  }
  if (!manualTax && whtRate !== '' && !isNaN(+whtRate)) {
    tax = money((gross - leaveDeduct - lateDeduct - severance) * +whtRate / 100);
    if (tax) deducts.push(['ภาษีหัก ณ ที่จ่าย ' + +whtRate + '%', tax, contractor ? 'เงินได้ 40(8) ภ.ง.ด.3' : '']);
  } else if (!manualTax && num_(c, 'tax_auto', 1)) {
    // Severance is left out (tax free up to 300 days of wage, max 600,000).
    var perYear = weekly ? 52 : 12;
    tax = withholdingTax_(incomes[0][1] + posPay - leaveDeduct - lateDeduct, gross - incomes[0][1] - posPay - severance, sso, (+staff.tax_allowance || 0) + pvd * perYear, c, perYear);
    if (tax) deducts.push(['ภาษีหัก ณ ที่จ่าย', tax, 'คิดอัตโนมัติจากรายได้ทั้งปีโดยประมาณ']);
  }
  items.forEach(function (a) { if (a.kind === 'deduct') deducts.push([a.label, money(a.amount)]); });
  (opts.loans || []).forEach(function (l) { deducts.push(l); });
  var totalDeduct = money(deducts.reduce(function (s, x) { return s + x[1]; }, 0));

  var problems = al.problems.concat(problems_);
  var over = overQuota_(staff, sm, emp);
  if (over) problems.push('ทำงาน ' + over.worked + ' วัน เกินโควต้า ' + over.expected + ' วัน (' + staff.work_days_week + ' วัน/สัปดาห์) แต่ไม่มีวันหยุดในตารางกะ ให้ใส่กะ OFF ในวันหยุดก่อนออกสลิป');
  if (!sm.days.length) problems.push('รอบนี้อยู่นอกช่วงทำงาน' + (staff.start_date ? ' (เริ่มงาน ' + staff.start_date + ')' : '') +
    (staff.end_date ? ' (ออก ' + staff.end_date + ')' : ''));
  else if (!sm.scanned && !sm.holidayWork) problems.push('ไม่มีเวลาทำงานเลยในรอบนี้');
  if (sm.noData) problems.push('ไม่มีข้อมูล ' + sm.noData + ' วัน');
  if (sm.missingScan) problems.push('สแกนไม่ครบ ' + sm.missingScan + ' วัน');
  if (sm.leaveUnknown.length) problems.push('ประเภทลาไม่รู้จัก: ' + sm.leaveUnknown.filter(function (v, i, a) { return a.indexOf(v) === i; }).join(', '));
  if (monthly && !base) problems.push(staff.level ? 'ไม่พบเลเวล ' + staff.level + ' ในตั้งค่า' : 'ไม่มีฐานเงินเดือน');
  if (!monthly && !rate) problems.push('ไม่มีค่าแรงรายวัน');
  if (!staff.company_code) problems.push('ไม่ได้ระบุบริษัท');
  if (leaving && !staff.end_reason) problems.push('ออกงานในรอบนี้ แต่ยังไม่ได้ระบุเหตุผลการออก');
  if (gross - totalDeduct < 0) problems.push('ยอดสุทธิติดลบ');

  return {
    incomes: incomes, deducts: deducts, gross: gross, leaveDeduct: leaveDeduct, sso: sso, tax: money(tax),
    ssoBase: sso ? baseSso : 0,
    taxable: money(gross - leaveDeduct - lateDeduct - severance), severance: severance, leaving: !!leaving,
    totalDeduct: totalDeduct, net: money(gross - totalDeduct), dayRate: dayRate, hourly: hourly,
    employedDays: emp.days, problems: problems, allowLines: al.lines, contractor: contractor, whtNote: whtNote,
    // Company cost (dashboard). wages = what the company pays as pay (gross less unpaid leave and late deduction).
    salaryPay: money(incomes[0][1] - leaveDeduct), otPay: otPay, wages: money(gross - leaveDeduct - lateDeduct),
    ssoEmployer: ssoEmployer, pvd: pvd, pvdEmployer: pvdEmployer, ewf: ewf, ewfEmployer: ewfEmployer,
    employerCost: money(gross - leaveDeduct - lateDeduct + ssoEmployer + pvdEmployer + ewfEmployer),
    status: problems.length ? 'ต้องตรวจสอบ: ' + problems.join(', ') : 'พร้อม'
  };
}
