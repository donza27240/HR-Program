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
  // Slips made before the sso_employer column: employer = employee (same rate and cap).
  var ssoEmployer = sl.sso_employer !== '' && sl.sso_employer != null ? +sl.sso_employer : sso;
  var pvd = sl.pvd !== '' && sl.pvd != null ? +sl.pvd : sum(/^กองทุนสำรองเลี้ยงชีพ/);
  return { sso: money(sso), pvd: money(pvd), tax: money(tax), taxable: money(taxable), ssoBase: money(ssoBase), ssoEmployer: money(ssoEmployer), gross: money(+sl.gross), net: money(+sl.net) };
}

/** Month of payment 'yyyy-mm' of a slip period: a month is its own pay month, a week is paid on its pay day. */
function payMonth_(period) {
  return isWeekPeriod(period) ? payDate(period).substr(0, 7) : String(period);
}

/** Latest slip of each person and period, for slips paid from month `from` to month `to` ('yyyy-mm', both included). */
function slipsPaidBetween_(from, to) {
  var last = {};
  readTable_('Payslips').forEach(function (sl) {
    var m = payMonth_(sl.period);
    if (m >= from && m <= to) last[sl.staff_id + '|' + sl.period] = sl;
  });
  return Object.keys(last).map(function (k) { return last[k]; });
}

function splitName_(name) {
  var p = String(name || '').trim().split(/\s+/);
  return { first: p[0] || '', last: p.slice(1).join(' ') };
}

/** Slips of a period. A month also takes the weekly slips paid in it (paid = their pay date). */
function reportRows_(period, companyCode) {
  var staff = {};
  readTable_('Staff').forEach(function (s) { staff[s.id] = s; });
  var list = latestSlips_(period).map(function (sl) { return { sl: sl, paid: '' }; });
  if (!isWeekPeriod(period)) weeksPaidIn(period).forEach(function (w) {
    latestSlips_(w).forEach(function (sl) { list.push({ sl: sl, paid: payDate(w) }); });
  });
  return list.map(function (x) {
    var sl = x.sl, s = staff[sl.staff_id] || {};
    return { slip: sl, staff: s, company: sl.company_code || s.company_code || '', n: slipNumbers_(sl), paid: x.paid };
  }).filter(function (r) { return !companyCode || r.company === companyCode; });
}

/** One row per person: weekly slips of the month added together (social security is reported per month). */
function perPerson_(rows) {
  var by = {}, out = [];
  rows.forEach(function (r) {
    var k = r.slip.staff_id, t = by[k];
    if (!t) { by[k] = { slip: r.slip, staff: r.staff, company: r.company, n: { sso: r.n.sso, ssoBase: r.n.ssoBase, ssoEmployer: r.n.ssoEmployer } }; out.push(by[k]); return; }
    t.n.sso = money(t.n.sso + r.n.sso); t.n.ssoBase = money(t.n.ssoBase + r.n.ssoBase); t.n.ssoEmployer = money(t.n.ssoEmployer + r.n.ssoEmployer);
  });
  return out;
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

/** สปส.1-10 of one pay month: wage base, employee and employer contribution per person. */
function apiSsoReport(period, companyCode, save) {
  requireUser_();
  var rows = perPerson_(reportRows_(period, companyCode)).filter(function (r) { return r.n.sso > 0; }).map(function (r) {
    var nm = splitName_(r.staff.name || r.slip.name);
    return { id_card: r.staff.id_card || '', first: nm.first, last: nm.last, emp_code: r.staff.emp_code || '', company: r.company,
      wage: r.n.ssoBase, sso: r.n.sso, employer: r.n.ssoEmployer, problem: /^\d{13}$/.test(String(r.staff.id_card || '').replace(/\D/g, '')) ? '' : 'ไม่มีเลขบัตรประชาชน 13 หลัก' };
  });
  var tot = { wage: 0, sso: 0, employer: 0 };
  rows.forEach(function (r) { tot.wage += r.wage; tot.sso += r.sso; tot.employer += r.employer; });
  var res = { period: period, rows: rows, totalWage: money(tot.wage), totalEmployee: money(tot.sso), totalEmployer: money(tot.employer), total: money(tot.sso + tot.employer) };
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

/**
 * Social security over a range of pay months (quarter, year...): per person the months, wage base, employee and
 * employer contribution, and the totals of each pay month (what was sent to the fund).
 */
function apiSsoSummary(from, to, companyCode, save) {
  requireUser_();
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) throw new Error('ช่วงเดือนไม่ถูกต้อง');
  var staff = {};
  readTable_('Staff').forEach(function (s) { staff[s.id] = s; });
  var people = {}, months = {};
  slipsPaidBetween_(from, to).forEach(function (sl) {
    var s = staff[sl.staff_id] || {}, co = sl.company_code || s.company_code || '';
    if (companyCode && co !== companyCode) return;
    var n = slipNumbers_(sl);
    if (!n.sso && !n.ssoEmployer) return;
    var m = payMonth_(sl.period);
    var p = people[sl.staff_id] || (people[sl.staff_id] = { staff_id: sl.staff_id, emp_code: s.emp_code || s.scan_id || '', name: s.name || sl.name,
      id_card: s.id_card || '', company: co, months: {}, wage: 0, sso: 0, employer: 0 });
    p.months[m] = 1; p.wage += n.ssoBase; p.sso += n.sso; p.employer += n.ssoEmployer;
    var t = months[m] || (months[m] = { month: m, people: {}, wage: 0, sso: 0, employer: 0 });
    t.people[sl.staff_id] = 1; t.wage += n.ssoBase; t.sso += n.sso; t.employer += n.ssoEmployer;
  });
  var rows = Object.keys(people).map(function (k) {
    var p = people[k];
    return { emp_code: p.emp_code, name: p.name, id_card: p.id_card, company: p.company, months: Object.keys(p.months).length,
      wage: money(p.wage), sso: money(p.sso), employer: money(p.employer), total: money(p.sso + p.employer) };
  }).sort(function (a, b) { return a.emp_code < b.emp_code ? -1 : 1; });
  var byMonth = Object.keys(months).sort().map(function (k) {
    var t = months[k];
    return { month: k, count: Object.keys(t.people).length, wage: money(t.wage), sso: money(t.sso), employer: money(t.employer), total: money(t.sso + t.employer) };
  });
  var tot = { wage: 0, sso: 0, employer: 0 };
  rows.forEach(function (r) { tot.wage += r.wage; tot.sso += r.sso; tot.employer += r.employer; });
  var res = { from: from, to: to, rows: rows, byMonth: byMonth,
    total: { wage: money(tot.wage), sso: money(tot.sso), employer: money(tot.employer), all: money(tot.sso + tot.employer) } };
  if (save) {
    if (!rows.length) throw new Error('ไม่มียอดประกันสังคมในช่วงนี้');
    res.fileName = 'สรุปประกันสังคม_' + (companyCode || 'ทุกบริษัท') + '_' + from + '_ถึง_' + to + '.csv';
    res.url = saveCsv_(slipRoot_(), res.fileName, ['ลำดับ', 'รหัสพนักงาน', 'ชื่อ-สกุล', 'เลขบัตรประชาชน', 'จำนวนเดือน', 'ฐานค่าจ้างรวม', 'ลูกจ้างจ่าย', 'นายจ้างสมทบ', 'รวมนำส่ง'],
      rows.map(function (r, i) { return [i + 1, r.emp_code, r.name, String(r.id_card).replace(/\D/g, ''), r.months, r.wage.toFixed(2), r.sso.toFixed(2), r.employer.toFixed(2), r.total.toFixed(2)]; })
        .concat([['', '', 'รวม', '', '', res.total.wage.toFixed(2), res.total.sso.toFixed(2), res.total.employer.toFixed(2), res.total.all.toFixed(2)], []],
          [['', 'เดือนที่จ่าย', 'จำนวนคน', '', '', 'ฐานค่าจ้าง', 'ลูกจ้าง', 'นายจ้าง', 'รวมนำส่ง']],
          byMonth.map(function (m) { return ['', m.month, m.count, '', '', m.wage.toFixed(2), m.sso.toFixed(2), m.employer.toFixed(2), m.total.toFixed(2)]; })));
    audit_('สรุปประกันสังคม', res.fileName);
  }
  return res;
}

/** ภ.ง.ด.1: people with taxable pay in the month, with the tax withheld (also 0). */
function apiPnd1Report(period, companyCode, save) {
  requireUser_();
  var c = config_();
  var paid = payDate(period, c.pay_day);
  var rows = reportRows_(period, companyCode).filter(function (r) { return r.n.taxable > 0 && !isContractor(r.staff); }).map(function (r) {
    var nm = splitName_(r.staff.name || r.slip.name);
    return { id_card: r.staff.id_card || '', first: nm.first, last: nm.last, emp_code: r.staff.emp_code || '', company: r.company,
      paid_date: r.paid || paid, income: r.n.taxable, tax: r.n.tax };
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

/**
 * ภ.ง.ด.3 (contractors, income 40(8)) over pay months `from`..`to`: every payment with the rate and tax withheld,
 * totals per person and per pay month (what is sent to the Revenue Department by the 7th / 15th of the next month).
 */
function apiPnd3Report(from, to, companyCode, save) {
  requireUser_();
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) throw new Error('ช่วงเดือนไม่ถูกต้อง');
  var c = config_();
  var staff = {};
  readTable_('Staff').forEach(function (s) { staff[s.id] = s; });
  var lines = [], people = {}, months = {};
  slipsPaidBetween_(from, to).forEach(function (sl) {
    var s = staff[sl.staff_id] || {}, co = sl.company_code || s.company_code || '';
    if (!isContractor(s) || (companyCode && co !== companyCode)) return;
    var n = slipNumbers_(sl), m = payMonth_(sl.period);
    var paid = isWeekPeriod(sl.period) ? payDate(sl.period) : payDate(sl.period, c.pay_day);
    var nm = splitName_(s.name || sl.name);
    var l = { month: m, paid_date: paid, emp_code: s.emp_code || '', id_card: String(s.id_card || '').replace(/\D/g, ''), first: nm.first, last: nm.last,
      address: s.address || '', company: co, income: n.taxable, tax: n.tax, rate: n.taxable ? Math.round(n.tax / n.taxable * 1000) / 10 : 0 };
    lines.push(l);
    var p = people[sl.staff_id] || (people[sl.staff_id] = { emp_code: l.emp_code, name: s.name || sl.name, id_card: l.id_card, income: 0, tax: 0, count: 0 });
    p.income += l.income; p.tax += l.tax; p.count++;
    var t = months[m] || (months[m] = { month: m, count: 0, income: 0, tax: 0 });
    t.count++; t.income += l.income; t.tax += l.tax;
  });
  lines.sort(function (a, b) { return a.paid_date < b.paid_date ? -1 : a.paid_date > b.paid_date ? 1 : (a.emp_code < b.emp_code ? -1 : 1); });
  var rows = Object.keys(people).map(function (k) { var p = people[k]; p.income = money(p.income); p.tax = money(p.tax); return p; });
  var byMonth = Object.keys(months).sort().map(function (k) { var t = months[k]; t.income = money(t.income); t.tax = money(t.tax); return t; });
  var tot = { income: 0, tax: 0 };
  lines.forEach(function (l) { tot.income += l.income; tot.tax += l.tax; });
  var res = { from: from, to: to, lines: lines, rows: rows, byMonth: byMonth, totalIncome: money(tot.income), totalTax: money(tot.tax) };
  if (save) {
    if (!lines.length) throw new Error('ไม่มีรายการผู้รับจ้าง 40(8) ในช่วงนี้');
    res.fileName = 'ภงด3_' + (companyCode || 'ทุกบริษัท') + '_' + from + '_ถึง_' + to + '.csv';
    res.url = saveCsv_(slipRoot_(), res.fileName, ['ลำดับ', 'เลขประจำตัวผู้เสียภาษี', 'ชื่อ', 'นามสกุล', 'ที่อยู่', 'วันที่จ่าย', 'ประเภทเงินได้', 'อัตรา %', 'จำนวนเงินที่จ่าย', 'ภาษีที่หัก', 'เงื่อนไข', 'รหัสพนักงาน'],
      lines.map(function (l, i) { return [i + 1, l.id_card, l.first, l.last, l.address, l.paid_date, '40(8) ค่าจ้างทำของ', l.rate, l.income.toFixed(2), l.tax.toFixed(2), '1', l.emp_code]; })
        .concat([['', '', '', 'รวม', '', '', '', '', res.totalIncome.toFixed(2), res.totalTax.toFixed(2), '', '']]));
    audit_('รายงาน ภ.ง.ด.3', res.fileName);
  }
  return res;
}

/** Yearly totals per person: periods labelled with that year (pay month). */
function yearTotals_(year, staffId) {
  var last = {};
  readTable_('Payslips').forEach(function (sl) {
    // Year of payment: a weekly slip counts in the year of its pay day.
    if ((isWeekPeriod(sl.period) ? payDate(sl.period) : String(sl.period)).substr(0, 4) !== String(year)) return;
    if (staffId && sl.staff_id !== String(staffId)) return;
    last[sl.staff_id + '|' + sl.period] = sl;
  });
  var by = {};
  Object.keys(last).forEach(function (k) {
    var sl = last[k], n = slipNumbers_(sl);
    var t = by[sl.staff_id] || (by[sl.staff_id] = { staff_id: sl.staff_id, company: sl.company_code, income: 0, tax: 0, sso: 0, pvd: 0, months: 0 });
    t.income += n.taxable; t.tax += n.tax; t.sso += n.sso; t.pvd += n.pvd; t.months++;
    if (sl.company_code) t.company = sl.company_code;
  });
  return Object.keys(by).map(function (k) { var t = by[k]; t.income = money(t.income); t.tax = money(t.tax); t.sso = money(t.sso); t.pvd = money(t.pvd); return t; });
}

/** Amount in Thai words, e.g. 1688.66 -> 'หนึ่งพันหกร้อยแปดสิบแปดบาทหกสิบหกสตางค์'. */
function bahtText_(x) {
  var D = ['', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'], P = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];
  function words(n) {
    if (n >= 1000000) return words(Math.floor(n / 1000000)) + 'ล้าน' + words(n % 1000000);
    var s = String(n), out = '';
    for (var i = 0; i < s.length; i++) {
      var d = +s[i], pos = s.length - 1 - i;
      if (!d) continue;
      if (pos === 1 && d === 1) out += 'สิบ';
      else if (pos === 1 && d === 2) out += 'ยี่สิบ';
      else if (pos === 0 && d === 1 && s.length > 1) out += 'เอ็ด';
      else out += D[d] + P[pos];
    }
    return out;
  }
  var cents = Math.round(Math.abs(+x || 0) * 100), b = Math.floor(cents / 100), st = cents % 100;
  if (!cents) return 'ศูนย์บาทถ้วน';
  return (b ? words(b) + 'บาท' : '') + (st ? words(st) + 'สตางค์' : 'ถ้วน');
}

/**
 * 50 ทวิ laid out like the Revenue Department form (eRevenue "หนังสือรับรอง 13 หลัก"): two A4 pages, copy 1 (attach to
 * the tax return) and copy 2 (keep). Employees: row 1, 40(1), ภ.ง.ด.1ก. Contractors: row 5 (ค่าจ้างทำของ), ภ.ง.ด.3.
 */
function cert50Html_(t, staff, company, year, docNo) {
  var contractor = isContractor(staff);
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]; }); }
  function baht(x) { return (+x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function ck(on) { return '<span class="ck">' + (on ? '&#10003;' : '&nbsp;') + '</span>'; }
  function digits(id) {
    var d = String(id || '').replace(/\D/g, ''), g = [1, 4, 5, 2, 1], out = '', k = 0;
    g.forEach(function (n, gi) {
      out += (gi ? '<span class="dash">-</span>' : '');
      for (var i = 0; i < n; i++, k++) out += '<span class="dg">' + (d.length === 13 ? d[k] : '&nbsp;') + '</span>';
    });
    return '<span class="ids">' + out + '</span>';
  }
  function money2(x) { return +x ? baht(x) : ''; }
  var sig = signatureDataUrl_(company);
  var today = todayIso_().split('-');
  var issue = (+today[2]) + ' / ' + TH_MONTHS[+today[1] - 1] + ' / ' + (+today[0] + 543);
  var yearTh = +year + 543;
  // Income rows of the form; only one carries the numbers.
  var rows = [
    ['1. เงินเดือน ค่าจ้าง เบี้ยเลี้ยง โบนัส ฯลฯ ตามมาตรา 40 (1)', 0, !contractor],
    ['2. ค่าธรรมเนียม ค่านายหน้า ฯลฯ ตามมาตรา 40 (2)', 0], ['3. ค่าแห่งลิขสิทธิ์ ฯลฯ ตามมาตรา 40 (3)', 0],
    ['4. (ก) ดอกเบี้ย ฯลฯ ตามมาตรา 40 (4) (ก)', 0],
    ['(ข) เงินปันผล เงินส่วนแบ่งกำไร ฯลฯ ตามมาตรา 40 (4) (ข)', 1, null, true],
    ['(1) กรณีผู้ได้รับเงินปันผลได้รับเครดิตภาษี โดยจ่ายจากกำไรสุทธิของกิจการที่ต้องเสียภาษีเงินได้นิติบุคคลในอัตราดังนี้', 2, null, true],
    ['(1.1) อัตราร้อยละ 30 ของกำไรสุทธิ', 3], ['(1.2) อัตราร้อยละ 25 ของกำไรสุทธิ', 3], ['(1.3) อัตราร้อยละ 20 ของกำไรสุทธิ', 3],
    ['(1.4) อัตราอื่น ๆ (ระบุ).......... ของกำไรสุทธิ', 3],
    ['(2) กรณีผู้ได้รับเงินปันผลไม่ได้รับเครดิตภาษี เนื่องจากจ่ายจาก', 2, null, true],
    ['(2.1) กำไรสุทธิของกิจการที่ได้รับยกเว้นภาษีเงินได้นิติบุคคล', 3],
    ['(2.2) เงินปันผลหรือเงินส่วนแบ่งของกำไรที่ได้รับยกเว้นไม่ต้องนำมารวมคำนวณเป็นรายได้เพื่อเสียภาษีเงินได้นิติบุคคล', 3],
    ['(2.3) กำไรสุทธิส่วนที่ได้หักผลขาดทุนสุทธิยกมาไม่เกิน 5 ปี ก่อนรอบระยะเวลาบัญชีปีปัจจุบัน', 3],
    ['(2.4) กำไรที่รับรู้ทางบัญชีโดยวิธีส่วนได้เสีย (equity method)', 3], ['(2.5) อื่น ๆ (ระบุ)..........', 3],
    ['5. การจ่ายเงินได้ที่ต้องหักภาษี ณ ที่จ่าย ตามคำสั่งกรมสรรพากรที่ออกตามมาตรา 3 เตรส เช่น รางวัล ส่วนลดหรือประโยชน์ใด ๆ เนื่องจากการส่งเสริมการขาย รางวัลในการประกวด การแข่งขัน การชิงโชค ค่าแสดงของนักแสดงสาธารณะ ค่าจ้างทำของ ค่าโฆษณา ค่าเช่า ค่าขนส่ง ค่าบริการ ค่าเบี้ยประกันวินาศภัย ฯลฯ' +
      (contractor ? ' <b>(ค่าจ้างทำของ ตามมาตรา 40 (8))</b>' : ''), 0, contractor],
    ['6. อื่น ๆ (ระบุ)..........', 0]
  ];
  var css = '@page{size:A4;margin:6mm 9mm}body{font-family:"Sarabun",Tahoma,sans-serif;font-size:7.6pt;line-height:1.12;color:#000;margin:0;font-weight:bold}' +
    '.page{page-break-after:always}.page:last-child{page-break-after:auto}table{border-collapse:collapse;width:100%;font-size:inherit}' +
    '.frame{border:1.2px solid #000;border-radius:6px;padding:3px 8px;margin-top:3px}.s{font-size:7.2pt;font-weight:normal}' +
    '.ck{display:inline-block;width:10px;height:10px;border:1px solid #000;text-align:center;line-height:10px;font-size:8pt;margin:0 4px 0 8px;vertical-align:middle}' +
    '.dg{display:inline-block;width:11px;height:13px;border:1px solid #000;margin-left:-1px;text-align:center;line-height:13px}.dash{padding:0 2px}.ids{white-space:nowrap}' +
    '.fill{border-bottom:1px dotted #000;padding:0 4px;display:inline-block;min-width:44px}.inc td,.inc th{border:1px solid #000;padding:1px 5px;vertical-align:top}.inc th{font-weight:bold;text-align:center}' +
    '.inc .n{text-align:right;white-space:nowrap}.inc .nb{border-top:none;border-bottom:none}';
  function page(copy) {
    var h = '<div class="page">';
    h += '<table><tr><td style="width:70%"><div>' + ck(copy === 1) + '<b>ฉบับที่ 1</b> <span class="s">(สำหรับผู้ถูกหักภาษี ณ ที่จ่าย ใช้แนบพร้อมกับแบบแสดงรายการภาษี)</span></div>' +
      '<div>' + ck(copy === 2) + '<b>ฉบับที่ 2</b> <span class="s">(สำหรับผู้ถูกหักภาษี ณ ที่จ่าย เก็บไว้เป็นหลักฐาน)</span></div></td><td></td></tr></table>';
    h += '<div class="frame" style="text-align:center;position:relative"><div style="font-size:13pt">หนังสือรับรองการหักภาษี ณ ที่จ่าย</div><div>ตามมาตรา 50 ทวิ แห่งประมวลรัษฎากร</div>' +
      '<div style="position:absolute;right:8px;top:4px;text-align:left">เล่มที่ <span class="fill">' + esc(year) + '</span><br>เลขที่ <span class="fill">' + esc(docNo) + '</span></div></div>';
    h += '<div class="frame"><table><tr><td><b>ผู้มีหน้าที่หักภาษี ณ ที่จ่าย :</b></td><td style="text-align:right">เลขประจำตัวผู้เสียภาษีอากร (13 หลัก)* ' + digits(company.tax_id) + '</td></tr>' +
      '<tr><td colspan="2">ชื่อ <span class="fill">' + esc(company.name || '') + '</span><div class="s">(ให้ระบุว่าเป็น บุคคล นิติบุคคล บริษัท สมาคม หรือคณะบุคคล)</div></td></tr>' +
      '<tr><td colspan="2">ที่อยู่ <span class="fill">' + esc(company.address || '') + '</span><div class="s">(ให้ระบุ ชื่ออาคาร/หมู่บ้าน ห้องเลขที่ ชั้นที่ เลขที่ ตรอก/ซอย หมู่ที่ ถนน ตำบล/แขวง อำเภอ/เขต จังหวัด)</div></td></tr></table></div>';
    h += '<div class="frame"><table><tr><td><b>ผู้ถูกหักภาษี ณ ที่จ่าย :</b></td><td style="text-align:right">เลขประจำตัวผู้เสียภาษีอากร (13 หลัก)* ' + digits(staff.id_card) + '</td></tr>' +
      '<tr><td colspan="2">ชื่อ <span class="fill">' + esc(staff.name || '') + '</span><div class="s">(ให้ระบุว่าเป็น บุคคล นิติบุคคล บริษัท สมาคม หรือคณะบุคคล)</div></td></tr>' +
      '<tr><td colspan="2">ที่อยู่ <span class="fill">' + esc(staff.address || '') + '</span><div class="s">(ให้ระบุ ชื่ออาคาร/หมู่บ้าน ห้องเลขที่ ชั้นที่ เลขที่ ตรอก/ซอย หมู่ที่ ถนน ตำบล/แขวง อำเภอ/เขต จังหวัด)</div></td></tr></table>' +
      '<table style="margin-top:3px"><tr><td style="width:30%;vertical-align:top">ลำดับที่ <span class="dg" style="width:50px">&nbsp;</span> ในแบบ<div class="s">(ให้สามารถอ้างอิงหรือสอบยันกันได้ระหว่างลำดับที่ตามหนังสือรับรองฯ กับแบบยื่นรายการภาษีหักที่จ่าย)</div></td><td>' +
      ck(!contractor) + '(1) ภ.ง.ด.1ก ' + ck(false) + '(2) ภ.ง.ด.1ก พิเศษ ' + ck(false) + '(3) ภ.ง.ด.2 ' + ck(contractor) + '(4) ภ.ง.ด.3<br>' +
      ck(false) + '(5) ภ.ง.ด.2ก ' + ck(false) + '(6) ภ.ง.ด.3ก ' + ck(false) + '(7) ภ.ง.ด.53</td></tr></table></div>';
    h += '<table class="inc" style="margin-top:4px"><tr><th>ประเภทเงินได้พึงประเมินที่จ่าย</th><th style="width:13%">วัน เดือน<br>หรือปีภาษี ที่จ่าย</th><th style="width:15%">จำนวนเงินที่จ่าย</th><th style="width:15%">ภาษีที่หัก<br>และนำส่งไว้</th></tr>';
    rows.forEach(function (r) {
      var pad = [0, 14, 28, 44][r[1] || 0], on = r[2] === true;
      h += '<tr><td class="nb" style="padding-left:' + (5 + pad) + 'px">' + r[0] + '</td><td class="nb" style="text-align:center">' + (on ? 'ปี ' + yearTh : '') + '</td>' +
        '<td class="nb n">' + (on ? baht(t.income) : '') + '</td><td class="nb n">' + (on ? baht(t.tax) : '') + '</td></tr>';
    });
    h += '<tr><td colspan="2" style="text-align:right">รวมเงินที่จ่ายและภาษีที่หักนำส่ง</td><td class="n">' + baht(t.income) + '</td><td class="n">' + baht(t.tax) + '</td></tr>' +
      '<tr><td colspan="4">รวมเงินภาษีที่หักนำส่ง (ตัวอักษร) <span style="background:#e6e6e6;padding:1px 12px">' + bahtText_(t.tax) + '</span></td></tr></table>';
    h += '<div class="frame">เงินที่จ่ายเข้า กบข./กสจ./กองทุนสงเคราะห์ครูโรงเรียนเอกชน <span class="fill">&nbsp;</span> บาท &nbsp; กองทุนประกันสังคม <span class="fill">' +
      (contractor ? '&nbsp;' : money2(t.sso)) + '</span> บาท &nbsp; กองทุนสำรองเลี้ยงชีพ <span class="fill">' + (contractor ? '&nbsp;' : money2(t.pvd)) + '</span> บาท</div>';
    h += '<div class="frame"><b>ผู้จ่ายเงิน</b> ' + ck(true) + '(1) หัก ณ ที่จ่าย ' + ck(false) + '(2) ออกให้ตลอดไป ' + ck(false) + '(3) ออกให้ครั้งเดียว ' + ck(false) + '(4) อื่น ๆ (ระบุ)..........</div>';
    h += '<table style="margin-top:4px"><tr><td class="frame" style="width:38%;vertical-align:top"><b>คำเตือน</b> <span class="s">ผู้มีหน้าที่ออกหนังสือรับรองการหักภาษี ณ ที่จ่าย ฝ่าฝืนไม่ปฏิบัติตามมาตรา 50 ทวิ แห่งประมวลรัษฎากร ต้องรับโทษทางอาญาตามมาตรา 35 แห่งประมวลรัษฎากร</span></td>' +
      '<td style="width:2%"></td><td class="frame" style="text-align:center">ขอรับรองว่าข้อความและตัวเลขดังกล่าวข้างต้นถูกต้องตรงกับความจริงทุกประการ<br>' +
      'ลงชื่อ <span style="display:inline-block;width:150px;height:34px;border-bottom:1px dotted #000;vertical-align:bottom">' + (sig ? '<img src="' + sig + '" style="max-height:34px;max-width:150px">' : '') + '</span> ผู้จ่ายเงิน' +
      (company.signer_name ? '<br>(' + esc(company.signer_name) + ')' : '') + '<br>' + issue + '<div class="s">(วัน เดือน ปี ที่ออกหนังสือรับรองฯ)</div></td></tr></table>';
    h += '<div class="s" style="margin-top:4px">หมายเหตุ เลขประจำตัวผู้เสียภาษีอากร (13 หลัก)* หมายถึง 1. กรณีบุคคลธรรมดาไทย ให้ใช้เลขประจำตัวประชาชนของกรมการปกครอง ' +
      '2. กรณีนิติบุคคล ให้ใช้เลขทะเบียนนิติบุคคลของกรมพัฒนาธุรกิจการค้า 3. กรณีอื่น ๆ นอกเหนือจาก 1. และ 2. ให้ใช้เลขประจำตัวผู้เสียภาษีอากร (13 หลัก) ของกรมสรรพากร</div>' +
      '<div class="s">ระบบ HR: รวมจากสลิป ' + t.months + ' รอบ ปี ' + year + ' (ตามวันที่จ่าย)' + (contractor ? '' : ' ไม่รวมค่าชดเชยเลิกจ้าง') + '</div>';
    return h + '</div>';
  }
  return '<html><head><meta charset="utf-8"><style>' + css + '</style></head><body>' + page(1) + page(2) + '</body></html>';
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

/* ------------------------------------------------------------------ attendance acknowledgement */

var ATT_CSS = '@page{size:A4;margin:10mm 12mm}body{font-family:"Sarabun",Tahoma,sans-serif;font-size:9pt;line-height:1.25;color:#000;margin:0}' +
  'table{border-collapse:collapse;width:100%;font-size:inherit}.page{page-break-after:always}.page:last-child{page-break-after:auto}' +
  '.hd td{border:none;padding:0 0 2pt}.s{font-size:8pt;color:#333}' +
  '.title{text-align:center;font-size:13pt;font-weight:bold;margin:2pt 0 1pt}.sub{text-align:center;margin-bottom:4pt}' +
  '.info td{border:none;padding:1pt 0}.g{margin-top:3pt}.g th,.g td{border:0.75pt solid #444;padding:1.5pt 4pt}.g th{background:#e6e6e6}' +
  '.c{text-align:center}.sum{margin-top:4pt}.sum td{border:0.75pt solid #444;padding:3pt;text-align:center}' +
  '.decl{margin:6pt 0 8pt;line-height:1.45}.sig td{border:none;text-align:center;width:33%;line-height:1.7;vertical-align:top}';

var TH_DAYS = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
var TH_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];

function thaiDate_(iso) {
  var p = String(iso || '').split('-');
  return p.length === 3 ? (+p[2]) + ' ' + TH_MONTHS[+p[1] - 1] + ' ' + (+p[0] + 543) : '';
}

/** One A4 page per person: daily times of the period and signature lines. */
function attendanceHtml_(staff, company, sm, period, docNo) {
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]; }); }
  function t(m) { return m == null || m === '' ? '' : minToHHMM(((Math.round(m) % 1440) + 1440) % 1440); }
  function h(m) { return m ? hhmm(m) : ''; }
  var work = 0, off = 0, leave = 0, late = 0, lateMin = 0, ot = 0, net = 0;
  var rows = sm.days.map(function (d) {
    var p = d.date.split('-');
    var dow = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay();
    var hasTime = d.inMin != null || d.outMin != null;
    if (hasTime) work++;
    if (d.isOff && !hasTime) off++;
    if (d.leave) leave++;
    if (d.lateMin > 0 && d.arrivalGroup === 'สาย') { late++; lateMin += d.lateMin; }
    var dayOt = (d.otMin || 0) + (d.holidayOtMin || 0) + (d.manualOtMin || 0);
    ot += dayOt; net += d.netMin > 0 ? d.netMin : 0;
    var shift = d.isOff ? 'หยุด' : (d.shiftIn != null ? t(d.shiftIn) + '-' + t(d.shiftOut) : '');
    var note = [d.publicHoliday, d.leave, d.note].filter(function (x) { return x; }).join(' / ');
    var shade = d.isOff || d.publicHoliday ? ' style="background:#f1f1f1"' : '';
    return '<tr' + shade + '><td>' + (+p[2]) + '/' + (+p[1]) + '</td><td>' + TH_DAYS[dow] + '</td><td>' + esc(shift) + '</td>' +
      '<td class="c">' + t(d.inMin) + '</td><td class="c">' + t(d.outMin) + '</td><td class="c">' + h(d.netMin > 0 ? d.netMin : 0) + '</td>' +
      '<td class="c">' + (d.arrivalGroup === 'สาย' && d.lateMin ? d.lateMin : '') + '</td><td class="c">' + h(dayOt) + '</td>' +
      '<td>' + esc(note) + '</td><td></td></tr>';
  }).join('');
  var co = company || {};
  return '<div class="page">' +
    '<table class="hd"><tr><td><b style="font-size:12pt">' + esc(co.name || '') + '</b><br><span class="s">' + esc(co.address || '') + '</span></td>' +
    '<td style="text-align:right" class="s">เลขที่ ' + esc(docNo) + '</td></tr></table>' +
    '<div class="title">แบบรับรองเวลาทำงานของพนักงาน</div>' +
    '<div class="sub">รอบเงินเดือน ' + esc(period) + ' ระหว่างวันที่ ' + thaiDate_(sm.start) + ' ถึงวันที่ ' + thaiDate_(sm.end) + '</div>' +
    '<table class="info"><tr><td>ชื่อ-สกุล <b>' + esc(staff.name) + '</b></td><td>รหัสพนักงาน <b>' + esc(staff.emp_code || '-') + '</b></td><td>รหัสสแกน <b>' + esc(staff.scan_id || '-') + '</b></td></tr>' +
    '<tr><td>ตำแหน่ง ' + esc(staff.position || '-') + '</td><td>ฝ่าย ' + esc(staff.department || '-') + '</td><td>ประเภท ' + esc(staff.pay_type || '-') + '</td></tr></table>' +
    '<table class="g"><tr><th>วันที่</th><th>วัน</th><th>กะ</th><th>เข้า</th><th>ออก</th><th>ชม.สุทธิ</th><th>สาย (นาที)</th><th>OT (ชม.)</th><th>ลา / หมายเหตุ</th><th style="width:16%">พนักงานทักท้วง</th></tr>' +
    rows + '</table>' +
    '<table class="sum"><tr><td>วันที่มีเวลาทำงาน <b>' + work + '</b> วัน</td><td>วันหยุด <b>' + off + '</b> วัน</td><td>ลา <b>' + leave + '</b> วัน</td>' +
    '<td>มาสาย <b>' + late + '</b> ครั้ง (' + lateMin + ' นาที)</td><td>OT รวม <b>' + hhmm(ot) + '</b> ชม.</td></tr></table>' +
    '<p class="decl">ข้าพเจ้าได้ตรวจสอบวัน เวลาเข้า-ออกงาน วันลา และชั่วโมงทำงานล่วงเวลาข้างต้นแล้ว ' +
    '<b>&#9744; ถูกต้องครบถ้วน</b> &nbsp; <b>&#9744; ไม่ถูกต้อง</b> ตามที่ระบุในช่อง "พนักงานทักท้วง" ' +
    'และรับทราบว่าบริษัทจะใช้ข้อมูลนี้ในการคำนวณค่าจ้างของรอบเงินเดือนนี้</p>' +
    '<table class="sig"><tr>' +
    ['พนักงาน', 'หัวหน้างาน', 'ฝ่ายบุคคล'].map(function (r) {
      return '<td>ลงชื่อ ..........................................<br>(' + (r === 'พนักงาน' ? esc(staff.name) : '..........................................') + ')<br>' + r +
        '<br>วันที่ ........ / ........ / ........</td>';
    }).join('') + '</tr></table></div>';
}

/**
 * Attendance sheets to print and sign. One PDF, one page per person.
 * staffId '' = every active staff of the company ('' = all companies). File in Drive "HR Payslips/<period>".
 */
function apiAttendanceSheet(period, companyCode, staffId) {
  requireUser_();
  var ctx = loadContext_({ period: period });
  var list = ctx.staff.filter(function (s) {
    if (staffId) return s.id === String(staffId);
    return s.active !== '0' && (!companyCode || s.company_code === companyCode) && inPeriodKind_(s, period);
  });
  var pages = [], warn = [];
  list.forEach(function (s, i) {
    var sm = summaryFor_(s, period, ctx);
    if (!sm.days.length) return;
    if (sm.noData || sm.missingScan) warn.push(s.name + ' (' + sm.status.replace(/^ต้องตรวจสอบ: /, '') + ')');
    var company = ctx.companies.filter(function (c) { return c.code === s.company_code; })[0];
    pages.push(attendanceHtml_(s, company, sm, period, 'AT-' + period.replace('-', '') + '-' + ('000' + (pages.length + 1)).slice(-4)));
  });
  if (!pages.length) throw new Error('ไม่มีพนักงานที่มีวันทำงานในรอบ ' + period);
  var html = '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' + ATT_CSS +
    '</style></head><body>' + pages.join('') + '</body></html>';
  var name = 'รับรองเวลา_' + period + (staffId ? '_' + (list[0].emp_code || list[0].id) : (companyCode ? '_บริษัท' + companyCode : '_ทุกบริษัท')) + '.pdf';
  var file = slipFolder_(period).createFile(Utilities.newBlob(html, 'text/html', 'a.html').getAs('application/pdf').setName(name));
  audit_('ออกแบบรับรองเวลา', period + ' ' + pages.length + ' คน');
  return { count: pages.length, name: name, url: 'https://drive.google.com/file/d/' + file.getId() + '/view', warn: warn };
}
