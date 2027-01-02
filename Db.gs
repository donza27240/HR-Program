/**
 * Db.gs — sheet tables used as the database.
 *
 * Every table is one tab: row 1 = column names, data from row 2, all cells stored as plain text
 * (number format "@") so Google Sheets never turns "09:10" or "2026-04-01" into dates.
 * The tabs are created by setupHR(). Old tabs from the earlier prototype are not touched.
 */

var HR_SPREADSHEET_ID = ''; // optional: set only if the script is NOT bound to the spreadsheet

var TABLES = {
  Config: ['key', 'value', 'label'],
  ArrivalRules: ['from_min', 'label', 'group'],
  LeaveKinds: ['name', 'paid', 'quota_days', 'diligence_ok'],
  Companies: ['code', 'name', 'address', 'tax_id', 'bank_code', 'bank_account', 'signer_name', 'signature_file', 'audit_pass_score'],
  Staff: ['id', 'emp_code', 'scan_id', 'name', 'nickname', 'department', 'position', 'company_code', 'pay_type',
    'base_salary', 'daily_rate', 'email', 'sso', 'bank_account', 'start_date', 'end_date', 'active', 'level',
    'id_card', 'birth_date', 'phone', 'address', 'emergency_contact', 'contract_type', 'probation_end', 'manager_id', 'doc_folder_url',
    'bank_code', 'tax_allowance', 'end_reason', 'pvd_rate', 'pvd_employer_rate',
    'position_allowance', 'daily_allowance', 'diligence_bonus', 'wht_rate', 'work_days_week', 'worker_type', 'wht_mode'],
  SalaryLevels: ['level', 'base_salary'],
  LeaveAdjust: ['id', 'year', 'staff_id', 'leave_name', 'days', 'reason', 'by', 'at'],
  Days: ['key', 'staff_id', 'date', 'day_off', 'shift_in', 'shift_out', 'scan_in', 'scan_out', 'out_next_day',
    'scan_leave', 'scan_leave_min', 'fix_in', 'fix_out', 'fix_leave', 'fix_day_off', 'manual_ot_min', 'note', 'import_id',
    'plan_shift', 'plan_in', 'plan_out'],
  // Planned shifts (roster). plan_shift on Days = a code here, or OFF.
  Shifts: ['code', 'name', 'start', 'end'],
  // Public holidays. company_code blank = every company.
  Holidays: ['date', 'name', 'company_code'],
  // Closed pay periods: no more edits to days, pay items or slips of that period.
  PeriodLocks: ['period', 'locked_at', 'by'],
  // People who may log in to the back office (Auth.gs). role: admin | hr | viewer
  Users: ['email', 'name', 'role', 'active', 'added_at'],
  // Salary advances and loans. Paid back by installment from start_period. status: ผ่อนอยู่ | ปิด
  // Extra pay agreed per person (Staff page). kind: month | day | diligence (amount, amount2, amount3 = steps) | performance.
  StaffAllowances: ['id', 'staff_id', 'name', 'kind', 'amount', 'amount2', 'amount3', 'before_probation'],
  // HR decisions per monthly period: diligence อนุมัติ / งดจ่าย, performance งดจ่าย (with the step and amount at that time).
  BonusLog: ['id', 'period', 'staff_id', 'allowance_id', 'kind', 'step', 'amount', 'status', 'note', 'by', 'at'],
  // Audit score of a company in a monthly period; pass = score >= Companies.audit_pass_score.
  AuditScores: ['period', 'company_code', 'score', 'note', 'by', 'at'],
  // New staff fill in their own details through a one-person link (token stored as SHA-256 only); HR approves.
  // status: รอกรอก | รอตรวจ | อนุมัติ | ปฏิเสธ
  Registrations: ['id', 'token_hash', 'note', 'created_at', 'created_by', 'expires_at', 'status', 'submitted_at', 'data_json', 'staff_id', 'decided_by', 'decided_at', 'link'],
  // Withholding rate of a contractor (worker_type 40(8), wht_mode 'ask') confirmed by HR for one period. rate '' = none.
  WhtDecisions: ['period', 'staff_id', 'rate', 'by', 'at'],
  Loans: ['id', 'staff_id', 'kind', 'amount', 'installment', 'start_period', 'note', 'status', 'created_at', 'by'],
  PayItems: ['id', 'period', 'staff_id', 'kind', 'label', 'amount'],
  Payslips: ['id', 'created_at', 'doc_no', 'period', 'staff_id', 'name', 'gross', 'deductions', 'net', 'detail_json',
    'pdf_file_id', 'email_status', 'email_to', 'sent_at', 'company_code', 'taxable', 'tax', 'sso', 'sso_base', 'pvd', 'ewf', 'sso_employer'],
  ImportLog: ['id', 'at', 'file', 'employees', 'days', 'issues'],
  // type: leave | welfare | profile. status: รออนุมัติ | อนุมัติ | ไม่อนุมัติ | ยกเลิก
  Requests: ['id', 'type', 'staff_id', 'date_from', 'date_to', 'leave_name', 'welfare_name', 'amount', 'detail', 'status',
    'created_at', 'created_by', 'decided_by', 'decided_at', 'decision_note', 'period'],
  WelfareKinds: ['name', 'limit_per_year', 'note'],
  Jobs: ['id', 'title', 'company_code', 'department', 'openings', 'status', 'opened_at', 'note'],
  Candidates: ['id', 'job_id', 'name', 'phone', 'email', 'source', 'stage', 'interview_at', 'score', 'note', 'created_at', 'staff_id'],
  Onboarding: ['id', 'staff_id', 'item', 'done', 'done_at', 'by'],
  Reviews: ['id', 'staff_id', 'round', 'kpi_json', 'score', 'grade', 'reviewer', 'comment', 'created_at'],
  Trainings: ['id', 'staff_id', 'course', 'date', 'hours', 'cost', 'result', 'note'],
  // Company calendar events added by HR. company_code blank = every company. end_date blank = one day.
  Events: ['id', 'date', 'end_date', 'title', 'company_code', 'note', 'created_by', 'created_at'],
  Audit: ['at', 'user', 'action', 'detail']
};

// Values from Setting.md and the old Settings tab. HR edits them on the Settings page.
var DEFAULT_CONFIG = [
  ['break_min', '60', 'พักระหว่างวัน (นาที)'],
  ['min_net_min', '480', 'ชั่วโมงสุทธิขั้นต่ำที่ถือว่าปกติ (นาที)'],
  ['ot_min_threshold', '30', 'โอทีขั้นต่ำ: อยู่เลยเวลาเลิกกะตั้งแต่ (นาที)'],
  ['ot_break_after', '120', 'หักพักโอที เมื่อโอทีเกิน (นาที)'],
  ['ot_break_min', '20', 'นาทีพักที่หักจากโอที'],
  ['ot_round_min', '15', 'ปัดเศษโอทีต่อวันลงทีละ (นาที) ใส่ 1 = นับทุกนาที'],
  ['cycle_start_day', '26', 'วันเริ่มรอบเงินเดือน (วันที่ของเดือน)'],
  ['day_divisor', '30', 'ตัวหารค่าจ้างรายวัน (เงินเดือน ÷ ค่านี้)'],
  ['hours_per_day', '8', 'ชั่วโมงทำงานต่อวัน (คิดค่าจ้างต่อชั่วโมง)'],
  ['ot_rate', '1.5', 'อัตราโอทีวันทำงาน (เท่าของค่าจ้างต่อชั่วโมง)'],
  ['holiday_ot_rate', '3', 'อัตราโอทีวันหยุด (เท่าของค่าจ้างต่อชั่วโมง)'],
  ['holiday_work_rate', '1', 'ทำงานวันหยุด: จ่ายเพิ่มกี่เท่าของค่าจ้างต่อวัน (0 = ไม่จ่าย)'],
  ['pay_ot', '1', 'จ่ายเงินโอทีในสลิป (1 = จ่าย, 0 = ไม่จ่าย)'],
  ['public_holiday_rate', '2', 'ทำงานวันนักขัตฤกษ์: ได้ค่าจ้างวันนั้นรวมกี่เท่า (รายเดือนได้เพิ่ม เท่านี้ - 1)'],
  ['pay_daily_public_holiday', '1', 'พนักงานรายวันได้ค่าจ้างวันนักขัตฤกษ์ที่ไม่ได้มาทำ (1 = ได้, 0 = ไม่ได้)'],
  ['diligence_amount', '0', 'เบี้ยขยัน (บาท/เดือน) 0 = ไม่มี ได้เมื่อทำงานเต็มรอบ สายไม่เกินที่กำหนด และไม่ลา'],
  ['diligence_max_late', '0', 'เบี้ยขยัน: มาสายได้ไม่เกิน (ครั้ง/รอบ)'],
  ['diligence_allow_leave', 'ลาพักร้อน,วันลาพิเศษ (นักขัตฤกษ์)', 'เบี้ยขยัน: ประเภทลาที่ลาแล้วยังได้เบี้ย คั่นด้วย ,'],
  ['late_deduct_mode', '', 'หักมาสาย: ว่าง = ไม่หัก, minute = หักตามนาทีที่สาย (ค่าจ้างต่อนาที), time = หักครั้งละเท่ากัน'],
  ['late_deduct_rate', '0', 'หักมาสายครั้งละ (บาท) ใช้เมื่อเลือก time'],
  ['late_grace_min', '0', 'หักมาสาย: ยกเว้นนาทีแรกของแต่ละวัน'],
  ['annual_leave_name', 'ลาพักร้อน', 'ชื่อประเภทลาพักร้อน (จ่ายเงินวันคงเหลือเมื่อออกงาน)'],
  ['tax_auto', '1', 'คำนวณภาษีหัก ณ ที่จ่ายอัตโนมัติ (1 = คิด, 0 = ไม่คิด) ถ้าคีย์ภาษีเองในหน้าเงินเดือน ระบบใช้ค่าที่คีย์'],
  ['tax_personal_allowance', '60000', 'ภาษี: ลดหย่อนส่วนตัว (บาท/ปี)'],
  ['tax_expense_rate', '0.5', 'ภาษี: หักค่าใช้จ่าย (สัดส่วนของเงินได้)'],
  ['tax_expense_max', '100000', 'ภาษี: หักค่าใช้จ่ายสูงสุด (บาท/ปี)'],
  ['sso_rate', '0.05', 'อัตราประกันสังคม'],
  ['sso_max_base', '17000', 'ฐานเงินเดือนสูงสุดประกันสังคม (บาท)'],
  ['sso_max', '850', 'ประกันสังคมสูงสุด (บาท)'],
  ['sso_employer_rate', '0.05', 'ประกันสังคมฝั่งนายจ้างสมทบ (ใช้ฐานและเพดานเดียวกับลูกจ้าง)'],
  ['ewf_start_period', '2026-10', 'กองทุนสงเคราะห์ลูกจ้าง: เริ่มหักตั้งแต่รอบ (yyyy-mm)'],
  ['ewf_rate', '0.25', 'กองทุนสงเคราะห์ลูกจ้าง: ลูกจ้างจ่าย % ของเงินเดือน'],
  ['ewf_employer_rate', '0.25', 'กองทุนสงเคราะห์ลูกจ้าง: นายจ้างสมทบ % ของเงินเดือน'],
  ['ewf_min_staff', '10', 'กองทุนสงเคราะห์ลูกจ้าง: ใช้กับบริษัทที่มีพนักงานตั้งแต่กี่คน'],
  ['ewf_max_base', '0', 'กองทุนสงเคราะห์ลูกจ้าง: ฐานเงินเดือนสูงสุด (0 = ไม่มีเพดาน)'],
  ['ewf_skip_pvd', '1', 'สมาชิกกองทุนสำรองเลี้ยงชีพ ไม่ต้องจ่ายกองทุนสงเคราะห์ลูกจ้าง (1 = ใช่)'],
  ['pay_day', 'last', 'วันจ่ายเงิน (last = สิ้นเดือน หรือเลขวันที่)'],
  ['slip_folder_id', '', 'โฟลเดอร์ Drive เก็บสลิป (ว่าง = สร้างให้อัตโนมัติ)'],
  ['mail_sender_name', 'ฝ่ายบุคคล', 'ชื่อผู้ส่งอีเมล'],
  ['admin_emails', '', 'อีเมลผู้ดูแล HR ที่ใช้ระบบหลังบ้านได้ คั่นด้วย , (ว่าง = เจ้าของสคริปต์และผู้มีสิทธิ์แก้ชีท)'],
  ['onboarding_items', 'เซ็นสัญญาจ้าง,สำเนาบัตรประชาชน,สำเนาทะเบียนบ้าน,สมุดบัญชีธนาคาร,แจ้งเข้าประกันสังคม (สปส.1-03),ปฐมนิเทศ,รับชุดยูนิฟอร์ม,ลงทะเบียนเครื่องสแกนนิ้ว', 'เช็กลิสต์ปฐมนิเทศพนักงานใหม่ คั่นด้วย ,'],
  ['grade_scale', '90:A,80:B,70:C,60:D,0:E', 'เกณฑ์เกรดประเมิน (คะแนนขั้นต่ำ:เกรด)'],
  ['ess_enabled', '1', 'เปิดพอร์ทัลพนักงาน (ESS) 1 = เปิด, 0 = ปิด']
];

// Banks for the salary transfer file.
// Commercial banks registered in Thailand, then state (specialized) banks. Codes are short names, not bank-file formats.
var BANKS = [['KBANK', 'ธนาคารกสิกรไทย'], ['SCB', 'ธนาคารไทยพาณิชย์'], ['BBL', 'ธนาคารกรุงเทพ'], ['TTB', 'ธนาคารทหารไทยธนชาต (ttb)'],
  ['KTB', 'ธนาคารกรุงไทย'], ['BAY', 'ธนาคารกรุงศรีอยุธยา'], ['CIMBT', 'ธนาคารซีไอเอ็มบี ไทย'], ['UOBT', 'ธนาคารยูโอบี'],
  ['KKP', 'ธนาคารเกียรตินาคินภัทร'], ['TISCO', 'ธนาคารทิสโก้'], ['LHB', 'ธนาคารแลนด์ แอนด์ เฮ้าส์'], ['ICBCT', 'ธนาคารไอซีบีซี (ไทย)'],
  ['TCR', 'ธนาคารไทยเครดิต'], ['SCBT', 'ธนาคารสแตนดาร์ดชาร์เตอร์ด (ไทย)'], ['BOCT', 'ธนาคารแห่งประเทศจีน (ไทย)'], ['ANZT', 'ธนาคารเอเอ็นแซด (ไทย)'],
  ['SMTBT', 'ธนาคารซูมิโตโม มิตซุย ทรัสต์ (ไทย)'],
  ['GSB', 'ธนาคารออมสิน'], ['BAAC', 'ธนาคารเพื่อการเกษตรและสหกรณ์การเกษตร (ธ.ก.ส.)'], ['GHB', 'ธนาคารอาคารสงเคราะห์'],
  ['ISBT', 'ธนาคารอิสลามแห่งประเทศไทย'], ['SMEB', 'ธนาคารพัฒนาวิสาหกิจขนาดกลางและขนาดย่อมแห่งประเทศไทย (SME D Bank)']];

var DEFAULT_RULES = [
  ['-9999', 'มาก่อน 30 นาที', 'ปกติ'], ['-29', 'มาก่อน 10 นาที', 'ปกติ'], ['-9', 'มาก่อน 5 นาที', 'ปกติ'],
  ['-4', 'ตรงเวลา', 'ปกติ'], ['1', 'สาย 5 นาที', 'สาย'], ['6', 'สายภายใน 15 นาที', 'สาย'], ['16', 'สายมากกว่า 15 นาที', 'สาย']
];

var DEFAULT_LEAVE = [
  ['ลาป่วย (มีใบรับรองแพทย์)', '1', '30', ''], ['ลาป่วย (ไม่มีใบรับรองแพทย์)', '0', '', ''], ['ลากิจ', '1', '3', ''],
  ['ลาพักร้อน', '1', '6', ''], ['วันลาพิเศษ (นักขัตฤกษ์)', '1', '13', ''], ['ขาดงาน (หักเงิน)', '0', '', '']
];

// From the old SalaryLevels tab. Edit on the Settings page.
var DEFAULT_LEVELS = [['LEVEL1', '12000'], ['LEVEL2', '13000'], ['LEVEL3', '14000'], ['LEVEL4', '15000'], ['LEVEL5', '16000']];

// Examples from Company Working Time.md (05:00-22:00 in 2 shifts, 7-Eleven 24 h). Edit on the Settings page.
var DEFAULT_SHIFTS = [['A', 'กะเช้า', '05:00', '14:00'], ['B', 'กะบ่าย', '13:00', '22:00'], ['N', 'กะดึก', '22:00', '07:00']];

var DEFAULT_WELFARE = [['ค่ารักษาพยาบาล', '3000', ''], ['ค่าเล่าเรียนบุตร', '2000', ''], ['ช่วยงานแต่งงาน', '1000', 'ครั้งเดียว'], ['ช่วยงานศพ', '3000', '']];

var DEFAULT_COMPANIES = [
  ['1', 'บริษัท เจริญทรัพย์โชคไพศาล ปิโตรเลียม จำกัด', '', '', '', '', '', ''],
  ['2', 'บริษัท เจริญทรัพย์โชคไพศาล เบฟเรจ จำกัด', '', '', '', '', '', ''],
  ['3', 'บริษัท เจริญทรัพย์โชคไพศาล รีเทล จำกัด', '', '', '', '', '', '']
];

function ss_() {
  return HR_SPREADSHEET_ID ? SpreadsheetApp.openById(HR_SPREADSHEET_ID) : SpreadsheetApp.getActive();
}

/** Create missing tabs and default rows. Safe to run more than once. */
function setupHR() {
  var ss = ss_();
  if (ss.getSheetByName('Config')) requireUser_(); // after the first run, only back-office users may re-run it
  // The person who runs setupHR first (the owner, in the script editor) is always an admin of the login page.
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('owner_email')) props.setProperty('owner_email', String(Session.getEffectiveUser().getEmail() || '').toLowerCase());
  Object.keys(TABLES).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      var cols = TABLES[name].length;
      sh.getRange(1, 1, sh.getMaxRows(), cols).setNumberFormat('@');
      sh.getRange(1, 1, 1, cols).setValues([TABLES[name]]).setFontWeight('bold').setBackground('#e8edf4');
      sh.setFrozenRows(1);
    } else {
      // Upgrade: add columns that newer versions need, at the end of the header row.
      var cols = TABLES[name];
      var head = sh.getRange(1, 1, 1, cols.length).getDisplayValues()[0];
      for (var i = 0; i < cols.length; i++) {
        if (head[i] === cols[i]) continue;
        if (head[i] !== '') {
          throw new Error('ชีท ' + name + ' คอลัมน์ ' + (i + 1) + ' ควรเป็น "' + cols[i] + '" แต่เป็น "' + head[i] + '"');
        }
        sh.getRange(1, i + 1, sh.getMaxRows(), 1).setNumberFormat('@');
        sh.getRange(1, i + 1).setValue(cols[i]).setFontWeight('bold').setBackground('#e8edf4');
      }
    }
  });
  if (!readTable_('Config').length) appendRows_('Config', DEFAULT_CONFIG);
  else {
    var have = {};
    readTable_('Config').forEach(function (r) { have[r.key] = true; });
    var missing = DEFAULT_CONFIG.filter(function (r) { return !have[r[0]]; });
    if (missing.length) appendRows_('Config', missing);
  }
  if (!readTable_('ArrivalRules').length) appendRows_('ArrivalRules', DEFAULT_RULES);
  if (!readTable_('LeaveKinds').length) appendRows_('LeaveKinds', DEFAULT_LEAVE);
  if (!readTable_('Companies').length) appendRows_('Companies', DEFAULT_COMPANIES);
  if (!readTable_('SalaryLevels').length) appendRows_('SalaryLevels', DEFAULT_LEVELS);
  if (!readTable_('WelfareKinds').length) appendRows_('WelfareKinds', DEFAULT_WELFARE);
  if (!readTable_('Shifts').length) appendRows_('Shifts', DEFAULT_SHIFTS);
  migrateAllowances_();
  return 'ok';
}

/**
 * Move the fixed allowance columns of Staff (position_allowance, daily_allowance, diligence_bonus; Dec 2026)
 * into StaffAllowances rows, once, then clear them.
 */
function migrateAllowances_() {
  var rows = readTable_('StaffAllowances'), add = [];
  readTable_('Staff').forEach(function (s) {
    var list = [];
    if (+s.position_allowance) list.push({ name: 'ค่าตำแหน่ง', kind: 'month', amount: s.position_allowance, before_probation: '1' });
    if (+s.daily_allowance) list.push({ name: 'เบี้ยเลี้ยง', kind: 'day', amount: s.daily_allowance, before_probation: '1' });
    if (+s.diligence_bonus) list.push({ name: 'เบี้ยขยัน', kind: 'diligence', amount: s.diligence_bonus, amount2: s.diligence_bonus, amount3: s.diligence_bonus, before_probation: '0' });
    if (!list.length) return;
    list.forEach(function (a) { a.staff_id = s.id; a.id = String(nextId_(rows.concat(add))); add.push(a); });
    s.position_allowance = ''; s.daily_allowance = ''; s.diligence_bonus = '';
    updateObject_('Staff', s);
  });
  if (add.length) appendObjects_('StaffAllowances', add);
}

/* ------------------------------------------------------------------ table helpers */

function sheet_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('ไม่พบชีท ' + name + ' ให้รัน setupHR() อีกครั้ง (เมนู ระบบ HR > ตั้งค่าครั้งแรก)');
  return sh;
}

// Small tables read on almost every call. Kept in CacheService for CACHE_TTL seconds and dropped on every write
// through this script (and by onEdit for edits typed in the sheet). Edits that onEdit cannot see (deleting rows
// by hand) show up after CACHE_TTL at the latest.
var CACHED_TABLES = ['Config', 'ArrivalRules', 'LeaveKinds', 'Companies', 'SalaryLevels', 'Shifts', 'Holidays', 'Staff', 'PeriodLocks', 'Users'];
var CACHE_TTL = 300;

function tableCacheKey_(name) { return 'tbl_' + name + '_' + TABLES[name].length; }

function dropTableCache_(name) {
  if (CACHED_TABLES.indexOf(name) < 0) return;
  try { CacheService.getScriptCache().remove(tableCacheKey_(name)); } catch (e) { /* cache is only a speed-up */ }
}

/** Simple trigger: a value typed in a cached tab clears that tab's cache. */
function onEdit(e) {
  try { dropTableCache_(e.range.getSheet().getName()); } catch (err) { /* ignore */ }
}

/** All rows as objects. Each object also has _row (sheet row number). */
function readTable_(name) {
  var cols = TABLES[name];
  var cached = CACHED_TABLES.indexOf(name) >= 0;
  var vals = null;
  if (cached) {
    try { var hit = CacheService.getScriptCache().get(tableCacheKey_(name)); if (hit) vals = JSON.parse(hit); } catch (e) { vals = null; }
  }
  if (!vals) {
    var sh = sheet_(name);
    var n = sh.getLastRow() - 1;
    vals = n < 1 ? [] : sh.getRange(2, 1, n, cols.length).getDisplayValues();
    if (cached) {
      try { CacheService.getScriptCache().put(tableCacheKey_(name), JSON.stringify(vals), CACHE_TTL); } catch (e) { /* over 100 KB: not cached */ }
    }
  }
  return rowsToObjects_(cols, vals, 2);
}

function rowsToObjects_(cols, vals, firstRow) {
  var out = [];
  for (var i = 0; i < vals.length; i++) {
    if (vals[i].join('') === '') continue;
    var o = { _row: i + firstRow };
    for (var c = 0; c < cols.length; c++) o[cols[c]] = vals[i][c];
    out.push(o);
  }
  return out;
}

/**
 * Days rows with from <= date <= to (ISO). Reads the date column, then only the block of rows from the first to
 * the last matching row. Days is kept sorted by date by the importers, so the block is small.
 */
function readDays_(from, to) {
  var sh = sheet_('Days');
  var cols = TABLES.Days;
  var n = sh.getLastRow() - 1;
  if (n < 1) return [];
  var dates = sh.getRange(2, cols.indexOf('date') + 1, n, 1).getDisplayValues();
  var lo = -1, hi = -1;
  for (var i = 0; i < n; i++) {
    var d = dates[i][0];
    if (d >= from && d <= to) { if (lo < 0) lo = i; hi = i; }
  }
  if (lo < 0) return [];
  var vals = sh.getRange(2 + lo, 1, hi - lo + 1, cols.length).getDisplayValues();
  return rowsToObjects_(cols, vals, 2 + lo).filter(function (o) { return o.date >= from && o.date <= to; });
}

/** Every date in Days and the latest date with a clock-in, from two columns only. */
function daysDates_() {
  var sh = sheet_('Days');
  var cols = TABLES.Days;
  var n = sh.getLastRow() - 1;
  if (n < 1) return { dates: [], latestScan: '' };
  var dates = sh.getRange(2, cols.indexOf('date') + 1, n, 1).getDisplayValues();
  var scans = sh.getRange(2, cols.indexOf('scan_in') + 1, n, 1).getDisplayValues();
  var latest = '';
  for (var i = 0; i < n; i++) if (scans[i][0] && dates[i][0] > latest) latest = dates[i][0];
  return { dates: dates.map(function (r) { return r[0]; }).filter(function (d) { return d; }), latestScan: latest };
}

function toRow_(name, obj) {
  return TABLES[name].map(function (c) {
    var v = obj[c];
    return v === null || v === undefined ? '' : String(v);
  });
}

function appendRows_(name, rows) {
  if (!rows.length) return;
  dropTableCache_(name);
  var sh = sheet_(name);
  var start = sh.getLastRow() + 1;
  var cols = TABLES[name].length;
  ensureRows_(sh, start + rows.length - 1);
  var range = sh.getRange(start, 1, rows.length, cols);
  range.setNumberFormat('@');
  range.setValues(rows.map(function (r) {
    // Array rows shorter than the table (defaults written before newer columns) are padded with ''.
    if (Array.isArray(r)) { r = r.map(function (v) { return v == null ? '' : String(v); }); while (r.length < cols) r.push(''); return r; }
    return toRow_(name, r);
  }));
}

function appendObjects_(name, objs) {
  appendRows_(name, objs.map(function (o) { return toRow_(name, o); }));
}

function updateObject_(name, obj) {
  if (!obj._row) throw new Error('updateObject_ needs _row');
  dropTableCache_(name);
  var range = sheet_(name).getRange(obj._row, 1, 1, TABLES[name].length);
  range.setNumberFormat('@');
  range.setValues([toRow_(name, obj)]);
}

function deleteRow_(name, rowNumber) {
  dropTableCache_(name);
  sheet_(name).deleteRow(rowNumber);
}

/** Rewrite all data rows of a table at once (used by the importer for Days). */
function writeAll_(name, objs) {
  dropTableCache_(name);
  var sh = sheet_(name);
  var cols = TABLES[name].length;
  var old = sh.getLastRow() - 1;
  if (objs.length) {
    ensureRows_(sh, objs.length + 1);
    var range = sh.getRange(2, 1, objs.length, cols);
    range.setNumberFormat('@');
    range.setValues(objs.map(function (o) { return toRow_(name, o); }));
  }
  if (old > objs.length) sh.getRange(objs.length + 2, 1, old - objs.length, cols).clearContent();
}

function ensureRows_(sh, lastNeeded) {
  var max = sh.getMaxRows();
  if (lastNeeded > max) sh.insertRowsAfter(max, lastNeeded - max + 100);
}

function nextId_(rows) {
  var max = 0;
  rows.forEach(function (r) { var n = Number(r.id) || 0; if (n > max) max = n; });
  return max + 1;
}

function config_() {
  var c = {};
  readTable_('Config').forEach(function (r) { c[r.key] = r.value; });
  return c;
}

function num_(c, key, def) {
  var v = parseFloat(c[key]);
  return isNaN(v) ? def : v;
}

function audit_(action, detail) {
  var user = '';
  try { user = typeof CURRENT_USER !== 'undefined' && CURRENT_USER ? CURRENT_USER.email : Session.getActiveUser().getEmail(); } catch (e) { user = ''; }
  appendRows_('Audit', [[nowText_(), user || 'script', action, detail || '']]);
}

function nowText_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
}

function todayIso_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}
