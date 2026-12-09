/**
 * Import.gs — save a parsed scanner file into Staff and Days.
 * Re-importing is safe: days are matched by staff + date. Scanner columns are overwritten,
 * manual fixes (fix_in, fix_out, fix_leave, fix_day_off, manual_ot_min, note) and planned shifts (plan_*) are kept.
 */

/**
 * Pure part, unit-tested in Node: merge parsed employees into staff and day rows.
 * @return {{staff: Object[], newStaff: Object[], days: Object[], issues: string[], dayCount: number}}
 */
/** isLocked(dateIso): optional, true = the date is in a closed pay period and is not changed. */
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
      if (isLocked && isLocked(d.dateIso)) { lockedSkip++; return; }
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
