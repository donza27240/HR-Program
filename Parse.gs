/**
 * Parse.gs — read the finger scanner report (.xlsx rows) into employees and days.
 * Pure functions (no sheet access), unit-tested in Node.
 *
 * Report layout: title row; header row "ชื่อ-นามสกุล | วันที่ | สถานะ | กะการทำงาน | IN | OUT | ...";
 * per employee: "1269 : name (nick) ฝ่ายงาน: X ตำแหน่ง: Y", one row per day, then a "รวมเป็นชั่วโมง" row.
 */

/** Parse the scanner report rows into employees and days. */
function parseScanRows(rows) {
  var issues = [];
  var employees = [];
  var cur = null;
  var col = null;
  var EMP_RE = /^\s*([^:\s]+)\s*:\s*(.+?)\s*(?:\(([^)]*)\))?\s*(?:ฝ่ายงาน:\s*(.*?))?\s*(?:ตำแหน่ง:\s*(.*?))?\s*$/;

  for (var r = 0; r < rows.length; r++) {
    var row = rows[r] || [];
    var a = row[0] == null ? '' : String(row[0]).trim();
    var b = row[1];

    if (/^ชื่อ(-นาม)?-?สกุล$/.test(a) && String(b).trim() === 'วันที่') { col = readHeader_(row); continue; }
    if (!col) continue;
    if (a === 'รวมเป็นชั่วโมง') continue;

    if (a && (b == null || b === '')) {
      var m = a.match(EMP_RE);
      if (m) {
        cur = { scanId: m[1].trim(), name: m[2].trim(), nick: (m[3] || '').trim(), dept: (m[4] || '').trim(), pos: (m[5] || '').trim(), days: [] };
        employees.push(cur);
      }
      continue;
    }
    if (b == null || b === '' || !cur) continue;

    var d = parseDateCell(b);
    if (!d) { issues.push({ emp: cur.scanId + ' ' + cur.name, date: String(b), msg: 'อ่านวันที่ไม่ได้ ข้ามแถวนี้' }); continue; }

    var ins = col.ins.map(function (i) { return parseTimeToMin(row[i]); });
    var outs = col.outs.map(function (i) { return parseTimeToMin(row[i]); });
    var shiftText = row[col.shift] == null ? '' : String(row[col.shift]).trim();
    var sh = parseShiftText(shiftText);
    var status = row[col.status] == null ? '' : String(row[col.status]).trim();

    cur.days.push({
      dateIso: d.iso,
      serial: d.serial,
      status: status,
      isDayOff: status.indexOf('หยุด') >= 0,
      shiftText: shiftText,
      shiftIn: sh ? sh.inMin : null,
      shiftOut: sh ? sh.outMin : null,
      ins: ins,
      outs: outs,
      inMin: firstNonNull_(ins),
      outMin: lastNonNull_(outs),
      leaveHours1: col.leave1 == null ? null : parseTimeToMin(row[col.leave1]),
      leaveType1: col.leaveType1 == null || row[col.leaveType1] == null ? '' : String(row[col.leaveType1]).trim(),
      leaveType2: col.leaveType2 == null || row[col.leaveType2] == null ? '' : String(row[col.leaveType2]).trim(),
      note: col.note == null || row[col.note] == null ? '' : String(row[col.note]).trim(),
      borrowedOut: false
    });
  }
  if (!col) issues.push({ emp: '', date: '', msg: 'ไม่พบแถวหัวตาราง "ชื่อ-นามสกุล | วันที่" ไฟล์อาจไม่ใช่รูปแบบรายงานสแกน' });
  return { employees: employees, issues: issues };
}

function readHeader_(row) {
  var col = { ins: [], outs: [], status: 2, shift: 3 };
  row.forEach(function (h, i) {
    var t = h == null ? '' : String(h).trim();
    if (t === 'IN') col.ins.push(i);
    else if (t === 'OUT') col.outs.push(i);
    else if (t === 'สถานะ') col.status = i;
    else if (t === 'กะการทำงาน') col.shift = i;
    else if (t === 'ลางาน #1') col.leave1 = i;
    else if (t === 'ประเภทการลา #1') col.leaveType1 = i;
    else if (t === 'ประเภทการลา #2') col.leaveType2 = i;
    else if (t === 'หมายเหตุ') col.note = i;
  });
  return col;
}

/**
 * Overnight shift (end <= start) with IN but no OUT on day D:
 * use the first scan of day D+1 as D's OUT when it is within the grace window after the shift end,
 * and when it is clearly before D+1's own shift start.
 */
function pairOvernightShifts(employees, graceMin) {
  employees.forEach(function (emp) {
    var byIso = {};
    emp.days.forEach(function (d) { byIso[d.dateIso] = d; });
    emp.days.forEach(function (d) {
      if (d.shiftIn == null || d.shiftOut == null || d.shiftOut > d.shiftIn) return;
      if (d.inMin == null || d.outMin != null) return;
      var next = byIso[isoAddDays(d.dateIso, 1)];
      if (!next) return;
      var scans = scanList_(next);
      if (!scans.length) return;
      var first = scans[0];
      if (first.min > d.shiftOut + graceMin) return;
      if (!next.isDayOff && next.shiftIn != null && next.shiftOut > next.shiftIn && first.min >= next.shiftIn - 60) return;
      d.outMin = first.min;
      d.borrowedOut = true;
      next[first.kind][first.idx] = null;
      next.inMin = firstNonNull_(next.ins);
      next.outMin = lastNonNull_(next.outs);
    });
  });
}

function scanList_(day) {
  var list = [];
  var n = Math.max(day.ins.length, day.outs.length);
  for (var i = 0; i < n; i++) {
    if (day.ins[i] != null) list.push({ kind: 'ins', idx: i, min: day.ins[i] });
    if (day.outs[i] != null) list.push({ kind: 'outs', idx: i, min: day.outs[i] });
  }
  return list;
}

function matchEmployee(emp, idx) {
  if (idx.byScanId[emp.scanId]) return idx.byScanId[emp.scanId];
  return idx.byName[normalizeName(emp.name)] || null;
}

function normalizeName(s) {
  return String(s || '')
    .replace(/\(.*?\)/g, '')
    .replace(/^\s*(นางสาว|น\.ส\.|นาย|นาง|Mr\.?|Mrs\.?|Ms\.?|Miss)\s*/i, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/** "09:30 - 20:00" -> {inMin: 570, outMin: 1200}. Returns null when the text has no two times. */
function parseShiftText(s) {
  var m = String(s || '').match(/(\d{1,2})[:.](\d{2})\s*-\s*(\d{1,2})[:.](\d{2})/);
  if (!m) return null;
  return { inMin: (+m[1]) * 60 + (+m[2]), outMin: ((+m[3]) * 60 + (+m[4])) % 1440 };
}

/** Time cell to whole minutes. Seconds are dropped (10:00:59 -> 600). */
function parseTimeToMin(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return v.getHours() * 60 + v.getMinutes();
  if (typeof v === 'number') {
    if (v < 0) return null;
    var secs = Math.round((v % 1) * 86400);
    return Math.floor(secs / 60) % 1440;
  }
  var m = String(v).trim().match(/^(\d{1,2})[:.](\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  var h = +m[1], mi = +m[2];
  if (h > 24 || mi > 59) return null;
  return (h * 60 + mi) % 1440;
}

/** Date cell ("dd/mm/yyyy", Buddhist year, or a serial number) -> {iso, serial}. */
function parseDateCell(v) {
  if (v == null || v === '') return null;
  var y, mo, d;
  if (v instanceof Date) { y = v.getFullYear(); mo = v.getMonth() + 1; d = v.getDate(); }
  else if (typeof v === 'number') { var iso = serialToIso(Math.floor(v)); return { iso: iso, serial: Math.floor(v) }; }
  else {
    var m = String(v).trim().match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
    if (!m) return null;
    d = +m[1]; mo = +m[2]; y = +m[3];
  }
  if (y > 2400) y -= 543;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  var serial = Math.round((Date.UTC(y, mo - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
  return { iso: serialToIso(serial), serial: serial };
}

function serialToIso(serial) {
  var dt = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
  return dt.getUTCFullYear() + '-' + pad2_(dt.getUTCMonth() + 1) + '-' + pad2_(dt.getUTCDate());
}

function isoAddDays(iso, n) {
  var p = iso.split('-');
  var dt = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]) + n * 86400000);
  return dt.getUTCFullYear() + '-' + pad2_(dt.getUTCMonth() + 1) + '-' + pad2_(dt.getUTCDate());
}

/** 570, 1200 -> "S0930-2000" */
function makeShiftCode(inMin, outMin) {
  return 'S' + minToHHMM(inMin).replace(':', '') + '-' + minToHHMM(outMin).replace(':', '');
}

function minToHHMM(m) {
  if (m == null) return '';
  return pad2_(Math.floor(m / 60)) + ':' + pad2_(m % 60);
}

function pad2_(n) { return (n < 10 ? '0' : '') + n; }
function firstNonNull_(a) { for (var i = 0; i < a.length; i++) if (a[i] != null) return a[i]; return null; }
function lastNonNull_(a) { for (var i = a.length - 1; i >= 0; i--) if (a[i] != null) return a[i]; return null; }


/* ------------------------------------------------------------------ time format file (Input_time_Cal_Format) */

/**
 * Columns of the time format file. The first row whose cells contain "วันที่", "IN" and "OUT" is the header.
 * Required: วันที่, IN, OUT, and รหัสพนักงาน or รหัสเครื่องสแกนของพนักงาน. Other columns are optional.
 */
var FORMAT_COLS = [
  ['empCode', 'รหัสพนักงาน'], ['scanId', 'รหัสเครื่องสแกนของพนักงาน'], ['name', 'ชื่อ-นามสกุล'], ['date', 'วันที่'],
  ['in', 'IN'], ['out', 'OUT'], ['shift', 'กะ'], ['leave', 'ลา'], ['note', 'หมายเหตุ']
];

function formatColOf_(text) {
  var t = String(text == null ? '' : text).replace(/\s+/g, '').toUpperCase();
  if (!t) return '';
  if (t === 'IN' || t === 'เข้า' || t === 'เวลาเข้า') return 'in';
  if (t === 'OUT' || t === 'ออก' || t === 'เวลาออก') return 'out';
  if (t.indexOf('รหัสเครื่องสแกน') === 0 || t.indexOf('รหัสสแกน') === 0) return 'scanId';
  if (t.indexOf('รหัสพนักงาน') === 0) return 'empCode';
  if (t.indexOf('ชื่อ') === 0) return 'name';
  if (t.indexOf('วันที่') === 0) return 'date';
  if (t.indexOf('กะ') === 0) return 'shift';
  if (t.indexOf('ประเภทลา') === 0 || t === 'ลา') return 'leave';
  if (t.indexOf('หมายเหตุ') === 0) return 'note';
  return '';
}

/** True when the rows look like the time format file (and not the scanner report). */
function isFormatRows(rows) {
  for (var r = 0; r < Math.min(rows.length, 10); r++) {
    var seen = {};
    (rows[r] || []).forEach(function (v) { seen[formatColOf_(v)] = true; });
    if (seen.date && seen['in'] && seen.out && (seen.empCode || seen.scanId)) return true;
  }
  return false;
}

/** Date in the format file. Text dates are read as day/month/year (Thai), also with a 2-digit or Buddhist year. */
function parseFormatDate_(v) {
  if (typeof v === 'string') {
    var m = v.trim().match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2})$/);
    if (m) v = m[1] + '/' + m[2] + '/' + (+m[3] > 60 ? 2500 + +m[3] : 2000 + +m[3]);
    var iso = String(v).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) v = iso[3] + '/' + iso[2] + '/' + iso[1];
  }
  return parseDateCell(v);
}

/**
 * Parse the time format file: one row per person per day.
 * @return {{rows: Object[], issues: string[], hasShift: boolean}}
 *   row: {line, empCode, scanId, name, dateIso, inMin, outMin, shift, leave, note}
 */
function parseFormatRows(rows) {
  var head = -1, col = {};
  for (var r = 0; r < Math.min(rows.length, 10) && head < 0; r++) {
    var c = {};
    (rows[r] || []).forEach(function (v, i) { var k = formatColOf_(v); if (k && !(k in c)) c[k] = i; });
    if ('date' in c && 'in' in c && 'out' in c && ('empCode' in c || 'scanId' in c)) { head = r; col = c; }
  }
  if (head < 0) throw new Error('ไม่พบหัวตาราง ต้องมีคอลัมน์ รหัสพนักงาน หรือ รหัสเครื่องสแกนของพนักงาน, วันที่, IN, OUT (ดาวน์โหลดไฟล์ Format จากหน้านี้)');
  function cell(row, k) {
    if (!(k in col)) return '';
    var v = row[col[k]];
    return v == null ? '' : v;
  }
  function text(row, k) { return String(cell(row, k)).trim(); }
  var out = [], issues = [];
  for (var i = head + 1; i < rows.length; i++) {
    var row = rows[i] || [];
    var empCode = text(row, 'empCode'), scanId = text(row, 'scanId'), dateV = cell(row, 'date');
    if (!empCode && !scanId && (dateV === '' || dateV == null)) continue; // empty line
    var line = 'แถว ' + (i + 1);
    var d = parseFormatDate_(dateV);
    if (!d) { issues.push(line + ': วันที่ "' + dateV + '" อ่านไม่ได้ (ใช้ วัน/เดือน/ปี)'); continue; }
    var inV = cell(row, 'in'), outV = cell(row, 'out');
    var inMin = parseTimeToMin(inV), outMin = parseTimeToMin(outV);
    if (inV !== '' && inMin == null) issues.push(line + ': เวลาเข้า "' + inV + '" อ่านไม่ได้ (ใช้ HH:MM)');
    if (outV !== '' && outMin == null) issues.push(line + ': เวลาออก "' + outV + '" อ่านไม่ได้ (ใช้ HH:MM)');
    out.push({
      line: line, empCode: empCode, scanId: scanId, name: text(row, 'name'), dateIso: d.iso,
      inMin: inMin, outMin: outMin, shift: text(row, 'shift'), leave: text(row, 'leave'), note: text(row, 'note')
    });
  }
  return { rows: out, issues: issues, hasShift: 'shift' in col };
}
