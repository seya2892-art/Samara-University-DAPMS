// Automated acceptance test suite for DAPMS v7:
// Roster normalization, Admin bypass, Mismatch review/override, 5-service DB enforcement,
// Student own facility reports, Campus map API, bulk import with program, and migration_v7 download.

const BASE = process.env.DAPMS_URL || 'http://127.0.0.1:3000';
const ADMIN_ID = process.env.DAPMS_ADMIN_ID || 'ADM-001';
const ADMIN_PWD = process.env.DAPMS_DEFAULT_PASSWORD || 'Samara@2026';
const EXACT_RESTRICTED_MSG =
  'Access to this service is currently restricted. Please contact the University Administration.';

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
  const ct = res.headers.get('content-type') || '';
  const body = ct.includes('application/json') ? await res.json() : await res.text();
  return { status: res.status, ok: res.ok, body, headers: res.headers };
}

async function loginStudent(studentId, password) {
  const r = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: studentId, password, expectedRole: 'student' }),
  });
  return r.body?.token ? { Authorization: `Bearer ${r.body.token}` } : null;
}

async function main() {
  // 1. Admin login & clean baseline check
  const adminLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: ADMIN_ID, password: ADMIN_PWD, expectedRole: 'admin' }),
  });
  check('Admin login succeeds', adminLogin.ok && Boolean(adminLogin.body?.token), `HTTP ${adminLogin.status}`);
  if (!adminLogin.body?.token) process.exit(1);
  const admin = { Authorization: `Bearer ${adminLogin.body.token}` };

  const svcDefs = await req('/api/admin/services/definitions', { headers: admin });
  check(
    'Exactly 5 default service definitions seeded',
    svcDefs.ok && Array.isArray(svcDefs.body?.services) && svcDefs.body.services.length === 5,
    `count=${svcDefs.body?.services?.length}`
  );

  // Load blocks/dorms/beds and admission status
  const fBlocks = await req('/api/admin/registration/blocks?gender=Female', { headers: admin });
  const mBlocks = await req('/api/admin/registration/blocks?gender=Male', { headers: admin });
  const b1 = fBlocks.body.blocks.find((b) => b.block_code === 'B1');
  const b11 = mBlocks.body.blocks.find((b) => b.block_code === 'B11');
  const b1Dorms = await req(`/api/admin/registration/blocks/${b1.id}/dorms`, { headers: admin });
  const b11Dorms = await req(`/api/admin/registration/blocks/${b11.id}/dorms`, { headers: admin });
  const b1Dorm1Beds = await req(`/api/admin/registration/dorms/${b1Dorms.body.dorms[0].room_id}/beds`, { headers: admin });
  const b11Dorm1Beds = await req(`/api/admin/registration/dorms/${b11Dorms.body.dorms[0].room_id}/beds`, { headers: admin });
  const cat = await req('/api/admin/catalog', { headers: admin });
  const regStatus = (cat.body?.admission_statuses || []).find((s) => s.code === 'REG');

  // 2. Active batch & format validation across Admin reg, self-reg, and bulk import
  for (const badId of ['SU1300001', 'SU2000001', 'ABC123']) {
    const rAdm = await req('/api/admin/students/register', {
      method: 'POST',
      headers: admin,
      body: JSON.stringify({
        full_name: 'Bad Batch Student',
        student_id: badId,
        gender: 'Female',
        college: 'Test College',
        department: 'Test Dept',
        program: 'BSc Test',
        ad_status_id: regStatus.id,
        block_id: b1.id,
        room_id: b1Dorms.body.dorms[0].room_id,
        bed_id: b1Dorm1Beds.body.beds[0].bed_id,
      }),
    });
    check(`Admin reg rejects invalid/out-of-range ID ${badId}`, rAdm.status === 400, `HTTP ${rAdm.status}`);

    const rSelf = await req('/api/auth/request-activation/student', {
      method: 'POST',
      body: JSON.stringify({
        studentId: badId,
        fullName: 'Bad Batch Student',
        college: 'Test College',
        department: 'Test Dept',
        program: 'BSc Test',
        password: 'Password@123',
        confirmPassword: 'Password@123',
      }),
    });
    check(`Self-reg rejects invalid/out-of-range ID ${badId}`, rSelf.status === 400, `HTTP ${rSelf.status}`);
  }

  const badDry = await req('/api/admin/students/import/dry-run', {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({
      fileName: 'bad-batch.csv',
      rows: [
        { rowNumber: 2, full_name: 'Out Range', student_id: 'SU1300001', gender: 'Female', college: 'Test', department: 'Test', program: 'BSc', block_code: 'B1', dorm_number: '1', bed_number: '1' },
        { rowNumber: 3, full_name: 'Bad Format', student_id: 'ABC123', gender: 'Female', college: 'Test', department: 'Test', program: 'BSc', block_code: 'B1', dorm_number: '1', bed_number: '2' },
      ],
    }),
  });
  check(
    'Bulk import dry-run rejects out-of-range & bad-format IDs',
    badDry.ok && badDry.body?.invalidCount === 2 && badDry.body?.validCount === 0,
    `valid=${badDry.body?.validCount}, invalid=${badDry.body?.invalidCount}`
  );

  // 3. Admin registers Student A NOT in pre-existing student_registry -> bypasses roster check, creates 5 ACTIVE services
  const stuAReg = await req('/api/admin/students/register', {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({
      full_name: 'Selamawit Bekele',
      student_id: 'SU1801001',
      gender: 'Female',
      college: 'Engineering & Technology',
      department: 'Computer Science',
      program: 'BSc Computer Science',
      ad_status_id: regStatus.id,
      block_id: b1.id,
      room_id: b1Dorms.body.dorms[0].room_id,
      bed_id: b1Dorm1Beds.body.beds[0].bed_id,
      activation_method: 'MANUAL_FORM',
    }),
  });
  check(
    'Admin registers student not in roster & provisions 5 ACTIVE services',
    stuAReg.status === 201 &&
      stuAReg.body?.student?.normalized_student_id === 'SU1801001' &&
      Array.isArray(stuAReg.body?.student?.services) &&
      stuAReg.body.student.services.length === 5 &&
      stuAReg.body.student.services.every((s) => s.service_status === 'ACTIVE'),
    `HTTP ${stuAReg.status} services=${stuAReg.body?.student?.services?.length}`
  );
  const stuA = stuAReg.body.student;

  // Set up password for Student A via single-use token
  const stuASetup = await req('/api/auth/student-setup/complete', {
    method: 'POST',
    body: JSON.stringify({
      studentId: 'SU1801001',
      token: stuA.activation_token,
      password: 'StudentA@2026',
      confirmPassword: 'StudentA@2026',
    }),
  });
  check('Student A completes password setup', stuASetup.ok, `HTTP ${stuASetup.status}`);
  const stuAAuth = await loginStudent('SU1801001', 'StudentA@2026');
  check('Student A logs in', Boolean(stuAAuth), stuAAuth ? 'ok' : 'failed');

  // Verify no duplicate service rows
  const stuASvcs = await req('/api/student/services', { headers: stuAAuth });
  const uniqueCodes = new Set((stuASvcs.body?.services || []).map((s) => s.service_code));
  check(
    'Student A has 5 unique default services',
    stuASvcs.ok && stuASvcs.body.services.length === 5 && uniqueCodes.size === 5,
    `total=${stuASvcs.body?.services?.length}, unique=${uniqueCodes.size}`
  );

  // 4. Student self-registration normalization (& vs and, hyphens, extra spaces, casing)
  const stuBSeed = await req('/api/students', {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({
      student_id: 'SU1801002',
      full_name: 'Abebe Kebede',
      gender: 'Male',
      college: 'Engineering & Technology',
      department: 'Computer-Science',
      program: 'BSc Computer Science',
      admission_status: 'Regular',
      block_id: b11.id,
    }),
  });
  check('Legacy admin roster create SU1801002 succeeds', stuBSeed.status === 201, `HTTP ${stuBSeed.status}`);

  const normSelfReg = await req('/api/auth/request-activation/student', {
    method: 'POST',
    body: JSON.stringify({
      studentId: '1801002',
      fullName: '  abebe   kebede ',
      college: 'engineering  and  technology',
      department: 'computer   science',
      program: 'bsc-computer science',
      password: 'StudentB@2026',
      confirmPassword: 'StudentB@2026',
    }),
  });
  check(
    'Self-reg normalization (&/and, hyphens, spaces, case) passes exact match',
    normSelfReg.status === 201 && normSelfReg.body?.status === 'PENDING',
    `HTTP ${normSelfReg.status} ${normSelfReg.body?.error || normSelfReg.body?.status}`
  );

  // Approve Student B normally (no mismatch)
  const approvals1 = await req('/api/admin/approvals', { headers: admin });
  const reqB = (approvals1.body?.requests || []).find((r) => r.identifier === 'SU1801002' && r.role === 'student');
  const approveB = await req(`/api/admin/approvals/${reqB.id}/approve`, { method: 'POST', headers: admin, body: JSON.stringify({}) });
  check('Approve normalized Student B request succeeds', approveB.ok, `HTTP ${approveB.status}`);
  const stuBAuth = await loginStudent('SU1801002', 'StudentB@2026');
  check('Student B logs in', Boolean(stuBAuth), stuBAuth ? 'ok' : 'failed');

  // 5. Genuine mismatch returns 403 + field-level details + allowReviewRequest flow
  const stuCSeed = await req('/api/students', {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({
      student_id: 'SU1801003',
      full_name: 'Chaltu Gemechu',
      gender: 'Female',
      college: 'Business & Economics',
      department: 'Accounting',
      program: 'BA Accounting',
      admission_status: 'Regular',
      block_id: b1.id,
    }),
  });
  check('Seed Student C for mismatch flow', stuCSeed.status === 201, `HTTP ${stuCSeed.status}`);

  const mismatchDeny = await req('/api/auth/request-activation/student', {
    method: 'POST',
    body: JSON.stringify({
      studentId: 'SU1801003',
      fullName: 'Chaltu Gemechu',
      college: 'Health Sciences',
      department: 'Nursing',
      program: 'BA Accounting',
      password: 'StudentC@2026',
      confirmPassword: 'StudentC@2026',
    }),
  });
  check(
    'Genuine mismatch returns 403 with field-level details and canRequestReview=true',
    mismatchDeny.status === 403 &&
      mismatchDeny.body?.canRequestReview === true &&
      Array.isArray(mismatchDeny.body?.mismatchedFields) &&
      mismatchDeny.body.mismatchedFields.includes('college') &&
      mismatchDeny.body.mismatchedFields.includes('department'),
    `HTTP ${mismatchDeny.status} fields=${JSON.stringify(mismatchDeny.body?.mismatchedFields)}`
  );

  const mismatchSubmit = await req('/api/auth/request-activation/student', {
    method: 'POST',
    body: JSON.stringify({
      studentId: 'SU1801003',
      fullName: 'Chaltu Gemechu',
      college: 'Health Sciences',
      department: 'Nursing',
      program: 'BA Accounting',
      password: 'StudentC@2026',
      confirmPassword: 'StudentC@2026',
      allowReviewRequest: true,
    }),
  });
  check(
    'Mismatch review request saved as PENDING flagged mismatch_detected=1',
    mismatchSubmit.status === 201 && mismatchSubmit.body?.mismatchDetected === true,
    `HTTP ${mismatchSubmit.status} mismatchDetected=${mismatchSubmit.body?.mismatchDetected}`
  );

  const approvals2 = await req('/api/admin/approvals', { headers: admin });
  const reqC = (approvals2.body?.requests || []).find((r) => r.identifier === 'SU1801003' && r.role === 'student');
  check('Admin approvals surfaces mismatch_detected=1', reqC && reqC.mismatch_detected === 1, `mismatch=${reqC?.mismatch_detected}`);

  // Approving mismatched request without override fails 400
  const overrideFail = await req(`/api/admin/approvals/${reqC.id}/approve`, {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({}),
  });
  check('Approve mismatched request without override confirmation fails 400', overrideFail.status === 400, `HTTP ${overrideFail.status}`);

  // Approving with override confirmation + reason succeeds and logs audit
  const overrideOk = await req(`/api/admin/approvals/${reqC.id}/approve`, {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({
      overrideConfirmed: true,
      overrideReason: 'Verified registrar department transfer letter.',
      college: 'Business & Economics',
      department: 'Nursing',
    }),
  });
  check('Approve mismatched request with override confirmation & reason succeeds', overrideOk.ok, `HTTP ${overrideOk.status} ${overrideOk.body?.error || ''}`);

  const auditRes = await req('/api/audit-logs?limit=30', { headers: admin });
  const hasOverrideAudit = (auditRes.body?.logs || []).some((l) => l.action === 'STUDENT_ROSTER_MISMATCH_OVERRIDDEN');
  check('Override logged in audit_logs', hasOverrideAudit);

  // 6. Service restriction enforcement (403 exact message) & restore
  const restrictNoReason = await req(`/api/admin/students/${stuA.id}/services/FACILITY_DAMAGE_REPORT`, {
    method: 'PUT',
    headers: admin,
    body: JSON.stringify({ service_status: 'RESTRICTED', reason: '' }),
  });
  check('Restricting service without reason fails 400', restrictNoReason.status === 400, `HTTP ${restrictNoReason.status}`);

  const restrictOk = await req(`/api/admin/students/${stuA.id}/services/FACILITY_DAMAGE_REPORT`, {
    method: 'PUT',
    headers: admin,
    body: JSON.stringify({ service_status: 'RESTRICTED', reason: 'Pending room inspection clearance.' }),
  });
  check('Admin restricts FACILITY_DAMAGE_REPORT with reason', restrictOk.ok, `HTTP ${restrictOk.status}`);

  const stuAReportBlocked = await req('/api/student/facility-reports', { headers: stuAAuth });
  check(
    'Restricted student facility report endpoint returns 403 exact message',
    stuAReportBlocked.status === 403 && stuAReportBlocked.body?.error === EXACT_RESTRICTED_MSG,
    `HTTP ${stuAReportBlocked.status} "${stuAReportBlocked.body?.error}"`
  );

  // Restrict CAMPUS_MAP_GPS -> 403, then restore
  await req(`/api/admin/students/${stuA.id}/services/CAMPUS_MAP_GPS`, {
    method: 'PUT',
    headers: admin,
    body: JSON.stringify({ service_status: 'RESTRICTED', reason: 'Temporary campus map hold.' }),
  });
  const mapBlocked = await req('/api/student/map', { headers: stuAAuth });
  check(
    'Restricted CAMPUS_MAP_GPS returns 403 exact message',
    mapBlocked.status === 403 && mapBlocked.body?.error === EXACT_RESTRICTED_MSG,
    `HTTP ${mapBlocked.status}`
  );
  await req(`/api/admin/students/${stuA.id}/services/CAMPUS_MAP_GPS`, {
    method: 'PUT',
    headers: admin,
    body: JSON.stringify({ service_status: 'ACTIVE', reason: 'Cleared.' }),
  });
  const mapOk = await req('/api/student/map', { headers: stuAAuth });
  check(
    'Restored CAMPUS_MAP_GPS returns campus center + assigned block only',
    mapOk.ok && Boolean(mapOk.body?.campus) && mapOk.body?.assignedBlock?.block_code === 'B1',
    `HTTP ${mapOk.status} block=${mapOk.body?.assignedBlock?.block_code}`
  );

  // Restore FACILITY_DAMAGE_REPORT and test ownership isolation
  await req(`/api/admin/students/${stuA.id}/services/FACILITY_DAMAGE_REPORT`, {
    method: 'PUT',
    headers: admin,
    body: JSON.stringify({ service_status: 'ACTIVE', reason: 'Inspection complete.' }),
  });
  const reportPost = await req('/api/student/facility-reports', {
    method: 'POST',
    headers: stuAAuth,
    body: JSON.stringify({
      category: 'Electrical switch',
      location_detail: 'B1 · Floor 1 · Dorm 1',
      description: 'Wall charging switch near Bed 1 is loose.',
    }),
  });
  check('Student A submits own facility damage report', reportPost.status === 201, `HTTP ${reportPost.status}`);

  const stuAReports = await req('/api/student/facility-reports', { headers: stuAAuth });
  const stuBReports = await req('/api/student/facility-reports', { headers: stuBAuth });
  check(
    'Student facility reports ownership enforced (B cannot see A reports)',
    stuAReports.ok && stuAReports.body.reports.length === 1 && stuBReports.ok && stuBReports.body.reports.length === 0,
    `A=${stuAReports.body?.reports?.length}, B=${stuBReports.body?.reports?.length}`
  );

  // 7. Manually revoke optional service, deactivate student, verify all restricted & no silent reactivation, then explicitly reactivate
  await req(`/api/admin/students/${stuA.id}/services/CAMPUS_MAP_GPS`, {
    method: 'PUT',
    headers: admin,
    body: JSON.stringify({ service_status: 'REVOKED', reason: 'Manually revoked optional map access.' }),
  });
  const deact = await req(`/api/admin/students/${stuA.id}/deactivate`, {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({ reason: 'Semester withdrawal.' }),
  });
  check('Deactivating student succeeds', deact.ok, `HTTP ${deact.status}`);

  const dupDeact = await req('/api/admin/students/register', {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({
      full_name: 'Selamawit Bekele',
      student_id: 'SU1801001',
      gender: 'Female',
      college: 'Engineering & Technology',
      department: 'Computer Science',
      program: 'BSc Computer Science',
      ad_status_id: regStatus.id,
      block_id: b1.id,
      room_id: b1Dorms.body.dorms[0].room_id,
      bed_id: b1Dorm1Beds.body.beds[0].bed_id,
    }),
  });
  check('Duplicate registration rejects silent reactivation of deactivated student', dupDeact.status === 409, `HTTP ${dupDeact.status}`);

  const react = await req(`/api/admin/students/${stuA.id}/reactivate`, {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({ reason: 'Re-admitted by Registrar.' }),
  });
  const reactSvcs = react.body?.services || [];
  const mapAfterReact = reactSvcs.find((s) => s.service_code === 'CAMPUS_MAP_GPS');
  const dormAfterReact = reactSvcs.find((s) => s.service_code === 'DORM_BED_ACCESS');
  check(
    'Explicit reactivation restores core services WITHOUT restoring manually revoked optional service',
    react.ok && dormAfterReact?.service_status === 'ACTIVE' && mapAfterReact?.service_status === 'REVOKED',
    `dorm=${dormAfterReact?.service_status}, map=${mapAfterReact?.service_status}`
  );

  // 8. Bulk import dry-run + commit with program column creates 5 ACTIVE services
  const importRows = [
    {
      rowNumber: 2,
      full_name: 'Dagmawi Yohannes',
      student_id: 'SU1702001',
      gender: 'Male',
      college: 'Engineering & Technology',
      department: 'Software Engineering',
      program: 'BSc Software Engineering',
      admission_status: 'Regular',
      block_code: 'B11',
      dorm_number: '1',
      bed_number: '2',
    },
  ];
  const dry = await req('/api/admin/students/import/dry-run', {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({ fileName: 'v7-import.csv', rows: importRows }),
  });
  check('Bulk import dry-run validates row with program column', dry.ok && dry.body?.validCount === 1, `valid=${dry.body?.validCount}`);
  const commit = await req('/api/admin/students/import/commit', {
    method: 'POST',
    headers: admin,
    body: JSON.stringify({ import_id: dry.body?.import_id, fileName: 'v7-import.csv', rows: importRows }),
  });
  check('Bulk import commit succeeds', commit.ok && commit.body?.succeeded === 1, `succeeded=${commit.body?.succeeded}`);

  const importedStuList = await req('/api/students?search=SU1702001', { headers: admin });
  const importedStu = (importedStuList.body?.students || []).find((s) => (s.normalized_student_id || s.student_id) === 'SU1702001');
  check(
    'Imported student has program & 5 active services',
    Boolean(importedStu) &&
      importedStu.program === 'BSc Software Engineering' &&
      importedStu.service_active_count === 5 &&
      importedStu.service_total_count === 5,
    `program="${importedStu?.program}", active=${importedStu?.service_active_count}/${importedStu?.service_total_count}`
  );

  // 9. migration_v7 SQL download route (auth-protected)
  const dlAnon = await req('/api/download/sql/migration_v7');
  check('GET /api/download/sql/migration_v7 rejects unauthenticated (401)', dlAnon.status === 401, `HTTP ${dlAnon.status}`);
  const dl = await req('/api/download/sql/migration_v7', { headers: admin });
  check('GET /api/download/sql/migration_v7 returns 200 for Admin', dl.status === 200 && typeof dl.body === 'string' && dl.body.includes('student_service_access'), `HTTP ${dl.status}`);

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
