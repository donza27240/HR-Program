/**
 * Import.gs — save a parsed scanner file into Staff and Days.
 * Re-importing is safe: days are matched by staff + date. Scanner columns are overwritten,
 * manual fixes (fix_in, fix_out, fix_leave, fix_day_off, manual_ot_min, note) and planned shifts (plan_*) are kept.
 */

/**
 * Pure part, unit-tested in Node: merge parsed employees into staff and day rows.
 * @return {{staff: Object[], newStaff: Object[], days: Object[], issues: string[], dayCount: number}}
 */
/** isLocked(dateIso, staff): optional, true = the date is in a closed pay period and is not changed. */
function mergeImport(parsed, staffRows, dayRows, leaveNames, companyCode, importId, isLocked) {
  var issues = parsed.issues.map(function (i) { return (i.date ? i.date + ' ' : '') + (i.emp ? i.emp + ': ' : '') + i.msg; });
  var byScan = {}, byName = {};
  staffRows.forEach(function (s) {
    if (s.scan_id) byScan[s.scan_id] = s;
    byName[normalizeName(s.name)] = s;
  });
  var nextId = nextId_(staffRows);
  var newStaff = [];
  var dayIndex = {};
  dayRows.forEach(function (d, i) { dayIndex[d.key] = i; });
  var days = dayRows.slice();
  var count = 0, lockedSkip = 0;

  parsed.employees.forEach(function (e) {
    var s = byScan[e.scanId] || byName[normalizeName(e.name)];
    if (!s) {
      s = {
        id: String(nextId++), emp_code: '', scan_id: e.scanId, name: e.name, nickname: e.nick, department: e.dept,
        position: e.pos, company_code: companyCode || '', pay_type: 'รายเดือน', base_salary: '', daily_rate: '',
        email: '', sso: '1', bank_account: '', start_date: '', end_date: '', active: '1'
      };
      newStaff.push(s);
      byScan[e.scanId] = s;
    } else if (!s.scan_id) {
      s.scan_id = e.scanId;
      s._dirty = true;
    }
    e.days.forEach(function (d) {
      if (isLocked && isLocked(d.dateIso, s)) { lockedSkip++; return; }
      var label = e.scanId + ' ' + e.name + ' ' + d.dateIso;
      if (d.leaveType1 && leaveNames.indexOf(d.leaveType1) < 0) issues.push(label + ': ประเภทลา "' + d.leaveType1 + '" ยังไม่มีในระบบ เพิ่มที่หน้า ตั้งค่า');
      if (d.leaveType2) issues.push(label + ': มีลา 2 รายการ (' + d.leaveType1 + ' / ' + d.leaveType2 + ') ระบบใช้รายการแรก');
      if (d.leaveType1 && d.leaveHours1 != null && d.leaveHours1 < 480) issues.push(label + ': ลาไม่เต็มวัน (' + minToHHMM(d.leaveHours1) + ' ชม.) ระบบนับ 1 วัน');
      var key = s.id + '|' + d.dateIso;
      var row = dayIndex[key] != null ? days[dayIndex[key]] : null;
      var fresh = {
        key: key, staff_id: s.id, date: d.dateIso, day_off: d.isDayOff ? '1' : '0',
        shift_in: minToHHMM(d.shiftIn), shift_out: minToHHMM(d.shiftOut),
        scan_in: minToHHMM(d.inMin), scan_out: minToHHMM(d.outMin), out_next_day: d.borrowedOut ? '1' : '0',
        scan_leave: d.leaveType1 || '', scan_leave_min: d.leaveHours1 == null ? '' : String(d.leaveHours1),
        fix_in: '', fix_out: '', fix_leave: '', fix_day_off: '', manual_ot_min: '', note: '', import_id: String(importId)
      };
      if (row) {
        ['fix_in', 'fix_out', 'fix_leave', 'fix_day_off', 'manual_ot_min', 'note', 'plan_shift', 'plan_in', 'plan_out'].forEach(function (k) { fresh[k] = row[k]; });
        days[dayIndex[key]] = fresh;
      } else {
        dayIndex[key] = days.length;
        days.push(fresh);
      }
      count++;
    });
  });
  if (newStaff.length) {
    issues.unshift('เพิ่มพนักงานใหม่ ' + newStaff.length + ' คน กรอกรหัส บริษัท ฐานเงินเดือน อีเมล ที่หน้า พนักงาน: ' +
      newStaff.map(function (s) { return s.scan_id + ' ' + s.name; }).join(', '));
  }
  days.sort(function (a, b) {
    return a.date < b.date ? -1 : a.date > b.date ? 1 : (+a.staff_id - +b.staff_id);
  });
  if (lockedSkip) issues.unshift('ข้าม ' + lockedSkip + ' วัน เพราะอยู่ในรอบที่ปิดแล้ว');
  return { staff: staffRows, newStaff: newStaff, days: days, issues: issues, dayCount: count };
}

/** Called from the web page with the first sheet of the xlsx as a 2-D array. */
function apiImportScan(rows, fileName, companyCode) {
  requireUser_();
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var parsed = parseScanRows(rows);
    pairOvernightShifts(parsed.employees, 240);
    var logs = readTable_('ImportLog');
    var importId = nextId_(logs);
    var staff = readTable_('Staff');
    var leaveNames = readTable_('LeaveKinds').map(function (k) { return k.name; });
    var res = mergeImport(parsed, staff, readTable_('Days'), leaveNames, companyCode, importId, lockChecker_());

    if (res.newStaff.length) appendObjects_('Staff', res.newStaff);
    staff.forEach(function (s) { if (s._dirty) updateObject_('Staff', s); });
    writeAll_('Days', res.days);
    appendRows_('ImportLog', [[importId, nowText_(), fileName, parsed.employees.length, res.dayCount, res.issues.join('\n')]]);
    audit_('นำเข้าไฟล์สแกน', fileName + ': พนักงาน ' + parsed.employees.length + ' คน ' + res.dayCount + ' วัน ปัญหา ' + res.issues.length);
    return { employees: parsed.employees.length, newStaff: res.newStaff.length, days: res.dayCount, issues: res.issues };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Pure part of the time format import (unit-tested in Node).
 * keyBy: 'emp_code' (รหัสพนักงาน) or 'scan_id' (รหัสเครื่องสแกน).
 * The file is the checked source: IN/OUT go into scan_in/scan_out. Manual fixes on the page stay on top.
 * Shift column: a shift code from Settings, OFF (day off), or "HH:MM-HH:MM". A given shift replaces the roster of that day.
 * @return {{days: Object[], issues: string[], dayCount: number, staffCount: number}}
 */
function mergeFormatImport(parsed, staffRows, dayRows, leaveNames, shiftRows, keyBy, importId, isLocked) {
  var issues = parsed.issues.slice();
  var field = keyBy === 'scan_id' ? 'scan_id' : 'emp_code';
  var fieldName = field === 'scan_id' ? 'รหัสเครื่องสแกน' : 'รหัสพนักงาน';
  var byKey = {};
  staffRows.forEach(function (s) { var k = String(s[field] || '').trim().toUpperCase(); if (k) byKey[k] = s; });
  var shifts = {};
  (shiftRows || []).forEach(function (x) { shifts[String(x.code).toUpperCase()] = x; });
  var dayIndex = {};
  var days = dayRows.slice();
  days.forEach(function (d, i) { dayIndex[d.key] = i; });
  var seen = {}, staffSeen = {}, missing = {}, count = 0, lockedSkip = 0, noShift = 0;

  parsed.rows.forEach(function (r) {
    var id = field === 'scan_id' ? r.scanId : r.empCode;
    if (!id) { issues.push(r.line + ': ไม่มี' + fieldName); return; }
    var s = byKey[String(id).toUpperCase()];
    if (!s) { missing[id] = r.name || missing[id] || ''; return; }
    if (isLocked && isLocked(r.dateIso, s)) { lockedSkip++; return; }
    var key = s.id + '|' + r.dateIso;
    var label = r.line + ' ' + id + ' ' + s.name + ' ' + r.dateIso;
    if (seen[key]) { issues.push(label + ': วันที่ซ้ำในไฟล์ ใช้แถวแรก (' + seen[key] + ')'); return; }
    seen[key] = r.line;
    staffSeen[s.id] = true;
    if (r.leave && leaveNames.indexOf(r.leave) < 0) issues.push(label + ': ประเภทลา "' + r.leave + '" ยังไม่มีในระบบ เพิ่มที่หน้า ตั้งค่า');
    if ((r.inMin == null) !== (r.outMin == null)) issues.push(label + ': มีเวลา' + (r.inMin == null ? 'ออก' : 'เข้า') + 'อย่างเดียว');

    var old = dayIndex[key] != null ? days[dayIndex[key]] : null;
    var row = {};
    if (old) for (var k in old) row[k] = old[k];
    row.key = key; row.staff_id = s.id; row.date = r.dateIso;
    row.scan_in = minToHHMM(r.inMin); row.scan_out = minToHHMM(r.outMin);
    row.out_next_day = r.inMin != null && r.outMin != null && r.outMin < r.inMin ? '1' : '0';
    row.scan_leave = r.leave; row.scan_leave_min = '';
    row.import_id = String(importId);
    if (r.note) row.note = r.note;
    var sh = r.shift.toUpperCase();
    if (sh) {
      var range = parseShiftText(r.shift);
      if (sh === 'OFF' || sh === 'หยุด') { row.day_off = '1'; row.plan_shift = 'OFF'; row.plan_in = ''; row.plan_out = ''; }
      else if (shifts[sh]) {
        row.day_off = '0'; row.shift_in = shifts[sh].start; row.shift_out = shifts[sh].end;
        row.plan_shift = shifts[sh].code; row.plan_in = shifts[sh].start; row.plan_out = shifts[sh].end;
      } else if (range) {
        row.day_off = '0'; row.shift_in = minToHHMM(range.inMin); row.shift_out = minToHHMM(range.outMin);
        row.plan_shift = ''; row.plan_in = ''; row.plan_out = '';
      } else issues.push(label + ': กะ "' + r.shift + '" ไม่รู้จัก (ใช้รหัสกะในตั้งค่า, OFF หรือ 09:00-18:00)');
    }
    if (!row.day_off) row.day_off = '0';
    ['shift_in', 'shift_out', 'fix_in', 'fix_out', 'fix_leave', 'fix_day_off', 'manual_ot_min', 'note', 'plan_shift', 'plan_in', 'plan_out']
      .forEach(function (k) { if (row[k] == null) row[k] = ''; });
    var e = effectiveDay(row);
    if (!e.isOff && e.shiftIn == null && (r.inMin != null || r.outMin != null)) noShift++;
    if (old) days[dayIndex[key]] = row;
    else { dayIndex[key] = days.length; days.push(row); }
    count++;
  });
  var miss = Object.keys(missing);
  if (miss.length) issues.unshift('ไม่พบ' + fieldName + 'ในระบบ ' + miss.length + ' คน (ข้าม): ' +
    miss.map(function (k) { return k + (missing[k] ? ' ' + missing[k] : ''); }).join(', ') + ' | เพิ่มหรือแก้' + fieldName + 'ที่หน้า พนักงาน แล้วนำเข้าใหม่');
  if (noShift) issues.push(noShift + ' วันไม่มีกะ ระบบคิดสาย/โอทีไม่ได้ ใส่คอลัมน์ กะ ในไฟล์ หรือจัดกะที่หน้า จัดกะ');
  if (lockedSkip) issues.unshift('ข้าม ' + lockedSkip + ' วัน เพราะอยู่ในรอบที่ปิดแล้ว');
  days.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : (+a.staff_id - +b.staff_id); });
  return { days: days, issues: issues, dayCount: count, staffCount: Object.keys(staffSeen).length };
}

/** Time format file from the web page. keyBy: 'emp_code' | 'scan_id'. */
function apiImportFormat(rows, fileName, keyBy) {
  requireUser_();
  var parsed = parseFormatRows(rows);
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var logs = readTable_('ImportLog');
    var importId = nextId_(logs);
    var leaveNames = readTable_('LeaveKinds').map(function (k) { return k.name; });
    var res = mergeFormatImport(parsed, readTable_('Staff'), readTable_('Days'), leaveNames, readTable_('Shifts'),
      keyBy, importId, lockChecker_());
    writeAll_('Days', res.days);
    appendRows_('ImportLog', [[importId, nowText_(), fileName + ' (Format, จับ' + (keyBy === 'scan_id' ? 'รหัสสแกน' : 'รหัสพนักงาน') + ')',
      res.staffCount, res.dayCount, res.issues.join('\n')]]);
    audit_('นำเข้าไฟล์ Format', fileName + ': พนักงาน ' + res.staffCount + ' คน ' + res.dayCount + ' วัน ปัญหา ' + res.issues.length);
    return { employees: res.staffCount, newStaff: 0, days: res.dayCount, issues: res.issues };
  } finally {
    lock.releaseLock();
  }
}

/** Rows for the downloadable format file: every active staff of the company x every date of the period, with the planned shift. */
function apiFormatTemplate(period, companyCode) {
  requireUser_();
  var ctx = loadContext_({ period: period });
  var r = periodRange(period, num_(ctx.c, 'cycle_start_day', 26));
  var staff = ctx.staff.filter(function (s) {
    return s.active !== '0' && (!companyCode || s.company_code === companyCode) && employedDays_(s, r.start, r.end).days > 0;
  });
  var rows = [];
  staff.forEach(function (s) {
    var byDate = {};
    (ctx.daysByStaff[s.id] || []).forEach(function (d) { byDate[d.date] = d; });
    for (var iso = r.start; iso <= r.end; iso = addDaysIso_(iso, 1)) {
      if ((s.start_date && iso < s.start_date) || (s.end_date && iso > s.end_date)) continue;
      var d = byDate[iso], e = d ? effectiveDay(d) : null;
      var shift = d ? (d.plan_shift || (d.shift_in ? d.shift_in + '-' + d.shift_out : (flag(d.day_off) ? 'OFF' : ''))) : '';
      rows.push([s.emp_code || '', s.scan_id || '', s.name, iso, e && e.inMin != null ? minToHHMM(e.inMin) : '',
        e && e.outMin != null ? minToHHMM(e.outMin) : '', shift, e ? e.leave : '', d ? d.note || '' : '']);
    }
  });
  return { period: period, start: r.start, end: r.end, rows: rows, shifts: readTable_('Shifts'),
    leaveKinds: ctx.leaveKinds.map(function (k) { return k.name; }) };
}
