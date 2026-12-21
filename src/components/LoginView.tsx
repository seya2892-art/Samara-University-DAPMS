import { useState, type FormEvent } from 'react';
import {
  ShieldCheck,
  ClipboardCheck,
  GraduationCap,
  Lock,
  User,
  Eye,
  EyeOff,
  ArrowRight,
  UserCheck,
  Search,
  CheckCircle2,
  Clock,
  XCircle,
  Mail,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AuthUser, RoleName } from '../types.ts';
import type { TranslationKey } from '../i18n.ts';
import { useLanguage } from '../LanguageContext.tsx';
import { SamaraCrest } from './SamaraCrest.tsx';
import { LanguageToggle } from './LanguageToggle.tsx';
import { StudentSelfRegisterForm } from './StudentSelfRegisterForm.tsx';

interface LoginViewProps {
  onSuccess: (token: string, user: AuthUser) => void;
  defaultRole?: RoleName;
}

type RoleAction = 'login' | 'request' | 'status' | 'setup';

interface ActivationStatusResponse {
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  requested_at: string;
  reviewed_at: string | null;
  rejection_reason: string;
}

const ROLE_TABS: Array<{ id: RoleName; labelKey: TranslationKey; icon: typeof GraduationCap }> = [
  { id: 'student', labelKey: 'login.tabStudent', icon: GraduationCap },
  { id: 'proctor', labelKey: 'login.tabProctor', icon: ClipboardCheck },
  { id: 'admin', labelKey: 'login.tabAdmin', icon: ShieldCheck },
];

export function LoginView({ onSuccess, defaultRole }: LoginViewProps) {
  const { t } = useLanguage();
  const [role, setRole] = useState<RoleName>(defaultRole || 'student');
  const [action, setAction] = useState<RoleAction>('login');

  // Sign-in state
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Proctor Activation request state
  const [reqId, setReqId] = useState('');
  const [reqName, setReqName] = useState('');
  const [reqEmail, setReqEmail] = useState('');
  const [reqPassword, setReqPassword] = useState('');
  const [reqConfirm, setReqConfirm] = useState('');
  const [showReqPassword, setShowReqPassword] = useState(false);
  const [showReqConfirm, setShowReqConfirm] = useState(false);

  // Status check state
  const [statusId, setStatusId] = useState('');
  const [statusResult, setStatusResult] = useState<ActivationStatusResponse | null>(null);

  // Single-use Student Password Setup state (for Admin-registered ACTIVE students)
  const [setupId, setSetupId] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [setupVerifiedName, setSetupVerifiedName] = useState<string | null>(null);
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const resetMessages = () => {
    setError(null);
    setSuccessMsg(null);
    setStatusResult(null);
  };

  const switchRole = (nextRole: RoleName) => {
    setRole(nextRole);
    setAction('login');
    resetMessages();
    setLoginId('');
    setPassword('');
    setShowPassword(false);
    setReqId('');
    setReqName('');
    setReqEmail('');
    setReqPassword('');
    setReqConfirm('');
    setStatusId('');
  };

  const switchAction = (nextAction: RoleAction) => {
    if (role === 'admin' && nextAction !== 'login') return;
    if (role === 'proctor' && nextAction === 'setup') return;
    setAction(nextAction);
    setSetupVerifiedName(null);
    resetMessages();
  };

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    resetMessages();
    setLoading(true);
    try {
      const data = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          loginId: loginId.trim(),
          password,
          expectedRole: role,
        }),
      });
      onSuccess(data.token, data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('login.errSignInFailed'));
    } finally {
      setLoading(false);
    }
  };

  const handleProctorRequest = async (e: FormEvent) => {
    e.preventDefault();
    resetMessages();
    if (!reqName.trim() && !reqEmail.trim()) {
      setError(t('login.errProctorNameOrEmail'));
      return;
    }
    if (reqPassword.length < 8) {
      setError(t('login.errPasswordMinLength'));
      return;
    }
    if (reqPassword !== reqConfirm) {
      setError(t('login.errPasswordMismatch'));
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ ok: boolean; status: string; identifier: string; message: string }>(
        '/api/auth/request-activation/proctor',
        {
          method: 'POST',
          body: JSON.stringify({
            proctorId: reqId.trim(),
            fullName: reqName.trim(),
            email: reqEmail.trim(),
            password: reqPassword,
            confirmPassword: reqConfirm,
          }),
        }
      );
      setSuccessMsg(res.message);
      setStatusId(res.identifier);
      setReqPassword('');
      setReqConfirm('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('login.errActivationFailed'));
    } finally {
      setLoading(false);
    }
  };

  const handleCheckStatus = async (e: FormEvent) => {
    e.preventDefault();
    if (role === 'admin') return;
    resetMessages();
    setLoading(true);
    try {
      const res = await apiRequest<ActivationStatusResponse>('/api/auth/activation-status', {
        method: 'POST',
        body: JSON.stringify({
          role,
          identifier: statusId.trim(),
        }),
      });
      setStatusResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('login.errStatusNotFound'));
    } finally {
      setLoading(false);
    }
  };

  const idLabel =
    role === 'student'
      ? t('login.studentIdLabel')
      : role === 'proctor'
        ? t('login.proctorIdLabel')
        : t('login.adminIdLabel');
  const idPlaceholder =
    role === 'student'
      ? t('login.studentIdPlaceholder')
      : role === 'proctor'
        ? t('login.proctorIdPlaceholder')
        : t('login.adminIdPlaceholder');

  const statusLabel = (s: ActivationStatusResponse['status']) =>
    s === 'APPROVED'
      ? t('login.statusApproved')
      : s === 'REJECTED'
        ? t('login.statusRejected')
        : t('login.statusPending');

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-gradient-to-br from-[#eff6ff] via-[#f8fafc] to-[#e0ecff] px-4 py-10 sm:py-14 text-slate-900">
      <main className={`w-full ${role === 'student' && action === 'request' ? 'max-w-[680px]' : 'max-w-[480px]'}`}>
        {/* Institutional Card */}
        <div className="bg-white border border-blue-100 rounded-2xl shadow-[0_12px_40px_-12px_rgba(15,33,64,0.14)] overflow-hidden">
          {/* Blue Institutional Header Accent */}
          <div className="h-1.5 w-full bg-gradient-to-r from-[#0f2140] via-[#1d4ed8] to-[#0284c7]" />

          <div className="px-6 sm:px-8 pt-6 pb-7">
            {/* Language Toggle before authentication */}
            <div className="flex justify-end mb-3">
              <LanguageToggle />
            </div>

            {/* University Crest & Titles */}
            <div className="flex flex-col items-center text-center">
              <div className="h-16 w-16 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center shadow-xs">
                <SamaraCrest className="h-12 w-12" />
              </div>
              <h1 className="mt-4 text-xl sm:text-2xl font-bold tracking-tight text-[#0f2140]">
                {t('login.universityName')}
              </h1>
              <p className="mt-1 text-[11px] sm:text-xs font-semibold uppercase tracking-[0.12em] text-[#1d4ed8]">
                {t('login.systemSubtitle')}
              </p>
            </div>

            {/* 3 Role Tabs ONLY: Student | Proctor | Admin */}
            <div
              role="tablist"
              aria-label={t('login.roleSwitcherAria')}
              className="mt-7 grid grid-cols-3 rounded-xl bg-slate-100 p-1 border border-slate-200/80"
            >
              {ROLE_TABS.map((tab) => {
                const Icon = tab.icon;
                const active = role === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => switchRole(tab.id)}
                    className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-[#1d4ed8] text-white shadow-sm'
                        : 'text-slate-600 hover:text-[#0f2140] hover:bg-white/60'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span>{t(tab.labelKey)}</span>
                  </button>
                );
              })}
            </div>

            {/* Role Action Sub-Navigation (Student & Proctor only) */}
            {(role === 'student' || role === 'proctor') && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3 text-xs">
                <button
                  type="button"
                  onClick={() => switchAction('login')}
                  className={`font-semibold pb-1 border-b-2 transition-colors cursor-pointer ${
                    action === 'login'
                      ? 'border-[#1d4ed8] text-[#1d4ed8]'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {t('login.actionSignIn')}
                </button>
                <button
                  type="button"
                  onClick={() => switchAction('request')}
                  className={`font-semibold pb-1 border-b-2 transition-colors cursor-pointer ${
                    action === 'request'
                      ? 'border-[#1d4ed8] text-[#1d4ed8]'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {role === 'student' ? t('login.actionRegister') : t('login.actionActivate')}
                </button>
                <button
                  type="button"
                  onClick={() => switchAction('status')}
                  className={`font-semibold pb-1 border-b-2 transition-colors cursor-pointer ${
                    action === 'status'
                      ? 'border-[#1d4ed8] text-[#1d4ed8]'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {t('login.actionCheckStatus')}
                </button>
                {role === 'student' && (
                  <button
                    type="button"
                    onClick={() => switchAction('setup')}
                    className={`font-semibold pb-1 border-b-2 transition-colors cursor-pointer ${
                      action === 'setup'
                        ? 'border-[#1d4ed8] text-[#1d4ed8]'
                        : 'border-transparent text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {t('login.actionSetUpPassword')}
                  </button>
                )}
              </div>
            )}

            {/* Alerts */}
            {successMsg && (
              <div
                role="status"
                className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs sm:text-sm text-emerald-800 flex items-start gap-2.5"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600" />
                <div>
                  <p className="font-medium leading-relaxed">{successMsg}</p>
                  {role !== 'admin' && action === 'request' && (
                    <button
                      type="button"
                      onClick={() => switchAction('status')}
                      className="mt-1.5 text-xs font-semibold text-emerald-900 underline cursor-pointer"
                    >
                      {t('login.trackApprovalStatus')}
                    </button>
                  )}
                </div>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm text-rose-800 leading-relaxed space-y-2"
              >
                <p>{error}</p>
              </div>
            )}

            {/* SIGN IN FORM (All 3 Roles) */}
            {action === 'login' && (
              <form onSubmit={handleLogin} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="dapms-login-id" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    {idLabel}
                  </label>
                  <div className="relative">
                    <User className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="dapms-login-id"
                      type="text"
                      required
                      autoComplete="username"
                      value={loginId}
                      onChange={(e) => setLoginId(e.target.value)}
                      placeholder={idPlaceholder}
                      className="w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="dapms-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    {t('login.passwordLabel')}
                  </label>
                  <div className="relative">
                    <Lock className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="dapms-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={t('login.passwordPlaceholder')}
                      className="w-full rounded-xl border border-slate-300 bg-white pl-10 pr-10 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? t('login.hidePassword') : t('login.showPassword')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full mt-2 inline-flex items-center justify-center gap-2 rounded-xl bg-[#1d4ed8] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#1e40af] focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-60 cursor-pointer"
                >
                  {loading ? t('login.signingInBtn') : t('login.signInBtn')}
                  <ArrowRight className="h-4 w-4" />
                </button>

                {role === 'student' && (
                  <button
                    type="button"
                    onClick={() => switchAction('request')}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50/60 px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#1d4ed8] hover:bg-blue-50 transition-colors cursor-pointer"
                  >
                    <UserCheck className="h-4 w-4" />
                    {t('login.registerNewStudent')}
                  </button>
                )}

                {role === 'proctor' && (
                  <button
                    type="button"
                    onClick={() => switchAction('request')}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50/60 px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#1d4ed8] hover:bg-blue-50 transition-colors cursor-pointer"
                  >
                    <UserCheck className="h-4 w-4" />
                    {t('login.activateAccountBtn')}
                  </button>
                )}

                <p className="pt-4 border-t border-slate-100 text-center text-xs text-slate-500 leading-relaxed">
                  {role === 'admin' ? t('login.adminNotice') : t('login.nonAdminNotice')}
                </p>
              </form>
            )}

            {/* STUDENT SELF-REGISTRATION (v8: ID Scan + Manual Entry, Pending Admin Approval) */}
            {role === 'student' && action === 'request' && (
              <div className="mt-5">
                <StudentSelfRegisterForm
                  onGoToLogin={(studentId) => {
                    setLoginId(studentId);
                    setAction('login');
                    resetMessages();
                  }}
                />
              </div>
            )}

            {/* PROCTOR ACTIVATION REQUEST FORM */}
            {role === 'proctor' && action === 'request' && (
              <form onSubmit={handleProctorRequest} className="mt-5 space-y-3.5">
                <p className="text-xs text-slate-600 leading-relaxed">
                  {t('login.proctorActIntro')}
                </p>

                <div>
                  <label htmlFor="prc-req-id" className="block text-xs font-semibold text-slate-700 mb-1">
                    {t('login.proctorIdLabel')}
                  </label>
                  <input
                    id="prc-req-id"
                    type="text"
                    required
                    value={reqId}
                    onChange={(e) => setReqId(e.target.value)}
                    placeholder={t('login.proctorReqIdPlaceholder')}
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm font-mono uppercase focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                  />
                </div>

                <div>
                  <label htmlFor="prc-req-name" className="block text-xs font-semibold text-slate-700 mb-1">
                    {t('login.fullNameLabel')}
                  </label>
                  <input
                    id="prc-req-name"
                    type="text"
                    value={reqName}
                    onChange={(e) => setReqName(e.target.value)}
                    placeholder={t('login.fullNamePlaceholder')}
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                  />
                </div>

                <div>
                  <label htmlFor="prc-req-email" className="block text-xs font-semibold text-slate-700 mb-1">
                    {t('login.emailLabel')}
                  </label>
                  <div className="relative">
                    <Mail className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="prc-req-email"
                      type="email"
                      value={reqEmail}
                      onChange={(e) => setReqEmail(e.target.value)}
                      placeholder={t('login.emailPlaceholder')}
                      className="w-full rounded-xl border border-slate-300 pl-10 pr-3.5 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="prc-req-pwd" className="block text-xs font-semibold text-slate-700 mb-1">
                      {t('login.passwordLabel')}
                    </label>
                    <div className="relative">
                      <input
                        id="prc-req-pwd"
                        type={showReqPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={reqPassword}
                        onChange={(e) => setReqPassword(e.target.value)}
                        placeholder={t('login.newPwdPlaceholderShort')}
                        className="w-full rounded-xl border border-slate-300 pl-3.5 pr-9 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                      />
                      <button
                        type="button"
                        onClick={() => setShowReqPassword((v) => !v)}
                        aria-label={showReqPassword ? t('login.hidePassword') : t('login.showPassword')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                      >
                        {showReqPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="prc-req-confirm" className="block text-xs font-semibold text-slate-700 mb-1">
                      {t('login.confirmPasswordLabel')}
                    </label>
                    <div className="relative">
                      <input
                        id="prc-req-confirm"
                        type={showReqConfirm ? 'text' : 'password'}
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={reqConfirm}
                        onChange={(e) => setReqConfirm(e.target.value)}
                        placeholder={t('login.confirmPasswordPlaceholder')}
                        className="w-full rounded-xl border border-slate-300 pl-3.5 pr-9 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                      />
                      <button
                        type="button"
                        onClick={() => setShowReqConfirm((v) => !v)}
                        aria-label={showReqConfirm ? t('login.hideConfirmPassword') : t('login.showConfirmPassword')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                      >
                        {showReqConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full mt-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[#1d4ed8] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#1e40af] disabled:opacity-60 cursor-pointer"
                >
                  {loading ? t('login.submittingActivationBtn') : t('login.submitActivationBtn')}
                  <UserCheck className="h-4 w-4" />
                </button>
              </form>
            )}

            {/* CHECK REQUEST STATUS FORM (Student & Proctor) */}
            {role !== 'admin' && action === 'status' && (
              <div className="mt-5 space-y-4">
                <form onSubmit={handleCheckStatus} className="space-y-3">
                  <div>
                    <label htmlFor="status-id" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      {idLabel}
                    </label>
                    <div className="relative">
                      <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        id="status-id"
                        type="text"
                        required
                        value={statusId}
                        onChange={(e) => setStatusId(e.target.value)}
                        placeholder={idPlaceholder}
                        className="w-full rounded-xl border border-slate-300 pl-10 pr-3.5 py-2.5 text-sm font-mono uppercase focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0f2140] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#17305c] disabled:opacity-60 cursor-pointer"
                  >
                    {loading ? t('login.checkingBtn') : t('login.checkStatusBtn')}
                  </button>
                </form>

                {statusResult && (
                  <div
                    className={`rounded-xl border p-4 text-xs sm:text-sm space-y-1.5 ${
                      statusResult.status === 'APPROVED'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                        : statusResult.status === 'REJECTED'
                          ? 'border-rose-200 bg-rose-50 text-rose-900'
                          : 'border-amber-200 bg-amber-50 text-amber-900'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold">
                      {statusResult.status === 'APPROVED' ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      ) : statusResult.status === 'REJECTED' ? (
                        <XCircle className="h-4 w-4 text-rose-600" />
                      ) : (
                        <Clock className="h-4 w-4 text-amber-600" />
                      )}
                      <span>{t('login.statusPrefix')}: {statusLabel(statusResult.status)}</span>
                    </div>
                    <p className="text-xs opacity-90">
                      {t('login.statusSubmitted')}: {statusResult.requested_at.slice(0, 16).replace('T', ' ')}
                    </p>
                    {statusResult.reviewed_at && (
                      <p className="text-xs opacity-90">
                        {t('login.statusReviewed')}: {statusResult.reviewed_at.slice(0, 16).replace('T', ' ')}
                      </p>
                    )}
                    {statusResult.status === 'REJECTED' && statusResult.rejection_reason && (
                      <p className="text-xs font-medium pt-1">
                        {t('login.statusReason')}: {statusResult.rejection_reason}
                      </p>
                    )}
                    {statusResult.status === 'APPROVED' && (
                      <button
                        type="button"
                        onClick={() => {
                          setLoginId(statusId.trim());
                          switchAction('login');
                        }}
                        className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 underline cursor-pointer"
                      >
                        {t('login.proceedToSignIn')} <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* SINGLE-USE STUDENT PASSWORD SETUP */}
            {role === 'student' && action === 'setup' && (
              <div className="mt-5 space-y-4">
                <p className="text-xs text-slate-600 leading-relaxed">
                  {t('login.setupIntroPrefix')} <strong>{t('login.setupIntroHighlight')}</strong> {t('login.setupIntroSuffix')}
                </p>

                {!setupVerifiedName ? (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      resetMessages();
                      setLoading(true);
                      try {
                        const res = await apiRequest<{ ok: boolean; normalizedStudentId: string; fullName: string }>(
                          '/api/auth/student-setup/verify',
                          { method: 'POST', body: JSON.stringify({ studentId: setupId.trim(), token: setupToken.trim() }) }
                        );
                        setSetupId(res.normalizedStudentId);
                        setSetupVerifiedName(res.fullName);
                      } catch (err) {
                        setError(err instanceof Error ? err.message : t('login.errVerifyTokenFailed'));
                      } finally {
                        setLoading(false);
                      }
                    }}
                    className="space-y-3 text-xs"
                  >
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">{t('login.studentIdLabel')}</label>
                      <input
                        type="text"
                        required
                        value={setupId}
                        onChange={(e) => setSetupId(e.target.value)}
                        placeholder={t('login.setupIdPlaceholder')}
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-mono uppercase focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">{t('login.setupTokenLabel')}</label>
                      <input
                        type="text"
                        required
                        value={setupToken}
                        onChange={(e) => setSetupToken(e.target.value)}
                        placeholder={t('login.setupTokenPlaceholder')}
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-mono focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full rounded-xl bg-[#0f2140] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#1d4ed8] disabled:opacity-60 cursor-pointer"
                    >
                      {loading ? t('login.verifyingTokenBtn') : t('login.verifyTokenBtn')}
                    </button>
                  </form>
                ) : (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      resetMessages();
                      if (setupPassword.length < 8) {
                        setError(t('login.errPasswordMinLength'));
                        return;
                      }
                      if (setupPassword !== setupConfirm) {
                        setError(t('login.errPasswordMismatch'));
                        return;
                      }
                      setLoading(true);
                      try {
                        const res = await apiRequest<{ ok: boolean; normalizedStudentId: string; message: string }>(
                          '/api/auth/student-setup/complete',
                          {
                            method: 'POST',
                            body: JSON.stringify({
                              studentId: setupId,
                              token: setupToken.trim(),
                              password: setupPassword,
                              confirmPassword: setupConfirm,
                            }),
                          }
                        );
                        setSuccessMsg(res.message);
                        setLoginId(res.normalizedStudentId);
                        setSetupVerifiedName(null);
                        setSetupToken('');
                        setSetupPassword('');
                        setSetupConfirm('');
                        setAction('login');
                      } catch (err) {
                        setError(err instanceof Error ? err.message : t('login.errSavePasswordFailed'));
                      } finally {
                        setLoading(false);
                      }
                    }}
                    className="space-y-3 text-xs"
                  >
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-emerald-900">
                      {t('login.tokenVerifiedFor')} <strong>{setupVerifiedName}</strong> (<span className="font-mono">{setupId}</span>). {t('login.createPrivatePwdBelow')}
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">{t('login.newPasswordMinLabel')}</label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={setupPassword}
                        onChange={(e) => setSetupPassword(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-[#1d4ed8] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">{t('login.confirmNewPasswordLabel')}</label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={setupConfirm}
                        onChange={(e) => setSetupConfirm(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-[#1d4ed8] focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                    >
                      {loading ? t('login.savingPasswordBtn') : t('login.savePasswordBtn')}
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Clean Footer */}
        <p className="mt-5 text-center text-xs text-slate-500">
          {t('login.footerText')}
        </p>
      </main>
    </div>
  );
}
