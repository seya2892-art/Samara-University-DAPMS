/**
 * v8 Student Self-Registration, Pending Portal, Admin Approval Queue,
 * Atomic Bed Allocation & Service Activation Acceptance Test Suite.
 *
 * Run against live server with clean baseline DB (snapshotted to restore afterward).
 */
const BASE = process.env.DAPMS_TEST_URL || 'http://127.0.0.1:3000';
const ADMIN_ID = process.env.DAPMS_ADMIN_ID || 'ADM-001';
const ADMIN_PW = process.env.DAPMS_DEFAULT_PASSWORD || 'Samara@2026';

let passed = 0;
let failed = 0;

function check(name, cond, detail = '') {
  if (cond) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function req(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, opts);
  const contentType = res.headers.get('content-type') || '';
  let data = null;
  if (contentType.includes('application/json')) {
    data = await res.json();
  } else {
    data = await res.text();
  }
  return { status: res.status, headers: res.headers, data };
}

function auth(token) {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

// Valid 1x1 PNG data URL for private ID document upload test
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function main() {
  console.log('=== v8 Self-Registration & Admin Approval Acceptance Suite ===');

  // 1. Admin Login
  const adminLogin = await req('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loginId: ADMIN_ID, password: ADMIN_PW, expectedRole: 'admin' }),
  });
  check('Admin login succeeds', adminLogin.status === 200 && Boolean(adminLogin.data?.token), JSON.stringify(adminLogin.data));
  const adminToken = adminLogin.data?.token;

  // 2. Public block/dorm/bed lookup & gender rules
  const femBlocks = await req('/api/public/registration/blocks?gender=Female');
  check('Public Female blocks returns B1–B10 (10 blocks)', femBlocks.status === 200 && femBlocks.data?.blocks?.length === 10);
  const maleBlocks = await req('/api/public/registration/blocks?gender=Male');
  check('Public Male blocks returns B11–B25 (15 blocks)', maleBlocks.status === 200 && maleBlocks.data?.blocks?.length === 15);

  const femBlock1 = femBlocks.data.blocks[0];
  const maleBlock11 = maleBlocks.data.blocks[0];
  const femDorms = await req(`/api/public/registration/blocks/${femBlock1.id}/dorms`);
  const maleDorms = await req(`/api/public/registration/blocks/${maleBlock11.id}/dorms`);
  check('Female B1 dorms loaded (Type A = 51)', femDorms.status === 200 && femDorms.data?.dorms?.length === 51);
  const femDorm1 = femDorms.data.dorms[0];
  const maleDorm1 = maleDorms.data.dorms[0];
  const femBeds = await req(`/api/public/registration/dorms/${femDorm1.room_id}/beds`);
  const maleBeds = await req(`/api/public/registration/dorms/${maleDorm1.room_id}/beds`);
  check('Dorm 1 has 6 available beds', femBeds.status === 200 && femBeds.data?.beds?.length === 6);
  const targetFemBed = femBeds.data.beds[0];
  const targetMaleBed = maleBeds.data.beds[0];
  const secondMaleBed = maleBeds.data.beds[1];

  // 3. Active batch validation (2014–2019 E.C.)
  const badBatch13 = await req('/api/public/student/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      studentId: 'SU1301234',
      fullName: 'Old Batch Test',
      gender: 'Female',
      college: 'College Test',
      department: 'Dept Test',
      program: 'BSc',
      admission_status: 'Regular',
      block_id: femBlock1.id,
      room_id: femDorm1.room_id,
      bed_id: targetFemBed.bed_id,
      password: 'Password@123',
      confirmPassword: 'Password@123',
    }),
  });
  check('Rejects 2013 E.C. batch (SU1301234)', badBatch13.status === 400);

  const badBatch20 = await req('/api/public/student/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      studentId: 'SU2001234',
      fullName: 'Future Batch Test',
      gender: 'Male',
      college: 'College Test',
      department: 'Dept Test',
      program: 'BSc',
      admission_status: 'Regular',
      block_id: maleBlock11.id,
      room_id: maleDorm1.room_id,
      bed_id: targetMaleBed.bed_id,
      password: 'Password@123',
      confirmPassword: 'Password@123',
    }),
  });
  check('Rejects 2020 E.C. batch (SU2001234)', badBatch20.status === 400);

  const genderMismatch = await req('/api/public/student/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      studentId: 'SU1401234',
      fullName: 'Gender Block Mismatch',
      gender: 'Male',
      college: 'College Test',
      department: 'Dept Test',
      program: 'BSc',
      admission_status: 'Regular',
      block_id: femBlock1.id,
      room_id: femDorm1.room_id,
      bed_id: targetFemBed.bed_id,
      password: 'Password@123',
      confirmPassword: 'Password@123',
    }),
  });
  check('Rejects male student requesting Female block', genderMismatch.status === 400);

  // 4. Student self-registration WITHOUT pre-existing roster record + ID image upload (succeeds!)
  const regFem = await req('/api/public/student/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      studentId: '1401234',
      fullName: 'Amina Hassan Ali',
      gender: 'Female',
      college: 'College of Engineering & Technology',
      department: 'Computer Science',
      program: 'BSc Computer Science',
      admission_status: 'Regular',
      block_id: femBlock1.id,
      room_id: femDorm1.room_id,
      bed_id: targetFemBed.bed_id,
      registrationMethod: 'ID_SCAN',
      idImageDataUrl: TINY_PNG_DATA_URL,
      idImageFileName: 'amina-id.png',
      password: 'Password@123',
      confirmPassword: 'Password@123',
    }),
  });
  check(
    'Self-reg succeeds WITHOUT pre-existing roster record & returns exact message',
    regFem.status === 201 &&
      regFem.data?.application_status === 'PENDING_APPROVAL' &&
      regFem.data?.student_id === 'SU1401234' &&
      regFem.data?.message === 'Registration submitted! Waiting for Admin approval.',
    JSON.stringify(regFem.data)
  );
  const appFemId = regFem.data?.application_id;

  // Duplicate pending submission rejected
  const dupPending = await req('/api/public/student/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      studentId: 'SU1401234',
      fullName: 'Amina Hassan Ali',
      gender: 'Female',
      college: 'College of Engineering & Technology',
      department: 'Computer Science',
      program: 'BSc Computer Science',
      admission_status: 'Regular',
      block_id: femBlock1.id,
      room_id: femDorm1.room_id,
      bed_id: targetFemBed.bed_id,
      password: 'Password@123',
      confirmPassword: 'Password@123',
    }),
  });
  check('Duplicate pending Student ID rejected (409)', dupPending.status === 409);

  // Requested bed MUST remain available (NOT reserved!)
  const bedsAfterPending = await req(`/api/public/registration/dorms/${femDorm1.room_id}/beds`);
  const femBedAfter = bedsAfterPending.data?.beds?.find((b) => b.bed_id === targetFemBed.bed_id);
  check('Requested bed remains AVAILABLE while pending approval', femBedAfter?.is_available === true);

  // Pending student does NOT appear in nightly attendance
  const attSheet = await req(`/api/attendance?block_id=${femBlock1.id}`, { headers: auth(adminToken) });
  const inSheet = (attSheet.data?.rows || []).some((s) => s.student_id === 'SU1401234');
  check('Pending student does NOT appear in nightly attendance', attSheet.status === 200 && inSheet === false, `status=${attSheet.status}`);

  // 5. Pending student signs in -> restricted portal ONLY
  const femLogin = await req('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loginId: 'SU1401234', password: 'Password@123', expectedRole: 'student' }),
  });
  check(
    'Pending student can sign in to restricted portal',
    femLogin.status === 200 && femLogin.data?.user?.account_status === 'PENDING_APPROVAL',
    JSON.stringify(femLogin.data)
  );
  const femToken = femLogin.data?.token;

  const femApp = await req('/api/student/application', { headers: auth(femToken) });
  check('Pending student can view own application & history', femApp.status === 200 && femApp.data?.application?.history?.length >= 1);

  const femServices = await req('/api/student/services', { headers: auth(femToken) });
  check(
    'Pending student sees all 5 services as RESTRICTED',
    femServices.status === 200 &&
      femServices.data?.services?.length === 5 &&
      femServices.data.services.every((s) => s.service_status === 'RESTRICTED'),
    JSON.stringify(femServices.data)
  );

  // Blocked active/admin endpoints return 403
  const blockedRoutes = [
    '/api/dashboard/student',
    '/api/student/accommodation',
    '/api/student/attendance',
    '/api/student/facility-reports',
    '/api/student/map',
    '/api/requests',
    '/api/admin/registration-requests',
  ];
  for (const r of blockedRoutes) {
    const res = await req(r, { headers: auth(femToken) });
    check(`Pending student blocked (403) on ${r}`, res.status === 403, `got ${res.status}`);
  }

  // Private ID document security checks
  const docUnauth = await req(`/api/admin/registration-requests/${appFemId}/document`);
  check('ID image route returns 401 unauthenticated', docUnauth.status === 401);

  const docOwn = await req('/api/student/application/document', { headers: auth(femToken) });
  check(
    'Owning student can fetch own ID image with nosniff & private cache-control',
    docOwn.status === 200 &&
      docOwn.headers.get('x-content-type-options') === 'nosniff' &&
      (docOwn.headers.get('cache-control') || '').includes('private'),
    `status=${docOwn.status}`
  );

  const docAdmin = await req(`/api/admin/registration-requests/${appFemId}/document`, { headers: auth(adminToken) });
  check('Admin can fetch uploaded ID image with nosniff', docAdmin.status === 200 && docAdmin.headers.get('x-content-type-options') === 'nosniff');

  // 6. Test Rejection (mandatory reason), history preservation, edit & resubmission
  const badReject = await req(`/api/admin/registration-requests/${appFemId}/reject`, {
    method: 'POST',
    headers: auth(adminToken),
    body: JSON.stringify({ reason: '' }),
  });
  check('Reject without reason is refused (400)', badReject.status === 400);

  const doReject = await req(`/api/admin/registration-requests/${appFemId}/reject`, {
    method: 'POST',
    headers: auth(adminToken),
    body: JSON.stringify({ reason: 'Blurry ID card image. Please re-upload clearly.' }),
  });
  check('Admin rejects application with reason', doReject.status === 200 && doReject.data?.application_status === 'REJECTED');

  const femResubmit = await req('/api/student/application/resubmit', {
    method: 'PUT',
    headers: auth(femToken),
    body: JSON.stringify({
      fullName: 'Amina Hassan Ali',
      gender: 'Female',
      college: 'College of Engineering & Technology',
      department: 'Computer Science',
      program: 'BSc Computer Science',
      admission_status: 'Regular',
      block_id: femBlock1.id,
      room_id: femDorm1.room_id,
      bed_id: targetFemBed.bed_id,
      idImageDataUrl: TINY_PNG_DATA_URL,
      idImageFileName: 'amina-id-clear.png',
    }),
  });
  check('Rejected student can edit & resubmit back to PENDING_APPROVAL', femResubmit.status === 200 && femResubmit.data?.application_status === 'PENDING_APPROVAL');

  const femAppAfterResub = await req('/api/student/application', { headers: auth(femToken) });
  const actions = (femAppAfterResub.data?.application?.history || []).map((h) => h.action);
  check(
    'Review history preserves SUBMITTED -> REJECTED -> RESUBMITTED',
    actions.includes('SUBMITTED') && actions.includes('REJECTED') && actions.includes('RESUBMITTED'),
    JSON.stringify(actions)
  );

  // 7. Request Correction flow + second student for concurrent bed approval & cross-student ID isolation
  const regMale1 = await req('/api/public/student/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      studentId: 'SU1901277',
      fullName: 'Dawit Bekele Tadesse',
      gender: 'Male',
      college: 'College of Engineering & Technology',
      department: 'Computer Science',
      program: 'BSc Computer Science',
      admission_status: 'Regular',
      block_id: maleBlock11.id,
      room_id: maleDorm1.room_id,
      bed_id: targetMaleBed.bed_id,
      registrationMethod: 'MANUAL_FORM',
      password: 'Password@123',
      confirmPassword: 'Password@123',
    }),
  });
  const appMale1Id = regMale1.data?.application_id;
  check('Male student 1 (SU1901277) submitted PENDING_APPROVAL', regMale1.status === 201);

  const regMale2 = await req('/api/public/student/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      studentId: '1501663',
      fullName: 'Yonas Kebede Lemma',
      gender: 'Male',
      college: 'College of Engineering & Technology',
      department: 'Information Technology',
      program: 'BSc Information Technology',
      admission_status: 'Regular',
      block_id: maleBlock11.id,
      room_id: maleDorm1.room_id,
      bed_id: targetMaleBed.bed_id, // SAME bed as Male 1 to test concurrent race!
      registrationMethod: 'MANUAL_FORM',
      password: 'Password@123',
      confirmPassword: 'Password@123',
    }),
  });
  const appMale2Id = regMale2.data?.application_id;
  check('Male student 2 (SU1501663) submitted requesting SAME unreserved bed', regMale2.status === 201);

  // Cross-student ID doc access must be blocked (403)
  const male1Login = await req('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loginId: 'SU1901277', password: 'Password@123', expectedRole: 'student' }),
  });
  const male1Token = male1Login.data?.token;
  const crossDoc = await req(`/api/admin/registration-requests/${appFemId}/document`, { headers: auth(male1Token) });
  check('Cross-student access to another student ID image blocked (403)', crossDoc.status === 403);

  // Correction request & resubmit on Female app
  const doCorr = await req(`/api/admin/registration-requests/${appFemId}/request-correction`, {
    method: 'POST',
    headers: auth(adminToken),
    body: JSON.stringify({ message: 'Please verify your program spelling.' }),
  });
  check('Admin requests correction (CORRECTION_REQUESTED)', doCorr.status === 200 && doCorr.data?.application_status === 'CORRECTION_REQUESTED');

  await req('/api/student/application/resubmit', {
    method: 'PUT',
    headers: auth(femToken),
    body: JSON.stringify({
      fullName: 'Amina Hassan Ali',
      gender: 'Female',
      college: 'College of Engineering & Technology',
      department: 'Computer Science',
      program: 'BSc Computer Science',
      admission_status: 'Regular',
      block_id: femBlock1.id,
      room_id: femDorm1.room_id,
      bed_id: targetFemBed.bed_id,
    }),
  });

  // 8. Admin Queue counts
  const queueRes = await req('/api/admin/registration-requests', { headers: auth(adminToken) });
  check(
    'Admin queue shows live count of 3 pending applications',
    queueRes.status === 200 && queueRes.data?.counts?.pending === 3,
    JSON.stringify(queueRes.data?.counts)
  );

  // 9. Concurrent Approval into SAME bed -> exactly ONE 200 and ONE 409!
  const [appr1, appr2] = await Promise.all([
    req(`/api/admin/registration-requests/${appMale1Id}/approve`, {
      method: 'POST',
      headers: auth(adminToken),
      body: JSON.stringify({ confirm: true, block_id: maleBlock11.id, room_id: maleDorm1.room_id, bed_id: targetMaleBed.bed_id }),
    }),
    req(`/api/admin/registration-requests/${appMale2Id}/approve`, {
      method: 'POST',
      headers: auth(adminToken),
      body: JSON.stringify({ confirm: true, block_id: maleBlock11.id, room_id: maleDorm1.room_id, bed_id: targetMaleBed.bed_id }),
    }),
  ]);
  const statuses = [appr1.status, appr2.status].sort();
  check(
    'Concurrent approval into same bed yields ONE 200 and ONE 409',
    statuses[0] === 200 && statuses[1] === 409,
    `got ${statuses.join(', ')}`
  );

  const losingAppId = appr1.status === 409 ? appMale1Id : appMale2Id;
  const approveLosingAlt = await req(`/api/admin/registration-requests/${losingAppId}/approve`, {
    method: 'POST',
    headers: auth(adminToken),
    body: JSON.stringify({ confirm: true, block_id: maleBlock11.id, room_id: maleDorm1.room_id, bed_id: secondMaleBed.bed_id }),
  });
  check('Losing application stays PENDING and can be approved to alternative bed', approveLosingAlt.status === 200);

  // Approve Female application
  const approveFem = await req(`/api/admin/registration-requests/${appFemId}/approve`, {
    method: 'POST',
    headers: auth(adminToken),
    body: JSON.stringify({ confirm: true, block_id: femBlock1.id, room_id: femDorm1.room_id, bed_id: targetFemBed.bed_id }),
  });
  check('Admin approves Female student atomically', approveFem.status === 200 && Boolean(approveFem.data?.summary?.bed_number));

  // 10. Approved student now has ACTIVE portal, 5 ACTIVE services, accommodation, attendance visibility, and notification
  const femLoginActive = await req('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loginId: 'SU1401234', password: 'Password@123', expectedRole: 'student' }),
  });
  check('Approved student signs in as ACTIVE', femLoginActive.status === 200 && femLoginActive.data?.user?.account_status === 'ACTIVE');
  const femActiveToken = femLoginActive.data?.token;

  const activeServices = await req('/api/student/services', { headers: auth(femActiveToken) });
  check(
    'Approved student has all 5 services ACTIVE',
    activeServices.status === 200 &&
      activeServices.data?.services?.length === 5 &&
      activeServices.data.services.every((s) => s.service_status === 'ACTIVE'),
    JSON.stringify(activeServices.data)
  );

  const femDash = await req('/api/dashboard/student', { headers: auth(femActiveToken) });
  check('Approved student can access /api/dashboard/student', femDash.status === 200);

  const femAccom = await req('/api/student/accommodation', { headers: auth(femActiveToken) });
  check('Approved student can access /api/student/accommodation', femAccom.status === 200);

  const attSheetAfter = await req(`/api/attendance?block_id=${femBlock1.id}`, { headers: auth(adminToken) });
  const inSheetAfter = (attSheetAfter.data?.rows || []).some((s) => s.student_id === 'SU1401234');
  check('Approved student NOW appears in nightly attendance', attSheetAfter.status === 200 && inSheetAfter === true, `status=${attSheetAfter.status}`);

  const femNotifs = await req('/api/notifications', { headers: auth(femActiveToken) });
  check(
    'Approved student received approval notification',
    femNotifs.status === 200 && (femNotifs.data?.notifications || []).some((n) => n.type === 'REGISTRATION_APPROVED')
  );

  // 11. Workflow A (Admin Direct Registration) still works independently & students blocked
  const stuBlockAdminReg = await req('/api/admin/students/register', {
    method: 'POST',
    headers: auth(femActiveToken),
    body: JSON.stringify({}),
  });
  check('Student blocked (403) from Admin Direct Registration', stuBlockAdminReg.status === 403);

  const femBed3 = femBeds.data.beds[2];
  const adminDirect = await req('/api/admin/students/register', {
    method: 'POST',
    headers: auth(adminToken),
    body: JSON.stringify({
      student_id: 'SU1604321',
      full_name: 'Sara Mohammed Nur',
      gender: 'Female',
      college: 'College of Health Sciences',
      department: 'Nursing',
      program: 'BSc Nursing',
      admission_status: 'Regular',
      block_id: femBlock1.id,
      room_id: femDorm1.room_id,
      bed_id: femBed3.bed_id,
    }),
  });
  check('Workflow A (Admin Direct Registration) still works', adminDirect.status === 201 || adminDirect.status === 200, JSON.stringify(adminDirect.data));

  // 12. Downloadable migration_v8.sql
  const migUnauth = await req('/api/download/sql/migration_v8');
  check('migration_v8.sql returns 401 unauthenticated', migUnauth.status === 401);
  const migAdmin = await req('/api/download/sql/migration_v8', { headers: auth(adminToken) });
  check('migration_v8.sql returns 200 for Admin', migAdmin.status === 200 && String(migAdmin.data).includes('student_registration_requests'));

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Test runner fatal error:', err);
  process.exit(1);
});
