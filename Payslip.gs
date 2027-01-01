/**
 * Payslip.gs — payslip PDF (HTML converted to PDF, saved in Drive) and e-mail with MailApp.
 * MailApp quota: about 100 recipients/day on a free Gmail account, 1,500/day on Google Workspace.
 */

/**
 * Payslip layout: header with document no., employee card + work summary card, income card + deduction card,
 * net pay bar, notes, signatures, PDPA footer. Two-column parts are tables because the Drive PDF converter
 * does not support flexbox or grid.
 */
function slipHtml(staff, company, sm, docNo, payDay, sigUrl, ytd) {
  sigUrl = /^data:image\/(png|jpeg);base64,/.test(sigUrl || '') ? sigUrl : '';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]; }); }
  function baht(x) { return (+x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function d(iso) { return iso ? iso.substr(8, 2) + '/' + iso.substr(5, 2) + '/' + iso.substr(0, 4) : ''; }
  function line(label, value, sub, info) {
    return '<tr><td class="k' + (info ? ' nw' : '') + '">' + esc(label) + (sub ? '<div class="sub">' + esc(sub) + '</div>' : '') + '</td>' +
      '<td class="v"' + (info ? ' style="white-space:normal"' : '') + '>' + value + '</td></tr>';
  }
  function card(title, body, total) {
    return '<td class="card"><div class="ct">' + title + '</div><table class="ln">' + body + '</table>' +
      (total ? '<table class="tot"><tr><td>' + total[0] + '</td><td class="v">' + total[1] + '</td></tr></table>' : '') + '</td>';
  }
  function money(list) { return list.map(function (x) { return line(x[0], baht(x[1]), x[2]); }).join(''); }

  var where = [staff.position, staff.department].filter(String).join(' / ');
  var info = line('รหัส', esc(staff.emp_code || staff.scan_id), '', true) + line('ชื่อ-สกุล', esc(staff.name), '', true) +
    line('ตำแหน่ง', esc(where || '-'), '', true) + (staff.id_card ? line('เลขบัตรประชาชน', esc(idCardText_(staff.id_card)), '', true) : '');
  var work = line('วันที่มาทำงาน', sm.scanned + ' วัน');
  if (sm.holidayWork) work += line('ทำงานวันหยุด', sm.holidayWork + ' วัน');
  if (sm.publicHolidayWork) work += line('ทำงานวันนักขัตฤกษ์', sm.publicHolidayWork + ' วัน');
  var lk = sm.leaveByKind || {};
  Object.keys(lk).forEach(function (k) { work += line(k + (lk[k].paid ? ' (ไม่หักเงิน)' : ' (หักเงิน)'), lk[k].days + ' วัน'); });
  var otAll = sm.otMin + sm.manualOtMin + sm.holidayOtMin;
  if (otAll) work += line('โอที', hhmm(otAll) + ' ชม.');

  var tax = 0;
  sm.deducts.forEach(function (x) { if (/ภาษี/.test(x[0])) tax += +x[1]; });
  var chips = '<span class="chip">มาสาย ' + sm.lateCount + ' ครั้ง' + (sm.lateMin ? ' (' + sm.lateMin + ' นาที)' : '') + '</span>' +
    '<span class="chip">ภาษีหัก ณ ที่จ่าย: ' + (tax ? baht(tax) + ' บาท' : 'ไม่หัก') + '</span>';

  // A5 portrait (148 x 210 mm). Sizes in pt so print and PDF match. High contrast: near-black text, solid
  // mid-grey lines, no pale greys, so the slip stays sharp on a phone screen and on a cheap printer.
  // All text is bold: the Drive PDF converter has Sarabun Bold with Thai glyphs, but draws regular-weight Thai
  // in a fallback serif font (FreeSerif), which looks blurred and uneven.
  var css =
    '@page{size:148mm 210mm;margin:8mm}' +
    'body{font-family:"Sarabun","Noto Sans Thai",Tahoma,sans-serif;font-size:9.5pt;font-weight:bold;line-height:1.4;color:#000;margin:0}' +
    'table{border-collapse:collapse;width:100%;font-size:inherit;color:inherit}td{vertical-align:top}' +
    '.co{font-size:13pt;font-weight:bold;color:#0f2744}.subt{font-size:8pt;color:#333}' +
    '.doc{text-align:right;font-size:8pt;color:#333;white-space:nowrap}.doc b{font-size:10pt;color:#000}' +
    '.hr{border-bottom:1.5pt solid #0f2744;margin:5pt 0 7pt}' +
    '.period{font-size:10pt;font-weight:bold;margin-bottom:5pt}' +
    '.grid{border-collapse:separate;border-spacing:0 6pt;margin-top:-6pt}.grid td.gap{width:6pt;min-width:6pt;padding:0;font-size:1pt}' +
    '.card{width:49%;background:#fff;border:0.75pt solid #7a8696;border-radius:5pt;padding:5pt 7pt}' +
    '.ct{font-size:8pt;color:#0f2744;font-weight:bold;margin-bottom:2pt;border-bottom:0.75pt solid #0f2744;padding-bottom:2pt}' +
    '.ln td{padding:2.5pt 0;border-bottom:0.5pt solid #b5bec9}.ln tr:last-child td{border-bottom:none}' +
    '.k{color:#000}.k.nw{white-space:nowrap}.v{text-align:right;white-space:nowrap;padding-left:4pt;font-weight:bold}.sub{font-size:7pt;color:#333}' +
    '.tot{border-top:1pt solid #000;margin-top:3pt}.tot td{padding:3pt 0 0;font-weight:bold;font-size:9.5pt}' +
    // Net pay: black on white in a navy frame (no coloured bar: the Drive converter drops backgrounds).
    '.net{margin-top:0;border:1.5pt solid #0f2744}.net td{color:#000;padding:6pt 10pt;vertical-align:middle;font-size:11pt}' +
    '.net .a{text-align:right;font-size:16pt}' +
    '.ytd{margin-top:5pt;border:0.75pt solid #7a8696}.ytd td{width:33%;padding:3pt 8pt;font-size:8pt;vertical-align:top}.ytd td b{font-size:10pt}.ytd .h{color:#0f2744;border-bottom:0.75pt solid #7a8696;padding:2pt 8pt}' +
    '.chip{display:inline-block;border:0.75pt solid #2f6b45;color:#1d4d30;border-radius:8pt;padding:1pt 6pt;font-size:7.5pt;margin:5pt 4pt 0 0}' +
    '.sign td{width:50%;text-align:center;padding:22pt 6pt 0;font-size:8pt;vertical-align:bottom}.sign .l{border-top:0.75pt solid #000;padding-top:3pt}' +
    '.sign .im{padding-top:4pt}.sign img{height:32pt;max-width:150pt}' +
    '.pdpa{border:0.75pt solid #7a8696;border-radius:5pt;padding:4pt 7pt;font-size:7pt;color:#222;margin-top:8pt}';

  return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' + css + '</style></head><body>' +
    '<table><tr><td><div class="co">' + esc(company ? company.name : '') + '</div>' +
    '<div class="subt">ใบแจ้งรายได้และรายการหัก (สลิปเงินเดือน)</div>' +
    (company && company.address ? '<div class="subt">' + esc(company.address) + (company.tax_id ? ' เลขผู้เสียภาษี ' + esc(company.tax_id) : '') + '</div>' : '') +
    '</td><td class="doc">เลขที่เอกสาร<br><b>' + esc(docNo) + '</b><br>วันจ่าย ' + d(payDay) + '</td></tr></table>' +
    '<div class="hr"></div>' +
    '<div class="period">รอบเงินเดือน ' + d(sm.start) + ' - ' + d(sm.end) + '</div>' +
    '<table class="grid"><tr>' + card('ข้อมูลพนักงาน', info) + '<td class="gap">&nbsp;</td>' + card('สรุปการทำงานในรอบ', work) + '</tr>' +
    '<tr>' + card('รายได้', money(sm.incomes), ['รวมรายได้', baht(sm.gross)]) + '<td class="gap">&nbsp;</td>' +
    card('รายการหัก', sm.deducts.length ? money(sm.deducts) : line('ไม่มีรายการหัก', '-'), ['รวมรายการหัก', baht(sm.totalDeduct)]) + '</tr></table>' +
    '<table class="net"><tr><td>เงินได้สุทธิ</td><td class="a">' + baht(sm.net) + ' บาท</td></tr></table>' +
    (ytd ? '<table class="ytd"><tr><td class="h" colspan="3">ยอดสะสมปี ' + ytd.year + ' (ตามวันจ่าย ม.ค.-ธ.ค. รวมรอบนี้)</td></tr><tr>' +
      '<td>เงินได้ (ตาม 50 ทวิ)<br><b>' + baht(ytd.income) + '</b></td><td>ประกันสังคม<br><b>' + baht(ytd.sso) + '</b></td>' +
      '<td>ภาษีหัก ณ ที่จ่าย<br><b>' + baht(ytd.tax) + '</b></td></tr></table>' : '') +
    chips +
    '<table class="sign"><tr><td' + (sigUrl ? ' class="im"><img src="' + sigUrl + '">' : '>') +
    '<div class="l">' + (company && company.signer_name ? '(' + esc(company.signer_name) + ')<br>' : '') + 'ผู้บริหาร (ผู้มีอำนาจลงนาม)</div></td>' +
    '<td><div class="l">' + (company && company.signer_name ? '(' + esc(staff.name) + ')<br>' : '') + 'พนักงาน (ผู้รับเงิน)</div></td></tr></table>' +
    '<div class="pdpa">ข้อมูลข้างต้นถือเป็นข้อมูลส่วนบุคคล ห้ามเผยแพร่ต่อบุคคลภายในบริษัท ให้ยึดถือตามกฎระเบียบของบริษัทอย่างเคร่งครัด ' +
    'ผู้ใดฝ่าฝืน ไม่ว่าทางตรงหรือทางอ้อม ย่อมมีความผิดร้ายแรงตามโทษของบริษัท</div>' +
    '</body></html>';
}

var SIGNATURE_MAX_BYTES = 500 * 1024;

function signatureFolder_() {
  var root = slipRoot_();
  var it = root.getFoldersByName('ลายเซ็น');
  return it.hasNext() ? it.next() : root.createFolder('ลายเซ็น');
}

/** The company's signature as a data URL, '' if none or the file is gone. */
function signatureDataUrl_(company) {
  if (!company || !company.signature_file) return '';
  try {
    var blob = DriveApp.getFileById(company.signature_file).getBlob();
    return 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
  } catch (e) { return ''; }
}

/** Year-to-date by pay date (January to December): earlier slips of the year plus this one (sm). */
function slipYtd_(staffId, period, sm) {
  var year = payMonth_(period).substr(0, 4), last = {};
  readTable_('Payslips').forEach(function (sl) {
    if (sl.staff_id === String(staffId) && sl.period !== period && payMonth_(sl.period).substr(0, 4) === year) last[sl.period] = sl;
  });
  var t = { year: year, income: sm.taxable, sso: sm.sso, tax: sm.tax };
  Object.keys(last).forEach(function (p) {
    var n = slipNumbers_(last[p]);
    t.income += n.taxable; t.sso += n.sso; t.tax += n.tax;
  });
  t.income = money(t.income); t.sso = money(t.sso); t.tax = money(t.tax);
  return t;
}

function slipFolder_(period) {
  var root = slipRoot_();
  var it = root.getFoldersByName(period);
  return it.hasNext() ? it.next() : root.createFolder(period);
}

function slipRoot_() {
  var c = config_();
  var root;
  if (c.slip_folder_id) root = DriveApp.getFolderById(c.slip_folder_id);
  else {
    root = DriveApp.createFolder('HR Payslips');
    var row = readTable_('Config').filter(function (r) { return r.key === 'slip_folder_id'; })[0];
    row.value = root.getId();
    updateObject_('Config', row);
  }
  return root;
}

/** Create (or re-create) the slip of one staff member for one period. Returns the Payslips row. */
function createSlip_(staffId, period, ctx) {
  ctx = ctx || loadContext_({ period: period });
  var staff = ctx.staffById[staffId];
  assertOpenPeriod_(period);
  var sm = summaryFor_(staff, period, ctx);
  if (sm.status !== 'พร้อม') throw new Error(staff.name + ' ยังออกสลิปไม่ได้: ' + sm.status);
  var slips = readTable_('Payslips');
  var prev = slips.filter(function (s) { return s.period === period && s.staff_id === String(staffId); }).pop();
  // Monthly PS-yymm-0001, weekly PW-yymmdd-0001 (Monday of the week).
  var docNo = prev ? prev.doc_no : (isWeekPeriod(period) ? 'PW-' + period.substr(2).replace(/-/g, '') : 'PS-' + period.substr(2, 2) + period.substr(5, 2)) + '-' +
    ('000' + (1 + uniqueCount_(slips.filter(function (s) { return s.period === period; }).map(function (s) { return s.staff_id; })))).slice(-4);
  var company = ctx.companies.filter(function (x) { return x.code === staff.company_code; })[0];
  ctx._sig = ctx._sig || {}; // one Drive read per company in a batch
  if (company && !(company.code in ctx._sig)) ctx._sig[company.code] = signatureDataUrl_(company);
  var html = slipHtml(staff, company, sm, docNo, payDate(period, ctx.c.pay_day), company ? ctx._sig[company.code] : '', slipYtd_(staff.id, period, sm));
  var name = docNo + '_' + (staff.emp_code || staff.scan_id || staff.id) + '.pdf';
  var pdf = Utilities.newBlob(html, 'text/html', 'slip.html').getAs('application/pdf').setName(name);
  var file = slipFolder_(period).createFile(pdf);
  var row = {
    id: nextId_(slips), created_at: nowText_(), doc_no: docNo, period: period, staff_id: staff.id, name: staff.name,
    gross: sm.gross, deductions: sm.totalDeduct, net: sm.net,
    detail_json: JSON.stringify({ i: sm.incomes, d: sm.deducts }), pdf_file_id: file.getId(), sso_employer: sm.ssoEmployer,
    email_status: 'ยังไม่ส่ง', email_to: '', sent_at: '',
    company_code: staff.company_code, taxable: sm.taxable, tax: sm.tax, sso: sm.sso, sso_base: sm.ssoBase, pvd: sm.pvd, ewf: sm.ewf
  };
  appendObjects_('Payslips', [row]);
  audit_('สร้างสลิป', docNo + ' ' + staff.name + ' ' + period + ' สุทธิ ' + sm.net);
  return row;
}

function uniqueCount_(arr) {
  var seen = {};
  arr.forEach(function (x) { seen[x] = true; });
  return Object.keys(seen).length;
}

function sendSlip_(slip, ctx) {
  var staff = ctx.staffById[slip.staff_id];
  if (!staff.email) throw new Error(staff.name + ' ไม่มีอีเมล');
  var company = ctx.companies.filter(function (x) { return x.code === staff.company_code; })[0];
  var file = DriveApp.getFileById(slip.pdf_file_id);
  MailApp.sendEmail({
    to: staff.email,
    subject: 'สลิปเงินเดือน รอบ ' + slip.period + ' - ' + staff.name,
    body: 'เรียน คุณ' + staff.name + '\n\nแนบสลิปเงินเดือนรอบ ' + slip.period + ' เลขที่ ' + slip.doc_no +
      '\nเงินได้สุทธิ ' + (+slip.net).toLocaleString('en-US', { minimumFractionDigits: 2 }) + ' บาท\n\n' +
      (company ? company.name : '') + '\nฝ่ายบุคคล',
    name: ctx.c.mail_sender_name || 'ฝ่ายบุคคล',
    attachments: [file.getBlob()]
  });
  slip.email_status = 'ส่งแล้ว';
  slip.email_to = staff.email;
  slip.sent_at = nowText_();
  updateObject_('Payslips', slip);
  audit_('ส่งสลิปทางอีเมล', slip.doc_no + ' ถึง ' + staff.email);
}

/** 13-digit Thai ID card number as 1-2345-67890-12-3; anything else as typed. */
function idCardText_(v) {
  var d = String(v).replace(/\D/g, '');
  return d.length === 13 ? d[0] + '-' + d.substr(1, 4) + '-' + d.substr(5, 5) + '-' + d.substr(10, 2) + '-' + d[12] : String(v);
}
