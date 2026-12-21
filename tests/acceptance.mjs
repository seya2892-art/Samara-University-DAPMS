import fs from 'fs';
import path from 'path';
import initSqlJs from 'sql.js';

const BASE = 'http://127.0.0.1:3000';
const DEFAULT_PWD = process.env.DAPMS_DEFAULT_PASSWORD || 'Samara@2026';

const results = [];
function record(num, name, pass, detail = '') {
  results.push({ num, name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${String(num).padStart(2, '0')}] ${name}${detail ? ' — ' + detail : ''}`);
}

async function req(urlPath, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${BASE}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, text, json, headers: res.headers };
}

async function login(loginId, password = DEFAULT_PWD) {
  return req('/api/auth/login', { method: 'POST', body: { loginId, password } });
}

async function waitForHealth() {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await req('/api/health');
      if (r.status === 200 && r.json?.ok) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function openDb() {
  const SQL = await initSqlJs();
  const dbPath = path.resolve(process.cwd(), 'storage', 'dapms.sqlite');
  const buf = fs.readFileSync(dbPath);
  return new SQL.Database(buf);
}

function qOne(db, sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  let row = null;
  if (stmt.step()) row = stmt.getAsObject();
  stmt.free();
  return row;
}

function qAll(db, sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const out = [];
  while (stmt.step()) out.push(stmt.getAsObject());
  stmt.free();
  return out;
}

async function main() {
  const ready = await waitForHealth();
  if (!ready) {
    console.error('Server /api/health did not become ready.');
    process.exit(1);
  }

  let db = await openDb();

  // 1. Unauthenticated access blocked (no public dashboard / API)
  const unauthAdmin = await req('/api/dashboard/admin');
  const unauthStudents = await req('/api/students');
  const unauthBlocks = await req('/api/blocks');
  record(1, 'Unauthenticated API access blocked (401)', unauthAdmin.status === 401 && unauthStudents.status === 401 && unauthBlocks.status === 401, `admin=${unauthAdmin.status}, students=${unauthStudents.status}, blocks=${unauthBlocks.status}`);

  // 2. Login page contains no demo buttons or hardcoded passwords
  const loginSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/LoginView.tsx'), 'utf8');
  const hasNoDemo = !/DEMO_ACCOUNTS|quickFill|Samara@2026|Development Test Accounts/i.test(loginSrc);
  record(2, 'Login UI has no demo buttons or exposed passwords', hasNoDemo);

  // 3. Invalid credentials return 401
  const badLogin = await login('ADM-001', 'WrongPassword99');
  record(3, 'Invalid login rejected (401)', badLogin.status === 401, `status=${badLogin.status}`);

  // 4. Exact 3 roles only
  const roles = qAll(db, `SELECT name FROM roles ORDER BY id`).map((r) => r.name);
  record(4, 'Exactly 3 roles (admin, proctor, student)', roles.length === 3 && roles.join(',') === 'admin,proctor,student', `roles=${roles.join(',')}`);

  // 5. Exactly 69 staff accounts (1 ADM-001 + 68 PRC-001..PRC-068)
  const admCnt = qOne(db, `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id=u.role_id WHERE r.name='admin'`).c;
  const prcCnt = qOne(db, `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id=u.role_id WHERE r.name='proctor'`).c;
  const adm001 = qOne(db, `SELECT login_id FROM users WHERE login_id='ADM-001'`);
  record(5, '69 staff accounts (1 ADM-001 + 68 proctors)', admCnt === 1 && prcCnt === 68 && !!adm001, `admin=${admCnt}, proctors=${prcCnt}`);

  // 6. Admin login succeeds & returns user without password_hash
  const admLogin = await login('ADM-001');
  const admToken = admLogin.json?.token;
  record(6, 'Admin ADM-001 login succeeds without leaking password_hash', admLogin.status === 200 && !!admToken && !admLogin.text.includes('password_hash'));

  // 7. Exact 25 blocks (10 Female B1-B10, 15 Male B11-B25)
  const bSum = qOne(db, `SELECT COUNT(*) AS tot, SUM(CASE WHEN gender='Female' AND block_number BETWEEN 1 AND 10 THEN 1 ELSE 0 END) AS f, SUM(CASE WHEN gender='Male' AND block_number BETWEEN 11 AND 25 THEN 1 ELSE 0 END) AS m FROM blocks`);
  record(7, '25 blocks (10 Female B1–B10, 15 Male B11–B25)', bSum.tot === 25 && bSum.f === 10 && bSum.m === 15, `total=${bSum.tot}, F=${bSum.f}, M=${bSum.m}`);

  // 8. Exact Type A (10 blocks × 51 = 510) and Type B (15 blocks × 69 = 1,035)
  const typeA = qOne(db, `SELECT COUNT(*) AS b, SUM(total_dorms) AS d, SUM(total_beds) AS beds FROM blocks WHERE template_id=1`);
  const typeB = qOne(db, `SELECT COUNT(*) AS b, SUM(total_dorms) AS d, SUM(total_beds) AS beds FROM blocks WHERE template_id=2`);
  record(8, 'Type A (10×51=510) & Type B (15×69=1035)', typeA.b === 10 && typeA.d === 510 && typeB.b === 15 && typeB.d === 1035, `A=${typeA.b}/${typeA.d}, B=${typeB.b}/${typeB.d}`);

  // 9. Exact floors (75), dorms (1,545), special rooms (50), beds (9,270)
  const floors = qOne(db, `SELECT COUNT(*) AS c FROM floors`).c;
  const dorms = qOne(db, `SELECT COUNT(*) AS c FROM rooms WHERE room_type='dorm'`).c;
  const special = qOne(db, `SELECT COUNT(*) AS c FROM rooms WHERE room_type IN ('store','proctor_office')`).c;
  const beds = qOne(db, `SELECT COUNT(*) AS c FROM beds`).c;
  record(9, '75 floors, 1,545 dorms, 50 special rooms, 9,270 beds', floors === 75 && dorms === 1545 && special === 50 && beds === 9270, `F=${floors}, D=${dorms}, S=${special}, Beds=${beds}`);

  // 10. Proctor login & assigned block access (PRC-001 -> B1/B2 allowed, B12 denied)
  const prc1Login = await login('PRC-001');
  const prc1Token = prc1Login.json?.token;
  const b1 = qOne(db, `SELECT id FROM blocks WHERE block_code='B1'`).id;
  const b12 = qOne(db, `SELECT id FROM blocks WHERE block_code='B12'`).id;
  const okB1 = await req(`/api/blocks/${b1}`, { token: prc1Token });
  const denyB12 = await req(`/api/blocks/${b12}`, { token: prc1Token });
  record(10, 'Proctor RBAC: PRC-001 allowed B1 (200), denied B12 (403)', okB1.status === 200 && denyB12.status === 403, `B1=${okB1.status}, B12=${denyB12.status}`);

  // 11. Proctor denied Admin-only endpoints (settings, audit logs, proctors)
  const pSettings = await req('/api/settings', { token: prc1Token });
  const pAudit = await req('/api/audit-logs', { token: prc1Token });
  const pProctors = await req('/api/proctors', { token: prc1Token });
  record(11, 'Proctor denied Admin endpoints (403)', pSettings.status === 403 && pAudit.status === 403 && pProctors.status === 403);

  // 12. Student login accepts SU1901277, su1901277, and 1901277
  const sLog1 = await login('SU1901277');
  const sLog2 = await login('su1901277');
  const sLog3 = await login('1901277');
  const stuToken = sLog1.json?.token;
  record(12, 'Student ID login normalization (SU1901277/su1901277/1901277)', sLog1.status === 200 && sLog2.status === 200 && sLog3.status === 200 && sLog1.json.user.login_id === sLog3.json.user.login_id);

  // 13. Student denied Admin/Proctor endpoints and other students' records
  const sAdmin = await req('/api/dashboard/admin', { token: stuToken });
  const sProctor = await req('/api/dashboard/proctor', { token: stuToken });
  const otherStu = qOne(db, `SELECT id FROM students WHERE normalized_student_id='SU1501688'`).id;
  const sOther = await req(`/api/students/${otherStu}`, { token: stuToken });
  record(13, 'Student isolation: denied staff endpoints & other student record (403)', sAdmin.status === 403 && sProctor.status === 403 && sOther.status === 403);

  // 14. Student ID format validation rejects invalid IDs
  const badId1 = await req('/api/students', {
    method: 'POST',
    token: admToken,
    body: { student_id: 'ABC123', full_name: 'Bad Format', gender: 'Male', college: 'Eng', department: 'CS' },
  });
  const badId2 = await req('/api/students', {
    method: 'POST',
    token: admToken,
    body: { student_id: 'SU/1234/17', full_name: 'Bad Slash', gender: 'Male', college: 'Eng', department: 'CS' },
  });
  record(14, 'Invalid Student ID formats rejected (400)', badId1.status === 400 && badId2.status === 400, `ABC123=${badId1.status}, slash=${badId2.status}`);

  // 15. Duplicate normalized Student ID rejected (1901277 conflicts with SU1901277)
  const dupNorm = await req('/api/students', {
    method: 'POST',
    token: admToken,
    body: { student_id: '1901277', full_name: 'Duplicate Norm', gender: 'Male', college: 'Eng', department: 'CS' },
  });
  record(15, 'Duplicate normalized Student ID rejected (409)', dupNorm.status === 409, `status=${dupNorm.status}`);

  // 16. Auto entry_year extraction on canonical seeded records
  const s15 = qOne(db, `SELECT student_id, normalized_student_id, entry_year FROM students WHERE normalized_student_id='SU1501688'`);
  const s19 = qOne(db, `SELECT student_id, normalized_student_id, entry_year FROM students WHERE normalized_student_id='SU1901277'`);
  const s19u = qOne(db, `SELECT student_id, normalized_student_id, entry_year FROM students WHERE normalized_student_id='SU1901278'`);
  record(16, 'Auto entry_year extraction (SU1501688→2015, SU1901277→2019, 1901278→2019)', s15?.entry_year === 2015 && s19?.entry_year === 2019 && s19u?.student_id === '1901278' && s19u?.entry_year === 2019);

  // 17. Batch filter (?entry_year=2019) returns only 2019 E.C. students
  const batch2019 = await req('/api/students?entry_year=2019', { token: admToken });
  const all2019 = batch2019.status === 200 && batch2019.json.students.length > 0 && batch2019.json.students.every((s) => s.entry_year === 2019);
  const batchesPopulated = Array.isArray(batch2019.json?.filters?.batches) && batch2019.json.filters.batches.length >= 5;
  record(17, 'Batch filter by entry_year works from real DB rows', all2019 && batchesPopulated, `count=${batch2019.json?.students?.length}, batches=${batch2019.json?.filters?.batches?.join(',')}`);

  // 18. Gender/block enforcement (Female rejected in Male block B12)
  const gMismatch = await req('/api/students', {
    method: 'POST',
    token: admToken,
    body: { student_id: 'SU2099991', full_name: 'Gender Test', gender: 'Female', college: 'Eng', department: 'CS', block_id: b12 },
  });
  record(18, 'Gender-block mismatch rejected (Female in Male B12 → 400)', gMismatch.status === 400);

  // 19. Bed capacity & duplicate bed prevention (zero occupied conflicts in DB)
  const dupBeds = qOne(db, `SELECT COUNT(*) AS c FROM (SELECT bed_id FROM students WHERE bed_id IS NOT NULL AND status='Active' GROUP BY bed_id HAVING COUNT(*)>1)`).c;
  const overCap = qOne(db, `SELECT COUNT(*) AS c FROM (SELECT room_id FROM students WHERE room_id IS NOT NULL AND status='Active' GROUP BY room_id HAVING COUNT(*)>6)`).c;
  const genderViolations = qOne(db, `SELECT COUNT(*) AS c FROM students s JOIN blocks b ON b.id=s.block_id WHERE (s.gender='Female' AND b.block_number>10) OR (s.gender='Male' AND b.block_number<11)`).c;
  record(19, 'No duplicate beds, no >6 dorm occupancy, no gender mismatch in DB', dupBeds === 0 && overCap === 0 && genderViolations === 0);

  // 20. Unique nightly attendance constraint (no duplicate student+date)
  const dupAtt = qOne(db, `SELECT COUNT(*) AS c FROM (SELECT student_id, attendance_date FROM attendance_records GROUP BY student_id, attendance_date HAVING COUNT(*)>1)`).c;
  const badSess = qOne(db, `SELECT COUNT(*) AS c FROM attendance_records WHERE session!='Nightly'`).c;
  record(20, 'Only 1 Nightly session per student per day (DB enforced)', dupAtt === 0 && badSess === 0);

  // 21. All 5 attendance statuses represented & valid
  const statuses = qAll(db, `SELECT DISTINCT status FROM attendance_records`).map((r) => r.status).sort();
  record(21, 'All 5 attendance statuses stored properly', statuses.join(',') === 'Absent,Late,Permission,Present,Sick', `statuses=${statuses.join(',')}`);

  // 22. Warning engine: SU1501688 (5 Absent) has Active Warning
  const w15 = qOne(db, `SELECT sw.absence_count, sw.status FROM student_warnings sw JOIN students s ON s.id=sw.student_id WHERE s.normalized_student_id='SU1501688'`);
  record(22, 'Warning triggered: SU1501688 (5 Absent → Active)', w15?.absence_count === 5 && w15?.status === 'Active');

  // 23. Warning engine: SU1601420 (exactly 3 Absent) has NO Warning
  const s16Abs = qOne(db, `SELECT COUNT(*) AS c FROM attendance_records ar JOIN students s ON s.id=ar.student_id WHERE s.normalized_student_id='SU1601420' AND ar.status='Absent'`).c;
  const w16 = qOne(db, `SELECT COUNT(*) AS c FROM student_warnings sw JOIN students s ON s.id=sw.student_id WHERE s.normalized_student_id='SU1601420'`).c;
  record(23, 'Threshold boundary: SU1601420 (3 Absent → NO Warning)', s16Abs === 3 && w16 === 0, `abs=${s16Abs}, warnings=${w16}`);

  // 24. Warning engine: SU1901277 (Permission/Sick/Late only, 0 Absent) has NO Warning
  const s19Abs = qOne(db, `SELECT COUNT(*) AS c FROM attendance_records ar JOIN students s ON s.id=ar.student_id WHERE s.normalized_student_id='SU1901277' AND ar.status='Absent'`).c;
  const w19 = qOne(db, `SELECT COUNT(*) AS c FROM student_warnings sw JOIN students s ON s.id=sw.student_id WHERE s.normalized_student_id='SU1901277'`).c;
  record(24, 'Excused excluded: SU1901277 (Permission/Sick/Late → NO Warning)', s19Abs === 0 && w19 === 0, `abs=${s19Abs}, warnings=${w19}`);

  // 25. Warning notice issued for SU1702105 (Female B1) & printable endpoint works
  const w17 = qOne(db, `SELECT sw.id, sw.status, sw.notice_ref FROM student_warnings sw JOIN students s ON s.id=sw.student_id WHERE s.normalized_student_id='SU1702105'`);
  const noticeRes = w17 ? await req(`/api/warnings/${w17.id}/notice`, { token: admToken }) : { status: 404 };
  record(25, 'Official Warning Notice issued & readable (SU1702105)', w17?.status === 'Notice Issued' && noticeRes.status === 200 && noticeRes.json?.notice?.entry_year === 2017);

  // 26. Inventory balance CHECK (6,180 rows, 0 violations of Good+Damaged+Missing=Total)
  const invCnt = qOne(db, `SELECT COUNT(*) AS c FROM room_inventory`).c;
  const invBad = qOne(db, `SELECT COUNT(*) AS c FROM room_inventory WHERE good_quantity<0 OR damaged_quantity<0 OR missing_quantity<0 OR good_quantity+damaged_quantity+missing_quantity!=total_quantity`).c;
  record(26, 'Inventory balance invariant (6,180 rows, 0 violations)', invCnt === 6180 && invBad === 0, `rows=${invCnt}, bad=${invBad}`);

  // 27. API rejects inventory overflow & negative counts
  const invId = qOne(db, `SELECT id, total_quantity FROM room_inventory LIMIT 1`);
  const badInv1 = await req(`/api/inventory/${invId.id}`, { method: 'PUT', token: admToken, body: { damaged_quantity: invId.total_quantity + 1, missing_quantity: 0 } });
  const badInv2 = await req(`/api/inventory/${invId.id}`, { method: 'PUT', token: admToken, body: { damaged_quantity: -1, missing_quantity: 0 } });
  record(27, 'Inventory API rejects overflow and negative quantities (400)', badInv1.status === 400 && badInv2.status === 400);

  // 28. Facility issues include assigned_responsibility & proctor can report/view assigned block
  const issuesRes = await req('/api/facilities/issues', { token: admToken });
  const hasResp = issuesRes.status === 200 && issuesRes.json.issues.length > 0 && typeof issuesRes.json.issues[0].assigned_responsibility === 'string';
  record(28, 'Facility issues track assigned_responsibility', hasResp, `sample=${issuesRes.json?.issues?.[0]?.assigned_responsibility}`);

  // 29. CSV import preview validates Student ID regex, normalization duplicates, and entry_year
  const availB1 = qOne(db, `SELECT r.room_number, bd.bed_number FROM beds bd JOIN rooms r ON r.id=bd.room_id JOIN blocks b ON b.id=r.block_id WHERE b.block_code='B1' AND r.room_type='dorm' AND bd.status='available' ORDER BY r.room_number DESC, bd.bed_number DESC LIMIT 1`);
  const csvSample = [
    'student_id,full_name,gender,college,department,admission_status,block_code,room_number,bed_number',
    `SU2099001,Valid Prefixed,Female,Eng,CS,Regular,B1,${availB1.room_number},${availB1.bed_number}`,
    `1901277,Dup Normalized,Male,Eng,CS,Regular,B12,${availB1.room_number},${availB1.bed_number}`,
    `BAD-ID,Invalid Format,Male,Eng,CS,Regular,B12,${availB1.room_number},5`,
  ].join('\n');
  const prevRes = await req('/api/students/import/preview', { method: 'POST', token: admToken, body: { csv: csvSample } });
  const prevOk = prevRes.status === 200 && prevRes.json.validCount === 1 && prevRes.json.errorCount === 2 && prevRes.json.rows[0].entry_year === 2020;
  record(29, 'CSV import preview validates regex, normalized duplicates & entry_year', prevOk, `valid=${prevRes.json?.validCount}, errors=${prevRes.json?.errorCount}`);

  // 30. Exports work (students CSV, batch summary CSV, Excel .xls) with Entry Year header
  const expStu = await req('/api/export/students?format=csv', { token: admToken });
  const expBatch = await req('/api/export/batches?format=csv', { token: admToken });
  const expXls = await req('/api/export/warnings?format=xls', { token: admToken });
  record(30, 'Exports (CSV students, CSV batches, XLS warnings) return 200 with Entry Year', expStu.status === 200 && expStu.text.includes('Entry Year (E.C.)') && expBatch.status === 200 && expBatch.text.includes('2019') && expXls.status === 200);

  // 31. Forced password change on first login (1901278 has must_change_password=1)
  const firstLogin = await login('1901278');
  const firstTok = firstLogin.json?.token;
  const blockedDash = await req('/api/dashboard/student', { token: firstTok });
  const pwdChanged = firstLogin.status === 200 && firstLogin.json.user.must_change_password === true && blockedDash.status === 403 && blockedDash.json?.code === 'PASSWORD_CHANGE_REQUIRED';
  record(31, 'Forced password change blocks protected routes (403 PASSWORD_CHANGE_REQUIRED)', pwdChanged, `mustChange=${firstLogin.json?.user?.must_change_password}, dash=${blockedDash.status}/${blockedDash.json?.code}`);

  // 32. Complete forced password change flow & Admin reset back to default (with must_change_password=1)
  let flowOk = false;
  if (firstTok) {
    const chg = await req('/api/auth/change-password', { method: 'POST', token: firstTok, body: { currentPassword: DEFAULT_PWD, newPassword: 'NewTempPassword#99' } });
    const newTok = chg.json?.token;
    const oldTokAfter = await req('/api/dashboard/student', { token: firstTok });
    const unlocked = await req('/api/dashboard/student', { token: newTok });
    // Admin reset student back to default temporary password & must_change_password=1
    const s19uId = qOne(db, `SELECT id FROM students WHERE normalized_student_id='SU1901278'`).id;
    const rst = await req(`/api/students/${s19uId}/reset-password`, { method: 'POST', token: admToken, body: { new_password: DEFAULT_PWD } });
    const postReset = await req('/api/dashboard/student', { token: newTok });
    flowOk = chg.status === 200 && oldTokAfter.status === 401 && unlocked.status === 200 && rst.status === 200 && postReset.status === 401;
  }
  record(32, 'Password change unlocks access, revokes old tokens, and Admin reset re-locks', flowOk);

  // 33. Logout invalidates session token & audit logs recorded
  const tmpLogin = await login('PRC-002');
  const tmpTok = tmpLogin.json?.token;
  const logoutRes = await req('/api/auth/logout', { method: 'POST', token: tmpTok });
  const afterLogout = await req('/api/dashboard/proctor', { token: tmpTok });
  const auditRes = await req('/api/audit-logs', { token: admToken });
  const hasAudits = auditRes.status === 200 && auditRes.json.logs.some((l) => l.action === 'LOGIN_SUCCESS') && auditRes.json.logs.some((l) => l.action === 'LOGOUT') && auditRes.json.logs.some((l) => l.action === 'STUDENT_PASSWORD_RESET');
  record(33, 'Logout revokes session (401) & audit logs record security events', logoutRes.status === 200 && afterLogout.status === 401 && hasAudits);

  // 34. Three-role landing portal UI present (Admin login-only, Proctor & Student login/activate)
  const portalOk = /Admin \/ Head Proctor/.test(loginSrc) && /Register \/ Activate Account/.test(loginSrc) && /Public registration is disabled/i.test(loginSrc);
  record(34, 'Three-role landing portal UI (Admin login-only, Proctor/Student activate)', portalOk);

  // 35. Role-portal mismatch rejected (Student cannot sign in via Admin card)
  const wrongPortal = await req('/api/auth/login', { method: 'POST', body: { loginId: 'SU1901277', password: DEFAULT_PWD, expectedRole: 'admin' } });
  record(35, 'Role-portal mismatch rejected (403 ROLE_PORTAL_MISMATCH)', wrongPortal.status === 403 && wrongPortal.json?.code === 'ROLE_PORTAL_MISMATCH');

  // 36. Proctor activation: unapproved ID rejected (400), PRC-068 activates once (200), duplicate rejected (409)
  const badPrc = await req('/api/auth/activate/proctor', { method: 'POST', body: { proctorId: 'PRC-999', fullName: 'Fake', password: 'StrongPassword#1', confirmPassword: 'StrongPassword#1' } });
  const unactPrcLogin = await login('PRC-068');
  const prcAct = await req('/api/auth/activate/proctor', { method: 'POST', body: { proctorId: 'PRC-068', email: 'prc068@su.edu.et', password: 'Prc68Password#1', confirmPassword: 'Prc68Password#1' } });
  const prcDup = await req('/api/auth/activate/proctor', { method: 'POST', body: { proctorId: 'PRC-068', email: 'prc068@su.edu.et', password: 'Prc68Password#2', confirmPassword: 'Prc68Password#2' } });
  const prcNewLogin = await login('PRC-068', 'Prc68Password#1');
  if (prcNewLogin.json?.token) await req('/api/auth/logout', { method: 'POST', token: prcNewLogin.json.token });
  record(36, 'Proctor activation (PRC-999→400, unactivated→403, PRC-068→200, dup→409)', badPrc.status === 400 && unactPrcLogin.status === 403 && prcAct.status === 200 && prcDup.status === 409 && prcNewLogin.status === 200, `bad=${badPrc.status}, pre=${unactPrcLogin.status}, act=${prcAct.status}, dup=${prcDup.status}`);

  // 37. Student activation: unknown ID rejected (404), mismatch rejected (403), SU2001999 activates once (200), dup rejected (409)
  const badStu = await req('/api/auth/activate/student', { method: 'POST', body: { studentId: 'SU2099888', fullName: 'Ghost Student', gender: 'Male', password: 'StrongPassword#1', confirmPassword: 'StrongPassword#1' } });
  const misStu = await req('/api/auth/activate/student', { method: 'POST', body: { studentId: 'SU2001999', fullName: 'Wrong Name', gender: 'Male', password: 'StrongPassword#1', confirmPassword: 'StrongPassword#1' } });
  const stuAct = await req('/api/auth/activate/student', { method: 'POST', body: { studentId: '2001999', fullName: 'Abebe Kebede', gender: 'Male', password: 'Stu99Password#1', confirmPassword: 'Stu99Password#1' } });
  const stuDup = await req('/api/auth/activate/student', { method: 'POST', body: { studentId: 'SU2001999', fullName: 'Abebe Kebede', gender: 'Male', password: 'Stu99Password#2', confirmPassword: 'Stu99Password#2' } });
  const stuNewLogin = await login('SU2001999', 'Stu99Password#1');
  if (stuNewLogin.json?.token) await req('/api/auth/logout', { method: 'POST', token: stuNewLogin.json.token });
  record(37, 'Student activation (unknown→404, mismatch→403, 2001999→200, dup→409)', badStu.status === 404 && misStu.status === 403 && stuAct.status === 200 && stuDup.status === 409 && stuNewLogin.status === 200, `unk=${badStu.status}, mis=${misStu.status}, act=${stuAct.status}, dup=${stuDup.status}`);

  // 38. Inventory update records snapshot in inventory_history
  const invTarget = qOne(db, `SELECT id, damaged_quantity, missing_quantity, remarks FROM room_inventory LIMIT 1`);
  const invUpd = await req(`/api/inventory/${invTarget.id}`, { method: 'PUT', token: admToken, body: { damaged_quantity: invTarget.damaged_quantity, missing_quantity: invTarget.missing_quantity, remarks: 'Acceptance test snapshot' } });
  const invHist = await req(`/api/inventory/${invTarget.id}/history`, { token: admToken });
  record(38, 'Inventory update writes immutable inventory_history record', invUpd.status === 200 && invHist.status === 200 && invHist.json.history.length >= 1);

  // 39. Admin-only audited attendance correction preserves original status + reason
  const attSample = qOne(db, `SELECT id, status, remark FROM attendance_records LIMIT 1`);
  const prcTryCorr = await req('/api/attendance/correct', { method: 'POST', token: prc1Token, body: { attendance_id: attSample.id, new_status: 'Permission', reason: 'Proctor unauthorized attempt' } });
  const corrNoReason = await req('/api/attendance/correct', { method: 'POST', token: admToken, body: { attendance_id: attSample.id, new_status: attSample.status, reason: 'no' } });
  const corrOk = await req('/api/attendance/correct', { method: 'POST', token: admToken, body: { attendance_id: attSample.id, new_status: attSample.status, new_remark: attSample.remark || '', reason: 'Acceptance test audit verification' } });
  const corrList = await req('/api/attendance/corrections', { token: admToken });
  record(39, 'Audited attendance correction (Proctor→403, short reason→400, Admin→200)', prcTryCorr.status === 403 && corrNoReason.status === 400 && corrOk.status === 200 && corrList.status === 200 && corrList.json.corrections.length >= 1);

  // 40. Audit logs include user_role for security events
  const roleAudit = await req('/api/audit-logs', { token: admToken });
  const hasRoleAndAct = roleAudit.status === 200 && roleAudit.json.logs.every((l) => typeof l.user_role === 'string') && roleAudit.json.logs.some((l) => l.action === 'PROCTOR_ACCOUNT_ACTIVATED') && roleAudit.json.logs.some((l) => l.action === 'STUDENT_ACCOUNT_ACTIVATED') && roleAudit.json.logs.some((l) => l.action === 'ATTENDANCE_CORRECTED');
  record(40, 'Audit logs include user_role and activation/correction events', hasRoleAndAct);

  // Clean up test session for admin
  await req('/api/auth/logout', { method: 'POST', token: admToken });
  await req('/api/auth/logout', { method: 'POST', token: prc1Token });
  await req('/api/auth/logout', { method: 'POST', token: stuToken });

  db.close();

  const passed = results.filter((r) => r.pass).length;
  console.log(`\nSUMMARY: ${passed}/${results.length} passed`);
  if (passed !== results.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
