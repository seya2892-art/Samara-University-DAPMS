// Automated 12-scenario acceptance test for DAPMS v4 Admin-Approved Activation Workflow
// Runs against live server on http://127.0.0.1:3000

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const ADMIN_ID = 'ADM-001';
const ADMIN_PWD = process.env.DAPMS_DEFAULT_PASSWORD || 'Samara@2026';

let passed = 0;
let failed = 0;

async function req(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

function check(num, name, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`PASS [${num}/12] ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.error(`FAIL [${num}/12] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function run() {
  // 12 (pre-check): Verify clean startup has zero demo students & zero demo proctors before any test writes
  const adminLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: ADMIN_ID, password: ADMIN_PWD, expectedRole: 'admin' }),
  });
  check(11, 'Admin (ADM-001) can log in', adminLogin.status === 200 && Boolean(adminLogin.body?.token), `HTTP ${adminLogin.status}`);
  if (!adminLogin.body?.token) {
    console.error('Aborting tests: Admin login failed.');
    process.exit(1);
  }
  const adminAuth = { Authorization: `Bearer ${adminLogin.body.token}` };

  const preStudents = await req('/api/students', { headers: adminAuth });
  const preProctors = await req('/api/proctors', { headers: adminAuth });
  check(
    12,
    'No default/demo students or proctors recreated after restart',
    preStudents.status === 200 &&
      preProctors.status === 200 &&
      preStudents.body.students.length === 0 &&
      preProctors.body.proctors.length === 0,
    `students=${preStudents.body?.students?.length}, proctors=${preProctors.body?.proctors?.length}`
  );

  // 1: Unknown Student ID cannot register
  const unknownStu = await req('/api/auth/request-activation/student', {
    method: 'POST',
    body: JSON.stringify({
      studentId: 'SU1999999',
      fullName: 'Unknown Person',
      college: 'Engineering & Technology',
      department: 'Computer Science',
      program: 'BSc/BA Degree',
      password: 'Password@123',
      confirmPassword: 'Password@123',
    }),
  });
  check(
    1,
    'Unknown Student ID cannot register',
    unknownStu.status === 404 &&
      unknownStu.body?.error === 'Your Student ID was not found in the official university registry. Please contact the system administrator.',
    `HTTP ${unknownStu.status} "${unknownStu.body?.error}"`
  );

  // Seed two temporary roster students via Admin API (one to approve, one to reject)
  const blocksRes = await req('/api/blocks', { headers: adminAuth });
  const b1 = blocksRes.body.blocks.find((b) => b.block_code === 'B1');
  const b12 = blocksRes.body.blocks.find((b) => b.block_code === 'B12');

  const stu1Create = await req('/api/students', {
    method: 'POST',
    headers: adminAuth,
    body: JSON.stringify({
      student_id: 'SU1900101',
      full_name: 'Meron Tadesse Test',
      gender: 'Female',
      college: 'Engineering & Technology',
      department: 'Computer Science',
      program: 'BSc/BA Degree',
      admission_status: 'Regular',
      block_id: b1.id,
    }),
  });
  const stu2Create = await req('/api/students', {
    method: 'POST',
    headers: adminAuth,
    body: JSON.stringify({
      student_id: 'SU1900102',
      full_name: 'Daniel Alemu Test',
      gender: 'Male',
      college: 'Engineering & Technology',
      department: 'Software Engineering',
      program: 'BSc/BA Degree',
      admission_status: 'Regular',
      block_id: b12.id,
    }),
  });
  if (stu1Create.status !== 201 || stu2Create.status !== 201) {
    console.error('Setup failed creating test students:', stu1Create, stu2Create);
    process.exit(1);
  }

  // 2: Existing unapproved student cannot log in
  const unapprovedLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: 'SU1900101', password: 'Password@123', expectedRole: 'student' }),
  });
  check(
    2,
    'Existing unapproved student cannot log in',
    unapprovedLogin.status === 403 && !unapprovedLogin.body?.token,
    `HTTP ${unapprovedLogin.status} ${unapprovedLogin.body?.code}`
  );

  // 3: Existing student can request account activation (creates PENDING request, no login token)
  const stu1Req = await req('/api/auth/request-activation/student', {
    method: 'POST',
    body: JSON.stringify({
      studentId: 'SU1900101',
      fullName: 'Meron Tadesse Test',
      college: 'Engineering & Technology',
      department: 'Computer Science',
      program: 'BSc/BA Degree',
      password: 'Password@123',
      confirmPassword: 'Password@123',
    }),
  });
  const stu2Req = await req('/api/auth/request-activation/student', {
    method: 'POST',
    body: JSON.stringify({
      studentId: 'SU1900102',
      fullName: 'Daniel Alemu Test',
      college: 'Engineering & Technology',
      department: 'Software Engineering',
      program: 'BSc/BA Degree',
      password: 'Password@123',
      confirmPassword: 'Password@123',
    }),
  });
  check(
    3,
    'Existing student can request activation (PENDING, no token)',
    stu1Req.status === 201 && stu1Req.body?.status === 'PENDING' && !stu1Req.body?.token && stu2Req.status === 201,
    `HTTP ${stu1Req.status} status=${stu1Req.body?.status}`
  );

  // 4: Admin sees pending requests
  const approvalsList = await req('/api/admin/approvals?status=PENDING', { headers: adminAuth });
  const r1 = approvalsList.body?.requests?.find((r) => r.identifier === 'SU1900101');
  const r2 = approvalsList.body?.requests?.find((r) => r.identifier === 'SU1900102');
  check(
    4,
    'Admin sees pending requests',
    approvalsList.status === 200 && Boolean(r1) && Boolean(r2) && approvalsList.body.counts.pendingStudents === 2,
    `pendingStudents=${approvalsList.body?.counts?.pendingStudents}`
  );

  // 5: Admin approves student 1
  const approve1 = await req(`/api/admin/approvals/${r1.id}/approve`, {
    method: 'POST',
    headers: adminAuth,
  });
  check(5, 'Admin approves student', approve1.status === 200 && approve1.body?.status === 'APPROVED', `HTTP ${approve1.status}`);

  // 6: Approved student can log in
  const stu1Login = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: 'SU1900101', password: 'Password@123', expectedRole: 'student' }),
  });
  check(
    6,
    'Approved student can log in',
    stu1Login.status === 200 && Boolean(stu1Login.body?.token) && stu1Login.body?.user?.role === 'student',
    `HTTP ${stu1Login.status}`
  );

  // 7: Reject student 2 and verify they cannot log in + status endpoint returns rejection reason
  const reject2 = await req(`/api/admin/approvals/${r2.id}/reject`, {
    method: 'POST',
    headers: adminAuth,
    body: JSON.stringify({ reason: 'Department verification mismatch' }),
  });
  const stu2Login = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: 'SU1900102', password: 'Password@123', expectedRole: 'student' }),
  });
  const stu2Status = await req('/api/auth/activation-status', {
    method: 'POST',
    body: JSON.stringify({ role: 'student', identifier: 'SU1900102' }),
  });
  check(
    7,
    'Rejected student cannot log in',
    reject2.status === 200 &&
      stu2Login.status === 403 &&
      stu2Status.body?.status === 'REJECTED' &&
      stu2Status.body?.rejection_reason === 'Department verification mismatch',
    `login=${stu2Login.status} status=${stu2Status.body?.status}`
  );

  // 8: Duplicate registration rejected for already-approved Student ID
  const dupStu = await req('/api/auth/request-activation/student', {
    method: 'POST',
    body: JSON.stringify({
      studentId: 'SU1900101',
      fullName: 'Meron Tadesse Test',
      college: 'Engineering & Technology',
      department: 'Computer Science',
      program: 'BSc/BA Degree',
      password: 'Password@123',
      confirmPassword: 'Password@123',
    }),
  });
  check(
    8,
    'Duplicate registration rejected',
    dupStu.status === 409 && dupStu.body?.error === 'An account already exists for this Student ID.',
    `HTTP ${dupStu.status} "${dupStu.body?.error}"`
  );

  // 9: Unauthorized proctor cannot activate
  const unauthPrc = await req('/api/auth/request-activation/proctor', {
    method: 'POST',
    body: JSON.stringify({
      proctorId: 'PRC-099',
      fullName: 'Fake Proctor',
      email: 'fake@su.edu.et',
      password: 'Password@123',
      confirmPassword: 'Password@123',
    }),
  });
  check(9, 'Unauthorized proctor cannot activate', unauthPrc.status === 404, `HTTP ${unauthPrc.status}`);

  // 10: Admin authorizes PRC-001, assigns ONLY B1, proctor requests activation, Admin approves, proctor sees B1 & is blocked from B12
  const addPrc = await req('/api/proctors', {
    method: 'POST',
    headers: adminAuth,
    body: JSON.stringify({
      staff_code: 'PRC-001',
      full_name: 'Hanna Bekele Test',
      email: 'prc001@su.edu.et',
      office_room: 'B1-TERI',
    }),
  });
  await req(`/api/proctors/${addPrc.body.id}/blocks`, {
    method: 'POST',
    headers: adminAuth,
    body: JSON.stringify({ block_ids: [b1.id] }),
  });
  const prcReq = await req('/api/auth/request-activation/proctor', {
    method: 'POST',
    body: JSON.stringify({
      proctorId: 'PRC-001',
      fullName: 'Hanna Bekele Test',
      email: 'prc001@su.edu.et',
      password: 'Password@123',
      confirmPassword: 'Password@123',
    }),
  });
  const prcApprovals = await req('/api/admin/approvals?role=proctor&status=PENDING', { headers: adminAuth });
  const prcRow = prcApprovals.body?.requests?.find((r) => r.identifier === 'PRC-001');
  await req(`/api/admin/approvals/${prcRow.id}/approve`, { method: 'POST', headers: adminAuth });

  const prcLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ loginId: 'PRC-001', password: 'Password@123', expectedRole: 'proctor' }),
  });
  const prcAuth = { Authorization: `Bearer ${prcLogin.body?.token}` };
  const prcBlocks = await req('/api/blocks', { headers: prcAuth });
  const prcB1 = await req(`/api/blocks/${b1.id}`, { headers: prcAuth });
  const prcB12 = await req(`/api/blocks/${b12.id}`, { headers: prcAuth });
  const prcApprovalsBlocked = await req('/api/admin/approvals', { headers: prcAuth });

  check(
    10,
    'Approved proctor accesses assigned blocks only',
    prcReq.status === 201 &&
      prcLogin.status === 200 &&
      prcBlocks.body?.blocks?.length === 1 &&
      prcBlocks.body.blocks[0].block_code === 'B1' &&
      prcB1.status === 200 &&
      prcB12.status === 403 &&
      prcApprovalsBlocked.status === 403,
    `blocks=${prcBlocks.body?.blocks?.length}, B1=${prcB1.status}, B12=${prcB12.status}, adminAPI=${prcApprovalsBlocked.status}`
  );

  // Bonus check: disabled direct activation endpoint returns 410
  const direct = await req('/api/auth/activate/student', { method: 'POST', body: '{}' });
  if (direct.status !== 410) {
    console.warn(`WARN: Direct /api/auth/activate/student returned HTTP ${direct.status} instead of 410.`);
  }

  console.log(`\nSummary: ${passed}/12 passed, ${failed} failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
