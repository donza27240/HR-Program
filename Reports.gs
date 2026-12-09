/**
 * Reports.gs — government reports and loans.
 *  - Social security (สปส.1-10) monthly list
 *  - Withholding tax ภ.ง.ด.1 monthly list
 *  - 50 ทวิ yearly certificate per employee (PDF)
 *  - Salary advances / loans (Loans tab)
 *
 * Amounts come from the latest payslip of each person, so create the slips (and close the period) first.
 * The lists are CSV files for checking and for typing into the government e-filing sites; the official
 * upload text formats are not produced here.
 */

/** Slip values, also for slips made before the tax / sso columns existed. */
function slipNumbers_(sl) {
  var d = [];
  try { d = JSON.parse(sl.detail_json || '{}').d || []; } catch (e) { d = []; }
  function sum(re) { return d.filter(function (x) { return re.test(x[0]); }).reduce(function (s, x) { return s + (+x[1] || 0); }, 0); }
  var sso = sl.sso !== '' && sl.sso != null ? +sl.sso : sum(/^ประกันสังคม/);
  var tax = sl.tax !== '' && sl.tax != null ? +sl.tax : sum(/ภาษี/);
  var taxable = sl.taxable !== '' && sl.taxable != null ? +sl.taxable : +sl.gross - sum(/^หักลา/);
  var ssoBase = sl.sso_base !== '' && sl.sso_base != null ? +sl.sso_base : (sso ? Math.round(sso / 0.05) : 0);
  return { sso: money(sso), tax: money(tax), taxable: money(taxable), ssoBase: money(ssoBase), gross: money(+sl.gross), net: money(+sl.net) };
}

function splitName_(name) {
  var p = String(name || '').trim().split(/\s+/);
  return { first: p[0] || '', last: p.slice(1).join(' ') };
}

function reportRows_(period, companyCode) {
  var staff = {};
  readTable_('Staff').forEach(function (s) { staff[s.id] = s; });
  return latestSlips_(period).map(function (sl) {
    var s = staff[sl.staff_id] || {};
    return { slip: sl, staff: s, company: sl.company_code || s.company_code || '', n: slipNumbers_(sl) };
  }).filter(function (r) { return !companyCode || r.company === companyCode; });
}

function saveCsv_(folder, name, header, rows) {
  var csv = '﻿' + [header].concat(rows).map(function (line) {
    return line.map(function (v) { v = String(v == null ? '' : v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(',');
  }).join('\r\n');
  var file = folder.createFile(Utilities.newBlob(csv, 'text/csv', name));
  return 'https://drive.google.com/file/d/' + file.getId() + '/view';
}

function companyOf_(code) {
  return readTable_('Companies').filter(function (c) { return c.code === code; })[0] || { code: code, name: '', address: '', tax_id: '' };
}

/** สปส.1-10: employee contribution = employer contribution. */
function apiSsoReport(period, companyCode, save) {
  requireUser_();
  var rows = reportRows_(period, companyCode).filter(function (r) { return r.n.sso > 0; }).map(function (r) {
    var nm = splitName_(r.staff.name || r.slip.name);
    return { id_card: r.staff.id_card || '', first: nm.first, last: nm.last, emp_code: r.staff.emp_code || '', company: r.company,
      wage: r.n.ssoBase, sso: r.n.sso, employer: r.n.sso, problem: /^\d{13}$/.test(String(r.staff.id_card || '').replace(/\D/g, '')) ? '' : 'ไม่มีเลขบัตรประชาชน 13 หลัก' };
  });
  var tot = { wage: 0, sso: 0 };
  rows.forEach(function (r) { tot.wage += r.wage; tot.sso += r.sso; });
  var res = { period: period, rows: rows, totalWage: money(tot.wage), totalEmployee: money(tot.sso), totalEmployer: money(tot.sso), total: money(tot.sso * 2) };
  if (save) {
    if (!rows.length) throw new Error('ไม่มีรายการประกันสังคมในรอบนี้');
    res.fileName = 'สปส1-10_' + (companyCode || 'ทุกบริษัท') + '_' + period + '.csv';
    res.url = saveCsv_(slipFolder_(period), res.fileName, ['ลำดับ', 'เลขบัตรประชาชน', 'ชื่อ', 'นามสกุล', 'ค่าจ้าง', 'เงินสมทบลูกจ้าง', 'เงินสมทบนายจ้าง', 'รหัสพนักงาน'],
      rows.map(function (r, i) { return [i + 1, String(r.id_card).replace(/\D/g, ''), r.first, r.last, r.wage.toFixed(2), r.sso.toFixed(2), r.employer.toFixed(2), r.emp_code]; })
        .concat([['', '', '', 'รวม', res.totalWage.toFixed(2), res.totalEmployee.toFixed(2), res.totalEmployer.toFixed(2), '']]));
    audit_('รายงานประกันสังคม', res.fileName);
  }
  return res;
}

/** ภ.ง.ด.1: people with taxable pay in the month, with the tax withheld (also 0). */
function apiPnd1Report(period, companyCode, save) {
  requireUser_();
  var c = config_();
  var paid = payDate(period, c.pay_day);
  var rows = reportRows_(period, companyCode).filter(function (r) { return r.n.taxable > 0; }).map(function (r) {
    var nm = splitName_(r.staff.name || r.slip.name);
    return { id_card: r.staff.id_card || '', first: nm.first, last: nm.last, emp_code: r.staff.emp_code || '', company: r.company,
      paid_date: paid, income: r.n.taxable, tax: r.n.tax };
  });
  var tot = { income: 0, tax: 0 };
  rows.forEach(function (r) { tot.income += r.income; tot.tax += r.tax; });
  var res = { period: period, paidDate: paid, rows: rows, totalIncome: money(tot.income), totalTax: money(tot.tax) };
  if (save) {
    if (!rows.length) throw new Error('ไม่มีรายการในรอบนี้');
    res.fileName = 'ภงด1_' + (companyCode || 'ทุกบริษัท') + '_' + period + '.csv';
    res.url = saveCsv_(slipFolder_(period), res.fileName, ['ลำดับ', 'เลขประจำตัวผู้เสียภาษี', 'ชื่อ', 'นามสกุล', 'วันที่จ่าย', 'เงินได้ที่จ่าย', 'ภาษีที่หัก', 'เงื่อนไข', 'รหัสพนักงาน'],
      rows.map(function (r, i) { return [i + 1, String(r.id_card).replace(/\D/g, ''), r.first, r.last, r.paid_date, r.income.toFixed(2), r.tax.toFixed(2), '1', r.emp_code]; })
        .concat([['', '', '', 'รวม', '', res.totalIncome.toFixed(2), res.totalTax.toFixed(2), '', '']]));
    audit_('รายงาน ภ.ง.ด.1', res.fileName);
  }
  return res;
}

/** Yearly totals per person: periods labelled with that year (pay month). */
function yearTotals_(year, staffId) {
  var last = {};
  readTable_('Payslips').forEach(function (sl) {
    if (String(sl.period).substr(0, 4) !== String(year)) return;
    if (staffId && sl.staff_id !== String(staffId)) return;
    last[sl.staff_id + '|' + sl.period] = sl;
  });
  var by = {};
  Object.keys(last).forEach(function (k) {
    var sl = last[k], n = slipNumbers_(sl);
    var t = by[sl.staff_id] || (by[sl.staff_id] = { staff_id: sl.staff_id, company: sl.company_code, income: 0, tax: 0, sso: 0, months: 0 });
    t.income += n.taxable; t.tax += n.tax; t.sso += n.sso; t.months++;
    if (sl.company_code) t.company = sl.company_code;
  });
  return Object.keys(by).map(function (k) { var t = by[k]; t.income = money(t.income); t.tax = money(t.tax); t.sso = money(t.sso); return t; });
}

function cert50Html_(t, staff, company, year, docNo) {
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]; }); }
  function baht(x) { return (+x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  var box = 'border:1px solid #333;padding:8px 10px;margin-bottom:8px';
  return '<html><head><meta charset="utf-8"><style>body{font-family:"Sarabun",Tahoma,sans-serif;font-size:11pt;margin:24px}' +
    'table{border-collapse:collapse;width:100%}td,th{border:1px solid #333;padding:5px 6px}th{background:#eee}.n{text-align:right}.s{font-size:9pt;color:#444}</style></head><body>' +
    '<div style="text-align:center;font-weight:bold;font-size:14pt">หนังสือรับรองการหักภาษี ณ ที่จ่าย</div>' +
    '<div style="text-align:center">ตามมาตรา 50 ทวิ แห่งประมวลรัษฎากร</div><div style="text-align:right">เลขที่ ' + esc(docNo) + '</div>' +
    '<div style="' + box + '"><b>ผู้มีหน้าที่หักภาษี ณ ที่จ่าย</b><br>ชื่อ ' + esc(company.name) + '<br>เลขประจำตัวผู้เสียภาษีอากร ' + esc(company.tax_id || '-') +
    '<br>ที่อยู่ ' + esc(company.address || '-') + '</div>' +
    '<div style="' + box + '"><b>ผู้ถูกหักภาษี ณ ที่จ่าย</b><br>ชื่อ ' + esc(staff.name) + '<br>เลขประจำตัวผู้เสียภาษีอากร (เลขบัตรประชาชน) ' + esc(staff.id_card || '-') +
    '<br>ที่อยู่ ' + esc(staff.address || '-') + '</div>' +
    '<div style="margin-bottom:8px">ลำดับที่ในแบบ: (1) ภ.ง.ด.1ก</div>' +
    '<table><tr><th>ประเภทเงินได้พึงประเมินที่จ่าย</th><th>ปีภาษีที่จ่าย</th><th class="n">จำนวนเงินที่จ่าย</th><th class="n">ภาษีที่หักและนำส่งไว้</th></tr>' +
    '<tr><td>1. เงินเดือน ค่าจ้าง เบี้ยเลี้ยง โบนัส ฯลฯ ตามมาตรา 40 (1)</td><td>' + year + '</td><td class="n">' + baht(t.income) + '</td><td class="n">' + baht(t.tax) + '</td></tr>' +
    '<tr><th colspan="2">รวมเงินที่จ่ายและภาษีที่หักนำส่ง</th><th class="n">' + baht(t.income) + '</th><th class="n">' + baht(t.tax) + '</th></tr></table>' +
    '<p>เงินที่จ่ายเข้ากองทุนประกันสังคม ' + baht(t.sso) + ' บาท</p>' +
    '<p>ผู้จ่ายเงิน: (1) หัก ณ ที่จ่าย</p>' +
    '<p style="margin-top:40px;text-align:center">ลงชื่อ ...................................................... ผู้จ่ายเงิน<br>วันที่ ........ / ........ / ........</p>' +
    '<p class="s">ข้อมูลรวมจากสลิปเงินเดือน ' + t.months + ' เดือนของปี ' + year + ' (รอบตามเดือนที่จ่าย) ไม่รวมค่าชดเชยเลิกจ้าง ตรวจสอบกับแบบฟอร์มของกรมสรรพากรก่อนใช้</p>' +
    '</body></html>';
}

/** 50 ทวิ for one person (staffId) or everybody (''), PDF files in Drive "HR Payslips/50ทวิ <year>". */
function apiCert50(year, staffId, companyCode) {
  requireUser_();
  if (!/^\d{4}$/.test(String(year))) throw new Error('ปีไม่ถูกต้อง');
  var staff = {};
  readTable_('Staff').forEach(function (s) { staff[s.id] = s; });
  var list = yearTotals_(year, staffId).filter(function (t) { return !companyCode || t.company === companyCode; });
  if (!list.length) throw new Error('ไม่มีสลิปของปี ' + year);
  var root = slipRoot_();
  var it = root.getFoldersByName('50ทวิ ' + year);
  var folder = it.hasNext() ? it.next() : root.createFolder('50ทวิ ' + year);
  var out = list.map(function (t, i) {
    var s = staff[t.staff_id] || { name: t.staff_id };
    var docNo = year + '-' + ('000' + (i + 1)).slice(-4);
    var html = cert50Html_(t, s, companyOf_(t.company || s.company_code), year, docNo);
    var name = '50ทวิ_' + year + '_' + (s.emp_code || s.id) + '.pdf';
    var file = folder.createFile(Utilities.newBlob(html, 'text/html', 'c.html').getAs('application/pdf').setName(name));
    return { name: s.name, income: t.income, tax: t.tax, sso: t.sso, months: t.months, url: 'https://drive.google.com/file/d/' + file.getId() + '/view' };
  });
  audit_('ออก 50 ทวิ', year + ' ' + out.length + ' ใบ');
  return out;
}

/* ------------------------------------------------------------------ loans */

function apiLoans(staffId) {
  requireUser_();
  var c = config_();
  var period = periodOf(todayIso_(), num_(c, 'cycle_start_day', 26));
  var names = {};
  readTable_('Staff').forEach(function (s) { names[s.id] = s.name; });
  return readTable_('Loans').filter(function (l) { return !staffId || l.staff_id === String(staffId); }).map(function (l) {
    var inst = +l.installment || +l.amount;
    var k = monthsBetween_(l.start_period, period);
    var paid = l.status === 'ปิด' ? +l.amount : Math.min(+l.amount, Math.max(0, k) * inst);
    l.name = names[l.staff_id] || l.staff_id;
    l.left = money(+l.amount - paid);
    return l;
  });
}

function apiSaveLoan(f) {
  var me = requireUser_();
  var amount = parseFloat(String(f.amount).replace(/,/g, '')), inst = parseFloat(String(f.installment || f.amount).replace(/,/g, ''));
  if (!f.staff_id) throw new Error('เลือกพนักงาน');
  if (!(amount > 0) || !(inst > 0)) throw new Error('จำนวนเงินไม่ถูกต้อง');
  if (!/^\d{4}-\d{2}$/.test(f.start_period || '')) throw new Error('รอบเริ่มหักไม่ถูกต้อง (yyyy-mm)');
  assertOpenPeriod_(f.start_period);
  var rows = readTable_('Loans');
  appendObjects_('Loans', [{ id: nextId_(rows), staff_id: String(f.staff_id), kind: f.kind || 'เงินกู้', amount: amount, installment: Math.min(inst, amount),
    start_period: f.start_period, note: f.note || '', status: 'ผ่อนอยู่', created_at: nowText_(), by: me }]);
  audit_('เพิ่มเงินกู้/เบิกล่วงหน้า', f.staff_id + ' ' + amount);
  return true;
}

/** Stop the installments (paid off early or cancelled). */
function apiCloseLoan(id) {
  requireUser_();
  var l = readTable_('Loans').filter(function (r) { return r.id === String(id); })[0];
  if (!l) throw new Error('ไม่พบรายการ');
  l.status = 'ปิด';
  updateObject_('Loans', l);
  audit_('ปิดเงินกู้', id);
  return true;
}
