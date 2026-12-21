const BASE = process.env.DAPMS_URL || 'http://127.0.0.1:3000';
const ADMIN_ID = process.env.DAPMS_ADMIN_ID || 'ADM-001';
const ADMIN_PWD = process.env.DAPMS_DEFAULT_PASSWORD || 'Samara@2026';

let passed = 0;
let failed = 0;

function check(name, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`PASS: ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function req(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  let body = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    body = await res.json();
  } else {
    body = await res.text();
  }
  return { status: res.status, ok: res.ok, body, headers: res.headers };
}

async function main() {
  // 1. Admin sign-in
  const login = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: ADMIN_ID, password: ADMIN_PWD, expectedRole: 'admin' }),
  });
  check('Admin login', login.ok && Boolean(login.body?.token), `HTTP ${login.status}`);
  if (!login.body?.token) process.exit(1);
  const admin = { Authorization: `Bearer ${login.body.token}` };

  // 2. Active Batch Validation (2014-2019 E.C.)
  for (const okId of ['SU1401234', 'SU1501663', 'SU1901277', '1901277']) {
    const r = await req(`/api/admin/registration/check-id?student_id=${encodeURIComponent(okId)}`, { headers: admin });
    check(`Batch valid: ${okId}`, r.ok && r.body?.valid === true, r.body?.message);
  }
  for (const badId of ['SU1301234', 'SU2001234']) {
    const r = await req(`/api/admin/registration/check-id?student_id=${encodeURIComponent(badId)}`, { headers: admin });
    check(
      `Batch out-of-range rejected: ${badId}`,
      r.ok && r.body?.valid === false && r.body?.message === 'Only active batches (2014–2019 E.C.) can be registered.',
      r.body?.message
    );
  }
  const badFmt = await req('/api/admin/registration/check-id?student_id=SU19012', { headers: admin });
  check(
    'Invalid ID length rejected',
    badFmt.ok && badFmt.body?.valid === false && badFmt.body?.message === 'Please enter a valid Samara University Student ID.',
    badFmt.body?.message
  );

  // 3. Cascading blocks/dorms/beds (Female B1-B10, Male B11-B25, Type A 51 dorms, Type B 69 dorms)
  const fBlocks = await req('/api/admin/registration/blocks?gender=Female', { headers: admin });
  const mBlocks = await req('/api/admin/registration/blocks?gender=Male', { headers: admin });
  check(
    'Female shows B1-B10 only',
    fBlocks.ok && fBlocks.body.blocks.length === 10 && fBlocks.body.blocks.every((b) => b.block_number >= 1 && b.block_number <= 10),
    `count=${fBlocks.body?.blocks?.length}`
  );
  check(
    'Male shows B11-B25 only',
    mBlocks.ok && mBlocks.body.blocks.length === 15 && mBlocks.body.blocks.every((b) => b.block_number >= 11 && b.block_number <= 25),
    `count=${mBlocks.body?.blocks?.length}`
  );
  const b1 = fBlocks.body.blocks.find((b) => b.block_code === 'B1'); // Type A
  const b5 = fBlocks.body.blocks.find((b) => b.block_code === 'B5'); // Type B
  const b11 = mBlocks.body.blocks.find((b) => b.block_code === 'B11'); // Male Type A

  const b1Dorms = await req(`/api/admin/registration/blocks/${b1.id}/dorms`, { headers: admin });
  const b5Dorms = await req(`/api/admin/registration/blocks/${b5.id}/dorms`, { headers: admin });
  check('Type A block (B1) has 51 dorms', b1Dorms.body.dorms.length === 51, `count=${b1Dorms.body.dorms.length}`);
  check('Type B block (B5) has 69 dorms', b5Dorms.body.dorms.length === 69, `count=${b5Dorms.body.dorms.length}`);

  const b1Dorm1 = b1Dorms.body.dorms[0];
  const b1Dorm2 = b1Dorms.body.dorms[1];
  const b1Dorm1Beds = await req(`/api/admin/registration/dorms/${b1Dorm1.room_id}/beds`, { headers: admin });
  const b1Dorm2Beds = await req(`/api/admin/registration/dorms/${b1Dorm2.room_id}/beds`, { headers: admin });
  check('Dorm has 6 beds', b1Dorm1Beds.body.beds.length === 6, `count=${b1Dorm1Beds.body.beds.length}`);

  // Get default Admission Status ID
  const cat = await req('/api/admin/catalog', { headers: admin });
  const regStatus = (cat.body?.admission_statuses || []).find((s) => s.code === 'REG');
  check('Admission status catalog available', Boolean(regStatus?.id), regStatus?.name);

  // 4. Immediate Admin Register & Activate (Student 1 via MANUAL_FORM, Student 2 via ID_SCAN)
  const stu1Reg = await req('/api/admin/students/register', {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({
      full_name: 'Hanna Tesfaye',
      student_id: '1901277', // non-prefix must normalize to SU1901277
      gender: 'Female',
      college: 'College of Computing',
      department: 'Computer Science',
      ad_status_id: regStatus.id,
      block_id: b1.id,
      room_id: b1Dorm1.room_id,
      bed_id: b1Dorm1Beds.body.beds[0].bed_id,
      activation_method: 'MANUAL_FORM',
    }),
  });
  check(
    'Register 1901277 -> normalized SU1901277 & ACTIVE with setup token',
    stu1Reg.status === 201 && stu1Reg.body?.student?.normalized_student_id === 'SU1901277' && Boolean(stu1Reg.body?.student?.activation_token),
    `HTTP ${stu1Reg.status} id=${stu1Reg.body?.student?.normalized_student_id}`
  );
  const stu1 = stu1Reg.body.student;

  // Duplicate with SU prefix rejected
  const dupRes = await req('/api/admin/students/register', {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({
      full_name: 'Duplicate Test',
      student_id: 'SU1901277',
      gender: 'Female',
      college: 'College of Computing',
      department: 'Computer Science',
      ad_status_id: regStatus.id,
      block_id: b1.id,
      room_id: b1Dorm1.room_id,
      bed_id: b1Dorm1Beds.body.beds[1].bed_id,
    }),
  });
  check(
    'Duplicate SU1901277 rejected after 1901277',
    dupRes.status === 409 && dupRes.body?.error === 'This Student ID is already registered in the system.',
    `HTTP ${dupRes.status} ${dupRes.body?.error}`
  );

  // Immediately available in Nightly Attendance BEFORE password setup
  const attSheet = await req(`/api/attendance?block_id=${b1.id}`, { headers: admin });
  const inAtt = (attSheet.body?.rows || []).some((r) => r.normalized_student_id === 'SU1901277');
  check('Active student appears in nightly attendance before password setup', inAtt);

  // Record a nightly attendance row so we confirm transfer/swap preserves history
  const today = new Date().toISOString().slice(0, 10);
  const attSub = await req('/api/attendance/submit', {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({
      block_id: b1.id,
      date: today,
      entries: [{ student_db_id: stu1.id, status: 'Present', remark: 'Initial test check' }],
    }),
  });
  check('Nightly attendance saved for SU1901277', attSub.ok, `HTTP ${attSub.status}`);

  // 5. Concurrent bed allocation race condition (same bed requested twice in parallel)
  const targetBed = b1Dorm1Beds.body.beds[2].bed_id;
  const [raceA, raceB] = await Promise.all([
    req('/api/admin/students/register', {
      method: 'POST',
      headers: admin,
      body: JSON.stringify({
        full_name: 'Race Student A',
        student_id: 'SU1801111',
        gender: 'Female',
        college: 'College of Computing',
        department: 'Information Systems',
        ad_status_id: regStatus.id,
        block_id: b1.id,
        room_id: b1Dorm1.room_id,
        bed_id: targetBed,
        activation_method: 'ID_SCAN',
      }),
    }),
    req('/api/admin/students/register', {
      method: 'POST',
      headers: admin,
      body: JSON.stringify({
        full_name: 'Race Student B',
        student_id: 'SU1802222',
        gender: 'Female',
        college: 'College of Computing',
        department: 'Information Systems',
        ad_status_id: regStatus.id,
        block_id: b1.id,
        room_id: b1Dorm1.room_id,
        bed_id: targetBed,
        activation_method: 'ID_SCAN',
      }),
    }),
  ]);
  const statuses = [raceA.status, raceB.status].sort();
  check('Concurrent bed allocation: 1 wins (201), 1 conflicts (409)', statuses[0] === 201 && statuses[1] === 409, `statuses=${statuses.join(',')}`);
  const winner = raceA.status === 201 ? raceA.body.student : raceB.body.student;
  const loserId = raceA.status === 201 ? 'SU1802222' : 'SU1801111';
  const loserCheck = await req(`/api/admin/registration/check-id?student_id=${loserId}`, { headers: admin });
  check('Failed concurrent registration left NO partial student record', loserCheck.body?.valid === true, `${loserId} still available`);

  // 6. Single-use Student Portal Initial Password Setup
  const vOk = await req('/api/auth/student-setup/verify', {
    method: 'POST',
    body: JSON.stringify({ studentId: '1901277', token: stu1.activation_token }),
  });
  check('Single-use token verify succeeds with non-prefix ID', vOk.ok && vOk.body?.normalizedStudentId === 'SU1901277');

  const cOk = await req('/api/auth/student-setup/complete', {
    method: 'POST',
    body: JSON.stringify({
      studentId: 'SU1901277',
      token: stu1.activation_token,
      password: 'MyStrongPassword@2026',
      confirmPassword: 'MyStrongPassword@2026',
    }),
  });
  check('Single-use password setup completes', cOk.ok, `HTTP ${cOk.status}`);

  const reuse = await req('/api/auth/student-setup/complete', {
    method: 'POST',
    body: JSON.stringify({
      studentId: 'SU1901277',
      token: stu1.activation_token,
      password: 'AnotherPassword@2026',
      confirmPassword: 'AnotherPassword@2026',
    }),
  });
  check('Reusing consumed activation token rejected (403)', reuse.status === 403, `HTTP ${reuse.status}`);

  const stuLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: 'SU1901277', password: 'MyStrongPassword@2026', expectedRole: 'student' }),
  });
  check('Student logs in with newly set password', stuLogin.ok && Boolean(stuLogin.body?.token), `HTTP ${stuLogin.status}`);
  const studentAuth = { Authorization: `Bearer ${stuLogin.body.token}` };

  // 7. Transfer & Atomic Bed Swap
  const b11Dorms = await req(`/api/admin/registration/blocks/${b11.id}/dorms`, { headers: admin });
  const b11Beds = await req(`/api/admin/registration/dorms/${b11Dorms.body.dorms[0].room_id}/beds`, { headers: admin });

  const badGenderTransfer = await req(`/api/admin/students/${stu1.id}/transfer`, {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({ bed_id: b11Beds.body.beds[0].bed_id, reason: 'Invalid male block' }),
  });
  check('Female student blocked from transferring to male block B11', badGenderTransfer.status === 400, `HTTP ${badGenderTransfer.status}`);

  const goodTransfer = await req(`/api/admin/students/${stu1.id}/transfer`, {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({ bed_id: b1Dorm2Beds.body.beds[0].bed_id, reason: 'Valid dorm move' }),
  });
  check('Valid transfer succeeds', goodTransfer.ok, goodTransfer.body?.transfer?.to);

  const swapRes = await req('/api/admin/students/swap', {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({ studentAId: stu1.id, studentBId: winner.id, reason: 'Mutual swap test' }),
  });
  check('Atomic bed swap succeeds', swapRes.ok, `HTTP ${swapRes.status}`);

  // Confirm attendance record is still intact after transfer & swap
  const histAfter = await req(`/api/students/${stu1.id}`, { headers: admin });
  check('Attendance history preserved after transfer & swap', (histAfter.body?.attendance || []).length >= 1, `records=${histAfter.body?.attendance?.length}`);

  // 8. Controlled Deactivation releases bed
  const deact = await req(`/api/admin/students/${winner.id}/deactivate`, {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({ reason: 'End of semester test' }),
  });
  check('Controlled deactivation succeeds', deact.ok, `HTTP ${deact.status}`);
  const dorm2BedsAfter = await req(`/api/admin/registration/dorms/${b1Dorm2.room_id}/beds`, { headers: admin });
  check('Released bed becomes available again', dorm2BedsAfter.body.beds[0].available === true);

  // 9. Three-step Bulk Import (Dry-run -> Commit -> Errors CSV)
  const importRows = [
    { rowNumber: 2, full_name: 'Valid Student', student_id: 'SU1605555', gender: 'Female', college: 'Science', department: 'Physics', admission_status: 'Regular / Degree', block_code: 'B2', dorm_number: 'Dorm 1', bed_number: '1' },
    { rowNumber: 3, full_name: 'Out Range Batch', student_id: 'SU1305555', gender: 'Female', college: 'Science', department: 'Physics', admission_status: 'Regular / Degree', block_code: 'B2', dorm_number: 'Dorm 1', bed_number: '2' },
    { rowNumber: 4, full_name: 'Dup In File', student_id: '1605555', gender: 'Female', college: 'Science', department: 'Physics', admission_status: 'Regular / Degree', block_code: 'B2', dorm_number: 'Dorm 1', bed_number: '3' },
    { rowNumber: 5, full_name: 'Gender Mismatch', student_id: 'SU1705555', gender: 'Male', college: 'Science', department: 'Physics', admission_status: 'Regular / Degree', block_code: 'B2', dorm_number: 'Dorm 1', bed_number: '4' },
    { rowNumber: 6, full_name: 'Over Type A Dorm Limit', student_id: 'SU1706666', gender: 'Female', college: 'Science', department: 'Physics', admission_status: 'Regular / Degree', block_code: 'B1', dorm_number: 'Dorm 52', bed_number: '1' },
  ];
  const dry = await req('/api/admin/students/import/dry-run', {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({ fileName: 'test_batch.xlsx', rows: importRows }),
  });
  check('Bulk dry-run identifies 1 valid and 4 invalid rows', dry.ok && dry.body.validCount === 1 && dry.body.invalidCount === 4, `valid=${dry.body?.validCount}, invalid=${dry.body?.invalidCount}`);

  const dryCheckNoCreate = await req('/api/admin/registration/check-id?student_id=SU1605555', { headers: admin });
  check('Dry-run creates ZERO student accounts', dryCheckNoCreate.body?.valid === true);

  const commit = await req('/api/admin/students/import/commit', {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({ import_id: dry.body.import_id, fileName: 'test_batch.xlsx', rows: importRows }),
  });
  check('Bulk commit activates only valid row (partial success)', commit.ok && commit.body.succeeded === 1 && commit.body.failed === 4 && commit.body.status === 'PARTIAL', `status=${commit.body?.status}`);

  const errCsv = await req(`/api/admin/students/import/batches/${dry.body.import_id}/errors.csv`, { headers: admin });
  check('Downloadable bulk import error report CSV works', errCsv.ok && String(errCsv.body).includes('Row Number'));

  // 10. Security: Student cannot access Admin endpoints
  const blockedReg = await req('/api/admin/students/register', { method: 'POST', headers: studentAuth, body: JSON.stringify({}) });
  const blockedDash = await req('/api/admin/registration/dashboard', { headers: studentAuth });
  const blockedUnauth = await req('/api/admin/registration/dashboard');
  check('Student blocked from Admin register endpoint (403)', blockedReg.status === 403);
  check('Student blocked from Admin dashboard endpoint (403)', blockedDash.status === 403);
  check('Unauthenticated blocked from Admin dashboard endpoint (401)', blockedUnauth.status === 401);

  // 11. Audit logs recorded
  const audit = await req('/api/audit-logs', { headers: admin });
  const actions = new Set((audit.body?.logs || []).map((l) => l.action));
  check(
    'Audit logs contain registration, password setup, transfer, swap, deactivation, import',
    actions.has('STUDENT_ADMIN_REGISTERED') &&
      actions.has('STUDENT_PASSWORD_SETUP') &&
      actions.has('STUDENT_TRANSFERRED') &&
      actions.has('STUDENT_BED_SWAPPED') &&
      actions.has('STUDENT_DEACTIVATED') &&
      actions.has('BULK_IMPORT_COMMITTED'),
    `found=${[...actions].filter((a) => a.startsWith('STUDENT_') || a.startsWith('BULK_')).join(', ')}`
  );

  // 12. Registration Dashboard KPIs derived from DB
  const dash = await req('/api/admin/registration/dashboard', { headers: admin });
  check('Registration dashboard returns live DB statistics', dash.ok && dash.body?.summary?.totalActive >= 2 && dash.body?.summary?.totalBeds === 9270, JSON.stringify(dash.body?.summary));

  console.log(`\nV6_ACCEPTANCE_SUMMARY: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
