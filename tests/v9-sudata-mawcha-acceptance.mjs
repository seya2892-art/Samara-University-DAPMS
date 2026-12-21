// v9 Acceptance Test Suite: Shared SU_DATA + Mawcha (መውጫ) Gate Exit Pass Module
// Run against the live dev server (port 3000) using a clean snapshot backup before running.

const BASE = process.env.DAPMS_TEST_URL || 'http://127.0.0.1:3000';
let passed = 0;
let failed = 0;

function assert(cond, label, detail = '') {
  if (cond) {
    passed++;
    console.log(`  PASS  ${label}`);
  } else {
    failed++;
    console.error(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`);
  }
}

async function req(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => null) : await res.text().catch(() => '');
  return { status: res.status, headers: res.headers, data };
}

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

async function main() {
  console.log('=== DAPMS v9 SU_DATA & Mawcha Acceptance Tests ===');

  // 1. Health check
  const health = await req('/api/health');
  assert(health.status === 200 && health.data?.ok === true, 'Health endpoint ready');

  // 2. Public SU_DATA & catalog checks
  const suRes = await req('/api/public/su-data');
  assert(suRes.status === 200, 'GET /api/public/su-data returns 200');
  const suData = suRes.data?.SU_DATA || suRes.data || {};
  const colleges = suData.colleges || [];
  assert(colleges.length === 7, 'SU_DATA exposes exact 7 colleges', `got ${colleges.length}`);
  const eng = colleges.find((c) => c.code === 'ENG' || c.name === 'Engineering & Technology');
  assert(eng && (eng.departments || []).length === 6, 'Engineering & Technology has exact 6 departments', `got ${eng?.departments?.length}`);
  const othersEmpty = colleges.filter((c) => c.name !== 'Engineering & Technology').every((c) => (c.departments || []).length === 0);
  assert(othersEmpty, 'Other 6 colleges have no invented departments');
  const progs = suData.programs || [];
  assert(
    JSON.stringify(progs) === JSON.stringify(['BSc/BA Degree', 'MSc/MA', 'Diploma / TVET', 'Remediation']),
    'Exact 4 programs returned',
    JSON.stringify(progs)
  );
  const statuses = (suData.admissionStatuses || []).map((s) => s.name);
  assert(
    JSON.stringify(statuses) === JSON.stringify(['Regular', 'Extension', 'Summer', 'Weekend', 'Remediation']),
    'Exact 5 admission statuses returned',
    JSON.stringify(statuses)
  );

  // Public catalog also aligned
  const catRes = await req('/api/public/catalog');
  assert(catRes.status === 200 && (catRes.data?.colleges || []).length === 7, 'GET /api/public/catalog returns 7 seeded colleges');
  const catAd = (catRes.data?.admission_statuses || []).map((s) => s.name);
  assert(
    catAd.includes('Regular') && catAd.includes('Weekend') && !catAd.includes('Regular / Degree') && !catAd.includes('Other'),
    'Catalog admission_statuses aligned to exact 5 values',
    JSON.stringify(catAd)
  );

  // 3. Batch validation regex checks
  const badOld = await req('/api/public/registration/check-id?student_id=SU1301111');
  assert(badOld.data?.valid === false && badOld.data?.message === 'Only active batches (2014–2019 E.C.) can be registered.', 'Rejects 2013 E.C. with exact batch message', JSON.stringify(badOld.data));
  const badNew = await req('/api/public/registration/check-id?student_id=SU2001111');
  assert(badNew.data?.valid === false && badNew.data?.message === 'Only active batches (2014–2019 E.C.) can be registered.', 'Rejects 2020 E.C. with exact batch message', JSON.stringify(badNew.data));
  const goodId = await req('/api/public/registration/check-id?student_id=su1909001');
  assert(goodId.data?.valid === true, 'Accepts 2019 E.C. student ID', JSON.stringify(goodId.data));

  // 4. Admin login
  const adminLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: 'ADM-001', password: process.env.ADMIN_PASSWORD || 'Samara@2026', expectedRole: 'admin' }),
  });
  assert(adminLogin.status === 200 && adminLogin.data?.token, 'Admin login succeeds');
  const adminTok = adminLogin.data.token;

  // 5. Download migration_v9.sql security check
  const migUnauth = await req('/api/download/sql/migration_v9');
  assert(migUnauth.status === 401, 'Unauthenticated migration_v9.sql returns 401');
  const migAdmin = await req('/api/download/sql/migration_v9', { headers: auth(adminTok) });
  assert(migAdmin.status === 200 && String(migAdmin.data).includes('mawcha_passes'), 'Admin migration_v9.sql returns 200 with mawcha_passes');

  // 6. Pick real Female Block B1 & Male Block B11 dorms/beds
  const fBlocks = await req('/api/admin/registration/blocks?gender=Female', { headers: auth(adminTok) });
  const mBlocks = await req('/api/admin/registration/blocks?gender=Male', { headers: auth(adminTok) });
  const b1 = fBlocks.data?.blocks?.find((b) => b.block_code === 'B1');
  const b11 = mBlocks.data?.blocks?.find((b) => b.block_code === 'B11');
  assert(b1 && b11, 'Found B1 (Female) and B11 (Male)');

  const b1Dorms = await req(`/api/admin/registration/blocks/${b1.id}/dorms`, { headers: auth(adminTok) });
  const b1Room1 = b1Dorms.data?.dorms?.[0];
  const b1Beds = await req(`/api/admin/registration/dorms/${b1Room1.room_id}/beds`, { headers: auth(adminTok) });
  const fBed1 = b1Beds.data?.beds?.[0];
  const fBed2 = b1Beds.data?.beds?.[1];

  const b11Dorms = await req(`/api/admin/registration/blocks/${b11.id}/dorms`, { headers: auth(adminTok) });
  const b11Room1 = b11Dorms.data?.dorms?.[0];
  const b11Beds = await req(`/api/admin/registration/dorms/${b11Room1.room_id}/beds`, { headers: auth(adminTok) });
  const mBed1 = b11Beds.data?.beds?.[0];

  // Fetch catalog IDs for ENG + Computer Science + Regular
  const adminCat = await req('/api/admin/catalog', { headers: auth(adminTok) });
  const engCol = adminCat.data.colleges.find((c) => c.code === 'ENG');
  const csDept = engCol.departments.find((d) => d.name === 'Computer Science');
  const regAd = adminCat.data.admission_statuses.find((s) => s.code === 'REG');

  // 7. Gender-block mismatch rejected on Admin register
  const badGender = await req('/api/admin/students/register', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({
      full_name: 'Mismatch Test',
      student_id: 'SU1809099',
      gender: 'Female',
      college_id: engCol.id,
      department_id: csDept.id,
      program: 'BSc/BA Degree',
      ad_status_id: regAd.id,
      block_id: b11.id,
      room_id: b11Room1.room_id,
      bed_id: mBed1.bed_id,
    }),
  });
  assert(badGender.status === 400, 'Gender-block mismatch rejected (Female -> B11)');

  // 8. Admin direct register Student A (Female, B1, active immediately)
  const stuAReg = await req('/api/admin/students/register', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({
      full_name: 'Amina Test Student',
      student_id: 'SU1809001',
      gender: 'Female',
      college_id: engCol.id,
      department_id: csDept.id,
      program: 'BSc/BA Degree',
      ad_status_id: regAd.id,
      block_id: b1.id,
      room_id: b1Room1.room_id,
      bed_id: fBed1.bed_id,
    }),
  });
  assert(stuAReg.status === 201 && stuAReg.data?.student?.activation_token, 'Admin registers Student A immediately with activation token');
  const stuADbId = stuAReg.data.student.id;
  const stuAToken = stuAReg.data.student.activation_token;

  // Duplicate ID rejected
  const dupReg = await req('/api/admin/students/register', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({
      full_name: 'Dup Test',
      student_id: 'SU1809001',
      gender: 'Female',
      college_id: engCol.id,
      department_id: csDept.id,
      program: 'BSc/BA Degree',
      ad_status_id: regAd.id,
      block_id: b1.id,
      room_id: b1Room1.room_id,
      bed_id: fBed2.bed_id,
    }),
  });
  assert(dupReg.status === 409, 'Duplicate Student ID rejected with 409');

  // Admin registers Student B (Male, B11) to test Proctor block scoping & direct issuance
  const stuBReg = await req('/api/admin/students/register', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({
      full_name: 'Dawit Test Student',
      student_id: 'SU1709002',
      gender: 'Male',
      college_id: engCol.id,
      department_id: csDept.id,
      program: 'BSc/BA Degree',
      ad_status_id: regAd.id,
      block_id: b11.id,
      room_id: b11Room1.room_id,
      bed_id: mBed1.bed_id,
    }),
  });
  assert(stuBReg.status === 201, 'Admin registers Student B (Male, B11)');
  const stuBDbId = stuBReg.data.student.id;

  // Student A sets up password & logs in
  const stuASetup = await req('/api/auth/student-setup/complete', {
    method: 'POST',
    body: JSON.stringify({ studentId: 'SU1809001', token: stuAToken, password: 'StrongPass!99', confirmPassword: 'StrongPass!99' }),
  });
  assert(stuASetup.status === 200, 'Student A sets up password via single-use token', `${stuASetup.status} ${JSON.stringify(stuASetup.data)}`);
  const stuALogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: 'SU1809001', password: 'StrongPass!99', expectedRole: 'student' }),
  });
  assert(stuALogin.status === 200 && stuALogin.data?.token, 'Student A logs in');
  const stuATok = stuALogin.data.token;

  // 9. Student Self-Registration stays PENDING_APPROVAL and does NOT reserve bed
  const selfReg = await req('/api/public/student/register', {
    method: 'POST',
    body: JSON.stringify({
      studentId: 'SU1909003',
      fullName: 'Pending Self Student',
      gender: 'Female',
      college: 'Business & Economics',
      department: 'Accounting & Finance',
      program: 'BSc/BA Degree',
      admission_status: 'Weekend',
      block_id: b1.id,
      room_id: b1Room1.room_id,
      bed_id: fBed2.bed_id,
      password: 'SelfReg!2026',
      confirmPassword: 'SelfReg!2026',
    }),
  });
  assert(selfReg.status === 201 && selfReg.data?.message === 'Registration submitted! Waiting for Admin approval.', 'Self-registration submits pending with exact message', JSON.stringify(selfReg.data));
  const checkBed2 = await req(`/api/admin/registration/dorms/${b1Room1.room_id}/beds`, { headers: auth(adminTok) });
  const bed2After = checkBed2.data?.beds?.find((x) => x.bed_id === fBed2.bed_id);
  assert(bed2After?.available === true, 'Self-registration does NOT reserve requested bed before approval');

  // 10. Create Proctor PRC-001, complete activation request, Admin approve, assign ONLY to B1
  const prcCreate = await req('/api/proctors', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({
      staff_code: 'PRC-001',
      full_name: 'Proctor B1 Test',
      email: 'prcb1@su.edu.et',
      phone: '0911000001',
    }),
  });
  assert(prcCreate.status === 201 || prcCreate.status === 200, 'Admin creates Proctor PRC-001 for Block B1', `${prcCreate.status} ${JSON.stringify(prcCreate.data)}`);
  const prcDbId = prcCreate.data.id;

  const prcActReq = await req('/api/auth/request-activation/proctor', {
    method: 'POST',
    body: JSON.stringify({
      proctorId: 'PRC-001',
      fullName: 'Proctor B1 Test',
      email: 'prcb1@su.edu.et',
      password: 'Proctor!2026',
      confirmPassword: 'Proctor!2026',
    }),
  });
  assert(prcActReq.status === 201, 'Proctor submits activation request', `${prcActReq.status} ${JSON.stringify(prcActReq.data)}`);

  const approvalsRes = await req('/api/admin/approvals?role=proctor&status=PENDING', { headers: auth(adminTok) });
  const prcApproval = (approvalsRes.data?.requests || []).find((r) => r.identifier === 'PRC-001');
  assert(Boolean(prcApproval?.id), 'Admin sees pending activation request for PRC-001');
  const prcApproveRes = await req(`/api/admin/approvals/${prcApproval.id}/approve`, {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({}),
  });
  assert(prcApproveRes.status === 200, 'Admin approves Proctor PRC-001 activation', `${prcApproveRes.status} ${JSON.stringify(prcApproveRes.data)}`);

  const assignBlockRes = await req(`/api/proctors/${prcDbId}/blocks`, {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({ block_ids: [b1.id] }),
  });
  assert(assignBlockRes.status === 200, 'Admin assigns Proctor PRC-001 to Block B1 only', `${assignBlockRes.status} ${JSON.stringify(assignBlockRes.data)}`);

  const prcLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: 'PRC-001', password: 'Proctor!2026', expectedRole: 'proctor' }),
  });
  assert(prcLogin.status === 200 && prcLogin.data?.token, 'Proctor logs in', `${prcLogin.status} ${JSON.stringify(prcLogin.data)}`);
  const prcTok = prcLogin.data.token;

  // 11. Admin creates Gate Police account GATE-001
  const gateCreate = await req('/api/mawcha/gate-staff', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({ login_id: 'GATE-001', full_name: 'Officer Abebe', phone: '0911999999', password: 'GatePolice!2026' }),
  });
  assert(gateCreate.status === 201, 'Admin creates Gate Staff GATE-001');
  const gateLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: 'GATE-001', password: 'GatePolice!2026', expectedRole: 'gate_staff' }),
  });
  assert(gateLogin.status === 200 && gateLogin.data?.user?.role === 'gate_staff', 'Gate Police logs in with gate_staff role');
  const gateTok = gateLogin.data.token;

  // Minimal-privilege enforcement on gate_staff
  const gDash = await req('/api/dashboard/admin', { headers: auth(gateTok) });
  const gAtt = await req('/api/attendance', { headers: auth(gateTok) });
  const gStu = await req('/api/students', { headers: auth(gateTok) });
  assert(gDash.status === 403 && gAtt.status === 403 && gStu.status === 403, 'Gate Staff blocked (403) on admin dashboard, attendance, and students');

  // 12. Student A submits Mawcha request
  const stuMawchaInit = await req('/api/student/mawcha', { headers: auth(stuATok) });
  const uniToday = stuMawchaInit.data?.today;
  const mwReq = await req('/api/student/mawcha/requests', {
    method: 'POST',
    headers: auth(stuATok),
    body: JSON.stringify({ exit_date: uniToday, reason: 'Family', explanation: 'Family visit' }),
  });
  assert(mwReq.status === 201 && mwReq.data?.status === 'PENDING_PROCTOR_APPROVAL', 'Student A submits Mawcha request (PENDING_PROCTOR_APPROVAL)', `${mwReq.status} ${JSON.stringify(mwReq.data)}`);
  const requestId = mwReq.data.id || mwReq.data.request_id;

  // Student CANNOT approve or verify own pass
  const stuSelfIssue = await req('/api/mawcha/issue', {
    method: 'POST',
    headers: auth(stuATok),
    body: JSON.stringify({ request_id: requestId, clearance_id: 1 }),
  });
  assert(stuSelfIssue.status === 403, 'Student cannot issue/approve own Mawcha pass (403)');

  // 13. Proctor block scoping: PRC-TEST-B1 CANNOT inspect/issue Student B (in B11)
  const badClrScope = await req('/api/mawcha/clearances', {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({
      student_id: stuBDbId,
      items: ['Bed', 'Locker', 'Key', 'Switch', 'Table'].map((item_name) => ({ item_name, item_status: 'CLEARED', remarks: '' })),
    }),
  });
  assert(badClrScope.status === 403, 'Proctor blocked (403) on Student B outside assigned block B1');

  // 14. Property clearance blocks normal issuance when item DAMAGED; Proctor CANNOT override
  const invBefore = await req('/api/inventory/summary', { headers: auth(adminTok) });
  const heldClr = await req('/api/mawcha/clearances', {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({
      student_id: stuADbId,
      items: [
        { item_name: 'Bed', item_status: 'CLEARED', remarks: '' },
        { item_name: 'Locker', item_status: 'DAMAGED', remarks: 'Broken latch' },
        { item_name: 'Key', item_status: 'CLEARED', remarks: '' },
        { item_name: 'Switch', item_status: 'CLEARED', remarks: '' },
        { item_name: 'Table', item_status: 'CLEARED', remarks: '' },
      ],
    }),
  });
  assert(heldClr.status === 201 && heldClr.data?.overall_status === 'HOLD_DAMAGED', 'Clearance with DAMAGED Locker sets HOLD_DAMAGED');
  const blockedIssue = await req('/api/mawcha/issue', {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({ request_id: requestId, clearance_id: heldClr.data.clearance_id }),
  });
  assert(blockedIssue.status >= 400, 'Issuance blocked when clearance is HOLD_DAMAGED', `${blockedIssue.status}`);

  const prcOverride = await req('/api/mawcha/clearances', {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({
      student_id: stuADbId,
      admin_override: true,
      override_reason: 'Trying proctor override',
      items: [
        { item_name: 'Bed', item_status: 'CLEARED', remarks: '' },
        { item_name: 'Locker', item_status: 'DAMAGED', remarks: 'Broken latch' },
        { item_name: 'Key', item_status: 'CLEARED', remarks: '' },
        { item_name: 'Switch', item_status: 'CLEARED', remarks: '' },
        { item_name: 'Table', item_status: 'CLEARED', remarks: '' },
      ],
    }),
  });
  assert(prcOverride.status === 403, 'Proctor cannot perform Admin clearance override (403)');

  // Admin override WITH mandatory reason succeeds
  const adminOverrideBad = await req('/api/mawcha/clearances', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({
      student_id: stuADbId,
      admin_override: true,
      override_reason: 'no',
      items: [
        { item_name: 'Bed', item_status: 'CLEARED', remarks: '' },
        { item_name: 'Locker', item_status: 'DAMAGED', remarks: 'Broken latch' },
        { item_name: 'Key', item_status: 'CLEARED', remarks: '' },
        { item_name: 'Switch', item_status: 'CLEARED', remarks: '' },
        { item_name: 'Table', item_status: 'CLEARED', remarks: '' },
      ],
    }),
  });
  assert(adminOverrideBad.status === 400, 'Admin override without valid reason rejected (400)');

  const adminOverrideOk = await req('/api/mawcha/clearances', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({
      student_id: stuADbId,
      admin_override: true,
      override_reason: 'Student paid repair fee at finance office receipt #7741',
      items: [
        { item_name: 'Bed', item_status: 'CLEARED', remarks: '' },
        { item_name: 'Locker', item_status: 'DAMAGED', remarks: 'Repair paid' },
        { item_name: 'Key', item_status: 'CLEARED', remarks: '' },
        { item_name: 'Switch', item_status: 'CLEARED', remarks: '' },
        { item_name: 'Table', item_status: 'CLEARED', remarks: '' },
      ],
    }),
  });
  assert(adminOverrideOk.status === 201 && adminOverrideOk.data?.overall_status === 'CLEARED' && adminOverrideOk.data?.override_used === true, 'Admin override with reason marks CLEARED');

  // Verify inventory counts untouched
  const invAfter = await req('/api/inventory/summary', { headers: auth(adminTok) });
  assert(JSON.stringify(invBefore.data) === JSON.stringify(invAfter.data), 'Property clearance does NOT mutate inventory counts');

  // 15. Option A: Approve Student A's request & issue Mawcha pass
  const issuedA = await req('/api/mawcha/issue', {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({ request_id: requestId, clearance_id: adminOverrideOk.data.clearance_id }),
  });
  assert(issuedA.status === 201 && /^MW-\d{4}-/.test(issuedA.data?.pass?.pass_code || ''), 'Option A issues unique MW-... pass code', JSON.stringify(issuedA.data?.pass?.pass_code));
  const passA = issuedA.data.pass;

  // Verify QR endpoint returns data URL
  const qrA = await req(`/api/mawcha/passes/${encodeURIComponent(passA.pass_code)}/qr`, { headers: auth(stuATok) });
  assert(qrA.status === 200 && String(qrA.data?.qr_data_url || '').startsWith('data:image/png;base64,'), 'QR endpoint returns PNG data URL for owning student');

  // 16. ISSUED alone does NOT mark Permission in nightly attendance
  const attBeforeExit = await req(`/api/attendance?date=${uniToday}&block_id=${b1.id}`, { headers: auth(prcTok) });
  const rowABefore = attBeforeExit.data?.rows?.find((r) => r.student_db_id === stuADbId);
  assert(!rowABefore?.attendance_status, 'ISSUED Mawcha alone does NOT alter nightly attendance');

  // 17. Gate Verification security checks
  const verifyNoToken = await req(`/api/gate/verify/${encodeURIComponent(passA.pass_code)}`, { headers: auth(gateTok) });
  assert(verifyNoToken.status === 403 && verifyNoToken.data?.state === 'INVALID', 'Gate verify rejects pass code without valid QR token (403)');

  const verifyValid = await req(`/api/gate/verify/${encodeURIComponent(passA.pass_code)}?t=${encodeURIComponent(passA.verification_token)}`, { headers: auth(gateTok) });
  assert(
    verifyValid.status === 200 &&
      verifyValid.data?.state === 'VALID' &&
      verifyValid.data?.pass?.student_name === 'Amina Test Student' &&
      !verifyValid.data?.pass?.phone &&
      !verifyValid.data?.pass?.email,
    'Gate verify returns VALID with minimal data (no phone/email)',
    JSON.stringify(verifyValid.data)
  );

  // 18. CONCURRENT single-use atomic gate exit confirmation
  const [exit1, exit2] = await Promise.all([
    req(`/api/gate/confirm-exit/${encodeURIComponent(passA.pass_code)}`, {
      method: 'POST',
      headers: auth(gateTok),
      body: JSON.stringify({ token: passA.verification_token }),
    }),
    req(`/api/gate/confirm-exit/${encodeURIComponent(passA.pass_code)}`, {
      method: 'POST',
      headers: auth(gateTok),
      body: JSON.stringify({ token: passA.verification_token }),
    }),
  ]);
  const statusesExit = [exit1.status, exit2.status].sort();
  assert(statusesExit[0] === 200 && statusesExit[1] === 409, 'Concurrent confirm-exit yields exactly ONE 200 EXITED and ONE 409 ALREADY_USED', JSON.stringify(statusesExit));

  // 19. After confirmed EXITED, GET /api/attendance records Permission with Mawcha remark
  const attAfterExit = await req(`/api/attendance?date=${uniToday}&block_id=${b1.id}`, { headers: auth(prcTok) });
  const rowAAfter = attAfterExit.data?.rows?.find((r) => r.student_db_id === stuADbId);
  assert(
    rowAAfter?.attendance_status === 'Permission' && String(rowAAfter?.remark || '').includes(`Mawcha Pass: ${passA.pass_code}`),
    'Confirmed EXITED pass auto-records Permission with Mawcha remark in nightly attendance',
    JSON.stringify({ status: rowAAfter?.attendance_status, remark: rowAAfter?.remark })
  );

  // Verify Permission does NOT trigger absence warning
  const warnRes = await req('/api/warnings', { headers: auth(adminTok) });
  const warnForA = (warnRes.data?.warnings || []).find((w) => w.student_id === 'SU1809001');
  assert(!warnForA, 'Permission from Mawcha does NOT trigger absence warnings');

  // 20. Mark Returned stops future automatic Permission
  const retRes = await req(`/api/mawcha/passes/${passA.id}/return`, {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({}),
  });
  assert(retRes.status === 200 && retRes.data?.status === 'RETURNED', 'Proctor marks EXITED pass RETURNED');

  // 21. Option B: Direct issuance (Admin for Student B) + Cancel/Revoke
  const clrB = await req('/api/mawcha/clearances', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({
      student_id: stuBDbId,
      items: ['Bed', 'Locker', 'Key', 'Switch', 'Table'].map((item_name) => ({ item_name, item_status: 'CLEARED', remarks: '' })),
    }),
  });
  const issuedB = await req('/api/mawcha/issue', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({
      student_id: stuBDbId,
      clearance_id: clrB.data.clearance_id,
      exit_date: uniToday,
      reason: 'Vacation',
    }),
  });
  assert(issuedB.status === 201 && issuedB.data?.pass?.pass_code !== passA.pass_code, 'Option B direct issuance creates unique pass code');
  const passB = issuedB.data.pass;

  const cancelB = await req(`/api/mawcha/passes/${passB.id}/cancel`, {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({ reason: 'Schedule change requested by department' }),
  });
  assert(cancelB.status === 200 && cancelB.data?.status === 'CANCELLED', 'Admin cancels pass B with reason');

  const verifyCancelled = await req(`/api/gate/verify/${encodeURIComponent(passB.pass_code)}?t=${encodeURIComponent(passB.verification_token)}`, { headers: auth(gateTok) });
  assert(verifyCancelled.data?.state === 'INVALID', 'Cancelled pass returns INVALID at gate verification');

  // 22. Dashboard KPI counts + CSV/XLSX exports
  const dash = await req('/api/dashboard/admin', { headers: auth(adminTok) });
  assert(dash.data?.mawcha && dash.data.mawcha.returnedStudents === 1, 'Admin dashboard returns live Mawcha counts', JSON.stringify(dash.data?.mawcha));

  const csvExp = await req('/api/mawcha/export/passes?format=csv', { headers: auth(adminTok) });
  const xlsxExp = await req('/api/mawcha/export/passes?format=xlsx', { headers: auth(adminTok) });
  const reqExp = await req('/api/mawcha/export/requests?format=csv', { headers: auth(adminTok) });
  assert(csvExp.status === 200 && String(csvExp.data).includes(passA.pass_code), 'Mawcha passes CSV export works');
  assert(xlsxExp.status === 200, 'Mawcha passes XLSX export returns 200');
  assert(reqExp.status === 200 && String(reqExp.data).includes('MWR-'), 'Mawcha requests CSV export works');

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
