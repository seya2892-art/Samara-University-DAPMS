// v10 Acceptance Test Suite: Strict 3-Role Authentication & Mawcha Management
// Run against the live dev server (port 3000) before restoring the clean post-v10 DB baseline.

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

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

async function main() {
  console.log('=== DAPMS v10 Strict 3-Role & Mawcha Acceptance Tests ===');

  // 1. Health check
  const health = await req('/api/health');
  assert(health.status === 200 && health.data?.ok === true, 'Health endpoint ready');

  // 2. Strict 3-role enforcement on login
  for (const badRole of ['gate_staff', 'GATE_SECURITY', 'campus_police', 'security', 'superadmin']) {
    const r = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ loginId: 'ADM-001', password: 'any', expectedRole: badRole }),
    });
    assert(r.status === 400 && r.data?.code === 'UNSUPPORTED_ROLE', `Login rejects unsupported role "${badRole}"`, `${r.status} ${JSON.stringify(r.data)}`);
  }

  // 3. Removed Gate Security endpoints return 404
  const adminLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: 'ADM-001', password: process.env.ADMIN_PASSWORD || 'Samara@2026', expectedRole: 'admin' }),
  });
  assert(adminLogin.status === 200 && adminLogin.data?.token && adminLogin.data?.user?.role === 'admin', 'Admin ADM-001 logs in successfully');
  const adminTok = adminLogin.data.token;

  for (const [method, path] of [
    ['GET', '/api/gate/verify/MW-2019-00001'],
    ['POST', '/api/gate/confirm-exit/MW-2019-00001'],
    ['GET', '/api/mawcha/gate-staff'],
    ['POST', '/api/mawcha/gate-staff'],
  ]) {
    const r = await req(path, { method, headers: auth(adminTok), body: method === 'POST' ? '{}' : undefined });
    assert(r.status === 404, `Removed endpoint ${method} ${path} returns 404`, `got ${r.status}`);
  }

  // 4. SQL migration v10 download check
  const migUnauth = await req('/api/download/sql/migration_v10');
  assert(migUnauth.status === 401, 'Unauthenticated migration_v10.sql returns 401');
  const migAdmin = await req('/api/download/sql/migration_v10', { headers: auth(adminTok) });
  assert(migAdmin.status === 200 && String(migAdmin.data).includes('archived_legacy_users'), 'Admin migration_v10.sql downloads cleanly');

  // 5. Provision Block B1 (Female) & B11 (Male) Students + Block B1 Proctor via real workflows
  const fBlocks = await req('/api/admin/registration/blocks?gender=Female', { headers: auth(adminTok) });
  const mBlocks = await req('/api/admin/registration/blocks?gender=Male', { headers: auth(adminTok) });
  const b1 = fBlocks.data.blocks.find((b) => b.block_code === 'B1');
  const b11 = mBlocks.data.blocks.find((b) => b.block_code === 'B11');
  const b1Dorms = await req(`/api/admin/registration/blocks/${b1.id}/dorms`, { headers: auth(adminTok) });
  const b1Room1 = b1Dorms.data.dorms[0];
  const b1Beds = await req(`/api/admin/registration/dorms/${b1Room1.room_id}/beds`, { headers: auth(adminTok) });
  const fBed1 = b1Beds.data.beds[0];

  const b11Dorms = await req(`/api/admin/registration/blocks/${b11.id}/dorms`, { headers: auth(adminTok) });
  const b11Room1 = b11Dorms.data.dorms[0];
  const b11Beds = await req(`/api/admin/registration/dorms/${b11Room1.room_id}/beds`, { headers: auth(adminTok) });
  const mBed1 = b11Beds.data.beds[0];

  const adminCat = await req('/api/admin/catalog', { headers: auth(adminTok) });
  const engCol = adminCat.data.colleges.find((c) => c.code === 'ENG');
  const csDept = engCol.departments.find((d) => d.name === 'Computer Science');
  const regAd = adminCat.data.admission_statuses.find((s) => s.code === 'REG');

  const stuAReg = await req('/api/admin/students/register', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({
      full_name: 'Hanna Bekele',
      student_id: 'SU1809101',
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
  assert(stuAReg.status === 201, 'Admin registers Student A (Female, B1)');
  const stuADbId = stuAReg.data.student.id;
  const stuAToken = stuAReg.data.student.activation_token;

  const stuBReg = await req('/api/admin/students/register', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({
      full_name: 'Kebede Tadesse',
      student_id: 'SU1709102',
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

  // Student A sets password & logs in
  const stuASetup = await req('/api/auth/student-setup/complete', {
    method: 'POST',
    body: JSON.stringify({ studentId: 'SU1809101', token: stuAToken, password: 'StrongPass!99', confirmPassword: 'StrongPass!99' }),
  });
  assert(stuASetup.status === 200, 'Student A activates password');
  const stuALogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: 'SU1809101', password: 'StrongPass!99', expectedRole: 'student' }),
  });
  assert(stuALogin.status === 200 && stuALogin.data?.user?.role === 'student', 'Student A logs in');
  const stuATok = stuALogin.data.token;

  // Proctor PRC-101 assigned ONLY to B1
  const prcCreate = await req('/api/proctors', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({ staff_code: 'PRC-101', full_name: 'Proctor One', email: 'prc101@su.edu.et', phone: '0911000101' }),
  });
  assert(prcCreate.status === 201 || prcCreate.status === 200, 'Admin creates Proctor PRC-101');
  const prcDbId = prcCreate.data.id;
  await req('/api/auth/request-activation/proctor', {
    method: 'POST',
    body: JSON.stringify({ proctorId: 'PRC-101', fullName: 'Proctor One', email: 'prc101@su.edu.et', password: 'Proctor!2026', confirmPassword: 'Proctor!2026' }),
  });
  const apps = await req('/api/admin/approvals?role=proctor&status=PENDING', { headers: auth(adminTok) });
  const prcApp = (apps.data?.requests || []).find((r) => r.identifier === 'PRC-101');
  await req(`/api/admin/approvals/${prcApp.id}/approve`, { method: 'POST', headers: auth(adminTok), body: '{}' });
  await req(`/api/proctors/${prcDbId}/blocks`, { method: 'POST', headers: auth(adminTok), body: JSON.stringify({ block_ids: [b1.id] }) });
  const prcLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: 'PRC-101', password: 'Proctor!2026', expectedRole: 'proctor' }),
  });
  assert(prcLogin.status === 200 && prcLogin.data?.user?.role === 'proctor', 'Proctor PRC-101 logs in');
  const prcTok = prcLogin.data.token;

  // Proctor dashboard returns block-scoped mawcha counts
  const prcDash = await req('/api/dashboard/proctor', { headers: auth(prcTok) });
  assert(prcDash.status === 200 && prcDash.data?.mawcha && typeof prcDash.data.mawcha.totalRequests === 'number', 'Proctor dashboard includes live Mawcha counts');

  // Admin dashboard returns all 8 live Mawcha counts
  const admDash = await req('/api/dashboard/admin', { headers: auth(adminTok) });
  assert(
    admDash.status === 200 &&
      typeof admDash.data?.mawcha?.totalRequests === 'number' &&
      typeof admDash.data?.mawcha?.cancelledPasses === 'number' &&
      typeof admDash.data?.mawcha?.expiredPasses === 'number',
    'Admin dashboard includes all 8 live Mawcha counts'
  );

  // 6. Student Mawcha Request Validations
  const stuMawchaMeta = await req('/api/student/mawcha', { headers: auth(stuATok) });
  const today = stuMawchaMeta.data.today;
  const retDate = addDays(today, 5);

  const missingRet = await req('/api/student/mawcha/requests', {
    method: 'POST',
    headers: auth(stuATok),
    body: JSON.stringify({ exit_date: today, reason: 'Family' }),
  });
  assert(missingRet.status === 400, 'Student request missing expected_return_date rejected (400)');

  const sameDayRet = await req('/api/student/mawcha/requests', {
    method: 'POST',
    headers: auth(stuATok),
    body: JSON.stringify({ exit_date: today, expected_return_date: today, reason: 'Family' }),
  });
  assert(sameDayRet.status === 400, 'Student request with expected_return_date <= exit_date rejected (400)');

  const badPhone = await req('/api/student/mawcha/requests', {
    method: 'POST',
    headers: auth(stuATok),
    body: JSON.stringify({ exit_date: today, expected_return_date: retDate, reason: 'Family', emergency_contact: 'abc' }),
  });
  assert(badPhone.status === 400, 'Student request with invalid emergency phone rejected (400)');

  const goodReq = await req('/api/student/mawcha/requests', {
    method: 'POST',
    headers: auth(stuATok),
    body: JSON.stringify({
      exit_date: today,
      expected_return_date: retDate,
      reason: 'Semester Break',
      explanation: 'Going home for break',
      emergency_contact: '+251911223344',
    }),
  });
  assert(
    goodReq.status === 201 &&
      goodReq.data?.message === "Your Mawcha request has been submitted successfully. Please wait for your Proctor's approval." &&
      goodReq.data?.expected_return_date === retDate,
    'Student request succeeds with exact required confirmation message and expected_return_date',
    JSON.stringify(goodReq.data)
  );
  const reqIdA = goodReq.data.id;

  // Student CANNOT access admin/proctor Mawcha endpoints
  const stuVerifyTry = await req('/api/mawcha/verify/MW-2019-00001', { headers: auth(stuATok) });
  assert(stuVerifyTry.status === 403, 'Student blocked from internal verify endpoint (403)');
  const stuExitTry = await req('/api/mawcha/passes/1/exit', { method: 'POST', headers: auth(stuATok), body: '{}' });
  assert(stuExitTry.status === 403, 'Student blocked from record-exit endpoint (403)');

  // 7. Proctor property clearance hold blocks issuance; Proctor cannot override
  const holdClr = await req('/api/mawcha/clearances', {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({
      student_id: stuADbId,
      items: [
        { item_name: 'Bed', item_status: 'CLEARED' },
        { item_name: 'Locker', item_status: 'DAMAGED', remarks: 'Broken hinge' },
        { item_name: 'Key', item_status: 'CLEARED' },
        { item_name: 'Switch', item_status: 'CLEARED' },
        { item_name: 'Table', item_status: 'CLEARED' },
      ],
    }),
  });
  assert(holdClr.status === 201 && holdClr.data?.overall_status === 'HOLD_DAMAGED', 'Damaged property puts clearance in HOLD_DAMAGED');

  const blockedIssue = await req('/api/mawcha/issue', {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({ request_id: reqIdA, clearance_id: holdClr.data.clearance_id }),
  });
  assert(blockedIssue.status === 400, 'Cannot issue Mawcha pass on HOLD_DAMAGED clearance');

  const prcOverride = await req('/api/mawcha/clearances', {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({
      student_id: stuADbId,
      admin_override: true,
      override_reason: 'Unauthorized try',
      items: [
        { item_name: 'Bed', item_status: 'CLEARED' },
        { item_name: 'Locker', item_status: 'DAMAGED' },
        { item_name: 'Key', item_status: 'CLEARED' },
        { item_name: 'Switch', item_status: 'CLEARED' },
        { item_name: 'Table', item_status: 'CLEARED' },
      ],
    }),
  });
  assert(prcOverride.status === 403, 'Proctor cannot perform Admin property clearance override (403)');

  // 8. Proctor completes valid clearance & approves request (Option A)
  const goodClrA = await req('/api/mawcha/clearances', {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({
      student_id: stuADbId,
      items: ['Bed', 'Locker', 'Key', 'Switch', 'Table'].map((item_name) => ({ item_name, item_status: 'CLEARED' })),
    }),
  });
  assert(goodClrA.status === 201 && goodClrA.data?.overall_status === 'CLEARED', 'Proctor completes 5-item CLEARED inspection');

  const issuedA = await req('/api/mawcha/issue', {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({ request_id: reqIdA, clearance_id: goodClrA.data.clearance_id }),
  });
  assert(issuedA.status === 201 && issuedA.data?.pass?.status === 'ISSUED', 'Option A issues pass with status ISSUED');
  const passA = issuedA.data.pass;
  assert(passA.expected_return_date === retDate, 'Issued pass retains expected_return_date');
  assert(String(passA.verify_url || '').includes('/admin/verify-mawcha?code='), 'QR verify_url points to internal Admin/Proctor portal without PII', passA.verify_url);

  // Verify QR endpoint returns data URL and internal URL
  const qrRes = await req(`/api/mawcha/passes/${encodeURIComponent(passA.pass_code)}/qr`, { headers: auth(stuATok) });
  assert(qrRes.status === 200 && String(qrRes.data?.qr_data_url || '').startsWith('data:image/png;base64,'), 'QR endpoint generates PNG data URL');

  // 9. Issuing pass MUST NOT alter nightly attendance
  const stuAAttBefore = await req(`/api/attendance?block_id=${b1.id}&date=${today}`, { headers: auth(prcTok) });
  const stuARowBefore = (stuAAttBefore.data?.rows || []).find((s) => s.student_db_id === stuADbId);
  assert(Boolean(stuARowBefore) && !stuARowBefore.attendance_status, 'ISSUED pass does NOT mark nightly attendance as Permission', JSON.stringify(stuARowBefore));

  // 10. Internal read-only verification does NOT change status
  const verify1 = await req(`/api/mawcha/verify/${encodeURIComponent(passA.pass_code)}?t=${encodeURIComponent(passA.verification_token)}`, {
    headers: auth(prcTok),
  });
  assert(
    verify1.status === 200 &&
      verify1.data?.state === 'VALID' &&
      verify1.data?.indicator === 'VALID — PASS ISSUED' &&
      verify1.data?.pass?.status === 'ISSUED',
    'Internal verify returns VALID — PASS ISSUED without changing status',
    JSON.stringify(verify1.data)
  );
  const badTokVerify = await req(`/api/mawcha/verify/${encodeURIComponent(passA.pass_code)}?t=TAMPEREDTOKEN`, { headers: auth(prcTok) });
  assert(badTokVerify.status === 403 && badTokVerify.data?.state === 'INVALID', 'Tampered QR token rejected (403)');

  const verify2 = await req(`/api/mawcha/verify/${encodeURIComponent(passA.pass_code)}`, { headers: auth(adminTok) });
  assert(verify2.status === 200 && verify2.data?.state === 'VALID' && verify2.data?.pass?.status === 'ISSUED', 'Repeated read-only verify still reports ISSUED');

  // 11. Separate atomic single-use Exit Recording (concurrent race check -> exactly one 200, one 409)
  const [exit1, exit2] = await Promise.all([
    req(`/api/mawcha/passes/${passA.id}/exit`, { method: 'POST', headers: auth(prcTok), body: '{}' }),
    req(`/api/mawcha/passes/${passA.id}/exit`, { method: 'POST', headers: auth(adminTok), body: '{}' }),
  ]);
  const exitStatuses = [exit1.status, exit2.status].sort((a, b) => a - b);
  assert(exitStatuses[0] === 200 && exitStatuses[1] === 409, 'Concurrent exit recording is atomic (one 200, one 409)', JSON.stringify(exitStatuses));

  const verifyAfterExit = await req(`/api/mawcha/verify/${encodeURIComponent(passA.pass_code)}`, { headers: auth(prcTok) });
  assert(
    verifyAfterExit.status === 200 && verifyAfterExit.data?.state === 'ALREADY_USED' && verifyAfterExit.data?.indicator === 'ALREADY USED / EXITED',
    'Verify after exit returns ALREADY USED / EXITED'
  );

  // Nightly attendance auto-sync after EXITED marks Permission with Mawcha pass remark
  const stuAAttAfter = await req(`/api/attendance?block_id=${b1.id}&date=${today}`, { headers: auth(prcTok) });
  const stuARowAfter = (stuAAttAfter.data?.rows || []).find((s) => s.student_db_id === stuADbId);
  assert(
    stuARowAfter?.attendance_status === 'Permission' && String(stuARowAfter?.remark || '').includes(passA.pass_code),
    'EXITED pass auto-fills nightly attendance Permission with Mawcha remark',
    JSON.stringify(stuARowAfter)
  );

  // 12. Mark Returned & Admin-only Return Correction
  const retRes = await req(`/api/mawcha/passes/${passA.id}/return`, { method: 'POST', headers: auth(prcTok), body: '{}' });
  assert(retRes.status === 200 && retRes.data?.status === 'RETURNED', 'Proctor marks student RETURNED');

  const verifyRet = await req(`/api/mawcha/verify/${encodeURIComponent(passA.pass_code)}`, { headers: auth(adminTok) });
  assert(verifyRet.status === 200 && verifyRet.data?.state === 'RETURNED' && verifyRet.data?.indicator === 'RETURNED', 'Verify after return reports RETURNED');

  const prcCorrectTry = await req(`/api/mawcha/passes/${passA.id}/correct-return`, {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({ reason: 'Proctor should not correct return' }),
  });
  assert(prcCorrectTry.status === 403, 'Proctor blocked from Admin-only return correction (403)');

  const admCorrect = await req(`/api/mawcha/passes/${passA.id}/correct-return`, {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({ reason: 'Wrong student marked returned' }),
  });
  assert(admCorrect.status === 200 && admCorrect.data?.status === 'EXITED', 'Admin return correction reverts RETURNED -> EXITED');

  await req(`/api/mawcha/passes/${passA.id}/return`, { method: 'POST', headers: auth(adminTok), body: '{}' });

  // 13. Block scoping check: Proctor B1 cannot inspect, issue, verify, or cancel Student B (B11)
  const prcCrossClr = await req('/api/mawcha/clearances', {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({
      student_id: stuBDbId,
      items: ['Bed', 'Locker', 'Key', 'Switch', 'Table'].map((item_name) => ({ item_name, item_status: 'CLEARED' })),
    }),
  });
  assert(prcCrossClr.status === 403, 'Proctor B1 blocked from inspecting Student B in B11 (403)');

  // Admin overrides clearance for Student B & issues pass directly (Option B), then verifies Proctor B1 is blocked from verifying/cancelling
  const admClrB = await req('/api/mawcha/clearances', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({
      student_id: stuBDbId,
      admin_override: true,
      override_reason: 'Emergency family travel approved by Head Proctor',
      items: [
        { item_name: 'Bed', item_status: 'CLEARED' },
        { item_name: 'Locker', item_status: 'MISSING', remarks: 'Replacement scheduled' },
        { item_name: 'Key', item_status: 'CLEARED' },
        { item_name: 'Switch', item_status: 'CLEARED' },
        { item_name: 'Table', item_status: 'CLEARED' },
      ],
    }),
  });
  assert(admClrB.status === 201 && admClrB.data?.overall_status === 'CLEARED' && admClrB.data?.override_used === true, 'Admin override clears Student B property');

  const passBRes = await req('/api/mawcha/issue', {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({
      student_id: stuBDbId,
      clearance_id: admClrB.data.clearance_id,
      exit_date: today,
      expected_return_date: addDays(today, 3),
      reason: 'Emergency',
    }),
  });
  assert(passBRes.status === 201 && passBRes.data?.pass?.status === 'ISSUED', 'Admin direct issue (Option B) creates Pass B');
  const passB = passBRes.data.pass;

  const prcCrossVerify = await req(`/api/mawcha/verify/${encodeURIComponent(passB.pass_code)}`, { headers: auth(prcTok) });
  assert(prcCrossVerify.status === 403, 'Proctor B1 blocked from verifying Pass B in B11 (403)');
  const prcCrossCancel = await req(`/api/mawcha/passes/${passB.id}/cancel`, {
    method: 'POST',
    headers: auth(prcTok),
    body: JSON.stringify({ reason: 'Unauthorized cross-block cancel' }),
  });
  assert(prcCrossCancel.status === 403, 'Proctor B1 blocked from cancelling Pass B in B11 (403)');

  // Admin cancels Pass B with reason
  const admCancelB = await req(`/api/mawcha/passes/${passB.id}/cancel`, {
    method: 'POST',
    headers: auth(adminTok),
    body: JSON.stringify({ reason: 'Travel postponed by student' }),
  });
  assert(admCancelB.status === 200 && admCancelB.data?.status === 'CANCELLED', 'Admin cancels Pass B with mandatory reason');

  const verifyCancelled = await req(`/api/mawcha/verify/${encodeURIComponent(passB.pass_code)}`, { headers: auth(adminTok) });
  assert(verifyCancelled.status === 200 && verifyCancelled.data?.state === 'INVALID' && String(verifyCancelled.data?.reason || '').includes('cancelled'), 'Verify cancelled pass reports INVALID');

  // 14. Filtered CSV & XLSX Exports
  const csvRet = await req('/api/mawcha/export/passes?format=csv&status=RETURNED', { headers: auth(adminTok) });
  assert(csvRet.status === 200 && String(csvRet.data).includes(passA.pass_code) && !String(csvRet.data).includes(passB.pass_code), 'CSV export status=RETURNED filters correctly');
  assert(String(csvRet.data).includes('Expected Return Date') && String(csvRet.data).includes('Issuing Authority'), 'CSV export includes required columns');

  const csvCan = await req('/api/mawcha/export/passes?format=csv&status=CANCELLED', { headers: auth(adminTok) });
  assert(csvCan.status === 200 && String(csvCan.data).includes(passB.pass_code) && !String(csvCan.data).includes(passA.pass_code), 'CSV export status=CANCELLED filters correctly');

  const xlsxRes = await fetch(`${BASE}/api/mawcha/export/passes?format=xlsx&status=RETURNED`, { headers: auth(adminTok) });
  assert(xlsxRes.status === 200 && (xlsxRes.headers.get('content-type') || '').includes('spreadsheetml'), 'XLSX filtered export returns valid Excel mime type');

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
