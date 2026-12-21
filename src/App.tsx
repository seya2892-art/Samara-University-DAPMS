import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import {
  LayoutDashboard,
  Building2,
  Users,
  ClipboardCheck,
  UserCheck,
  Package,
  Wrench,
  AlertTriangle,
  BarChart3,
  ScrollText,
  Settings,
  NotebookText,
  LogOut,
  Menu,
  X,
  KeyRound,
  User,
  BedDouble,
  CalendarCheck,
  Send,
  ShieldCheck,
  MapPin,
  UserPlus,
  Bell,
  FileCheck2,
  Info,
} from 'lucide-react';
import { apiRequest, setAuthToken, setUnauthorizedHandler } from './api.ts';
import type { AuthUser, NotificationItem } from './types.ts';
import type { TranslationKey } from './i18n.ts';
import { useLanguage } from './LanguageContext.tsx';
import { SamaraCrest } from './components/SamaraCrest.tsx';
import { LanguageToggle } from './components/LanguageToggle.tsx';
import { LoginView } from './components/LoginView.tsx';

// Lazy-load authenticated & heavy modules (Recharts, Leaflet, QR/OCR, Excel exports)
const AdminDashboard = lazy(() => import('./components/AdminDashboard.tsx').then((m) => ({ default: m.AdminDashboard })));
const ProctorDashboard = lazy(() => import('./components/ProctorDashboard.tsx').then((m) => ({ default: m.ProctorDashboard })));
const BlocksExplorer = lazy(() => import('./components/BlocksExplorer.tsx').then((m) => ({ default: m.BlocksExplorer })));
const AttendanceModule = lazy(() => import('./components/AttendanceModule.tsx').then((m) => ({ default: m.AttendanceModule })));
const StudentsModule = lazy(() => import('./components/StudentsModule.tsx').then((m) => ({ default: m.StudentsModule })));
const ProctorsModule = lazy(() => import('./components/ProctorsModule.tsx').then((m) => ({ default: m.ProctorsModule })));
const InventoryModule = lazy(() => import('./components/InventoryModule.tsx').then((m) => ({ default: m.InventoryModule })));
const IssuesAndNotesModule = lazy(() => import('./components/IssuesAndNotesModule.tsx').then((m) => ({ default: m.IssuesAndNotesModule })));
const WarningsModule = lazy(() => import('./components/WarningsModule.tsx').then((m) => ({ default: m.WarningsModule })));
const ReportsModule = lazy(() => import('./components/ReportsAndAuditModule.tsx').then((m) => ({ default: m.ReportsModule })));
const AuditLogsModule = lazy(() => import('./components/ReportsAndAuditModule.tsx').then((m) => ({ default: m.AuditLogsModule })));
const SettingsModule = lazy(() => import('./components/ReportsAndAuditModule.tsx').then((m) => ({ default: m.SettingsModule })));
const StudentPortal = lazy(() => import('./components/StudentPortal.tsx').then((m) => ({ default: m.StudentPortal })));
const WarningNoticeModal = lazy(() => import('./components/WarningNoticeModal.tsx').then((m) => ({ default: m.WarningNoticeModal })));
const ApprovalsModule = lazy(() => import('./components/ApprovalsModule.tsx').then((m) => ({ default: m.ApprovalsModule })));
const CampusMapModule = lazy(() => import('./components/CampusMapModule.tsx').then((m) => ({ default: m.CampusMapModule })));
const AdminStudentRegistration = lazy(() => import('./components/AdminStudentRegistration.tsx').then((m) => ({ default: m.AdminStudentRegistration })));
const PendingStudentPortal = lazy(() => import('./components/PendingStudentPortal.tsx').then((m) => ({ default: m.PendingStudentPortal })));
const MawchaManagementModule = lazy(() => import('./components/MawchaManagementModule.tsx').then((m) => ({ default: m.MawchaManagementModule })));
const About = lazy(() => import('./pages/About.tsx').then((m) => ({ default: m.About })));

interface NavItem {
  id: string;
  labelKey: TranslationKey;
  icon: typeof LayoutDashboard;
}

const ADMIN_NAV: NavItem[] = [
  { id: 'dashboard', labelKey: 'nav.dashboard', icon: LayoutDashboard },
  { id: 'approvals', labelKey: 'nav.approvals', icon: ShieldCheck },
  { id: 'register', labelKey: 'nav.register', icon: UserPlus },
  { id: 'blocks', labelKey: 'nav.blocks', icon: Building2 },
  { id: 'map', labelKey: 'nav.map', icon: MapPin },
  { id: 'students', labelKey: 'nav.students', icon: Users },
  { id: 'attendance', labelKey: 'nav.attendance', icon: ClipboardCheck },
  { id: 'proctors', labelKey: 'nav.proctors', icon: UserCheck },
  { id: 'inventory', labelKey: 'nav.inventory', icon: Package },
  { id: 'issues', labelKey: 'nav.issues', icon: Wrench },
  { id: 'warnings', labelKey: 'nav.warnings', icon: AlertTriangle },
  { id: 'mawcha', labelKey: 'nav.mawcha', icon: FileCheck2 },
  { id: 'reports', labelKey: 'nav.reports', icon: BarChart3 },
  { id: 'audit', labelKey: 'nav.audit', icon: ScrollText },
  { id: 'settings', labelKey: 'nav.settings', icon: Settings },
  { id: 'about', labelKey: 'nav.about', icon: Info },
];

const PROCTOR_NAV: NavItem[] = [
  { id: 'dashboard', labelKey: 'nav.dashboard', icon: LayoutDashboard },
  { id: 'blocks', labelKey: 'nav.myBlocks', icon: Building2 },
  { id: 'map', labelKey: 'nav.map', icon: MapPin },
  { id: 'attendance', labelKey: 'nav.nightlyAttendance', icon: ClipboardCheck },
  { id: 'students', labelKey: 'nav.students', icon: Users },
  { id: 'warnings', labelKey: 'nav.warningAlerts', icon: AlertTriangle },
  { id: 'mawcha', labelKey: 'nav.mawcha', icon: FileCheck2 },
  { id: 'issues', labelKey: 'nav.issues', icon: Wrench },
  { id: 'inventory', labelKey: 'nav.inventory', icon: Package },
  { id: 'notes', labelKey: 'nav.notes', icon: NotebookText },
  { id: 'reports', labelKey: 'nav.reports', icon: BarChart3 },
  { id: 'about', labelKey: 'nav.about', icon: Info },
];

const STUDENT_NAV: NavItem[] = [
  { id: 'dashboard', labelKey: 'nav.dashboard', icon: LayoutDashboard },
  { id: 'profile', labelKey: 'nav.profile', icon: User },
  { id: 'services', labelKey: 'nav.services', icon: ShieldCheck },
  { id: 'dorm', labelKey: 'nav.dorm', icon: BedDouble },
  { id: 'attendance', labelKey: 'nav.myAttendance', icon: CalendarCheck },
  { id: 'warnings', labelKey: 'nav.myWarnings', icon: AlertTriangle },
  { id: 'mawcha', labelKey: 'nav.mawchaExitPass', icon: FileCheck2 },
  { id: 'requests', labelKey: 'nav.requests', icon: Send },
  { id: 'damage-reports', labelKey: 'nav.damageReports', icon: Wrench },
  { id: 'campus-map', labelKey: 'nav.campusMap', icon: MapPin },
  { id: 'about', labelKey: 'nav.about', icon: Info },
];

const PENDING_STUDENT_NAV: NavItem[] = [
  { id: 'dashboard', labelKey: 'nav.applicationStatus', icon: ShieldCheck },
  { id: 'about', labelKey: 'nav.about', icon: Info },
];

export default function App() {
  const { t } = useLanguage();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeTab, setActiveTab] = useState(() =>
    typeof window !== 'undefined' && window.location.pathname === '/about' ? 'about' : 'dashboard'
  );
  const [contextBlockId, setContextBlockId] = useState<number | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [noticeId, setNoticeId] = useState<number | null>(null);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);

  const [showPwdModal, setShowPwdModal] = useState(false);
  const [pwdForm, setPwdForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [pwdMsg, setPwdMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [pwdSaving, setPwdSaving] = useState(false);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setUser(null);
      setPendingApprovals(0);
      setNotifications([]);
      setUnreadCount(0);
      setNotifOpen(false);
    });
  }, []);

  useEffect(() => {
    const onPopState = () => {
      if (window.location.pathname === '/about') {
        setActiveTab('about');
      } else if (activeTab === 'about') {
        setActiveTab('dashboard');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [activeTab]);

  const fetchNotifications = () => {
    if (!user || user.must_change_password) return;
    apiRequest<{ notifications: NotificationItem[]; unreadCount: number }>('/api/notifications')
      .then((res) => {
        setNotifications(res.notifications || []);
        setUnreadCount(res.unreadCount || 0);
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (!user || user.must_change_password) {
      setNotifications([]);
      setUnreadCount(0);
      return;
    }
    fetchNotifications();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, activeTab]);

  useEffect(() => {
    if (!user || user.role !== 'admin' || user.must_change_password) {
      setPendingApprovals(0);
      return;
    }
    Promise.all([
      apiRequest<{ counts: { pendingStudents: number; pendingProctors: number } }>('/api/admin/approvals').catch(() => null),
      apiRequest<{ counts: { pending: number; correctionRequested: number } }>('/api/admin/registration-requests?limit=1').catch(() => null),
    ]).then(([legacyRes, selfRes]) => {
      const leg = legacyRes ? legacyRes.counts.pendingStudents + legacyRes.counts.pendingProctors : 0;
      const self = selfRes ? selfRes.counts.pending + selfRes.counts.correctionRequested : 0;
      setPendingApprovals(leg + self);
    });
  }, [user, activeTab]);

  const handleLogin = (token: string, authedUser: AuthUser) => {
    setAuthToken(token);
    setUser(authedUser);
    if (mawchaVerifyLink && (authedUser.role === 'admin' || authedUser.role === 'proctor')) {
      setActiveTab('mawcha');
    } else if (typeof window !== 'undefined' && window.location.pathname === '/about') {
      setActiveTab('about');
    } else {
      setActiveTab('dashboard');
    }
    setContextBlockId(null);
    setPwdForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
    setPwdMsg(null);
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore logout failure on expired token
    }
    setAuthToken(null);
    setUser(null);
    setActiveTab('dashboard');
    if (typeof window !== 'undefined' && window.location.pathname === '/about') {
      window.history.replaceState({}, '', '/');
    }
    setPwdForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
    setPwdMsg(null);
  };

  const handleNavigate = (tab: string, payload?: { blockId?: number }) => {
    setContextBlockId(payload?.blockId ?? null);
    setActiveTab(tab);
    setMobileOpen(false);
    if (typeof window !== 'undefined') {
      if (tab === 'about' && window.location.pathname !== '/about') {
        window.history.pushState({}, '', '/about');
      } else if (tab !== 'about' && window.location.pathname === '/about') {
        window.history.pushState({}, '', '/');
      }
    }
  };

  const handlePasswordChange = async (e: FormEvent) => {
    e.preventDefault();
    setPwdMsg(null);
    if (pwdForm.newPassword.length < 8) {
      setPwdMsg({ type: 'err', text: t('passwordGate.errMinLength') });
      return;
    }
    if (pwdForm.newPassword !== pwdForm.confirmPassword) {
      setPwdMsg({ type: 'err', text: t('passwordGate.errMismatch') });
      return;
    }
    setPwdSaving(true);
    try {
      const res = await apiRequest<{ token: string; must_change_password?: boolean }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: pwdForm.currentPassword,
          newPassword: pwdForm.newPassword,
        }),
      });
      setAuthToken(res.token);
      setUser((prev) => (prev ? { ...prev, must_change_password: false } : null));
      setPwdForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setPwdMsg({ type: 'ok', text: t('passwordGate.updatedOk') });
    } catch (err) {
      setPwdMsg({ type: 'err', text: err instanceof Error ? err.message : t('passwordGate.updateFailed') });
    } finally {
      setPwdSaving(false);
    }
  };

  const [mawchaVerifyLink] = useState<{ code: string; token: string } | null>(() => {
    if (typeof window === 'undefined') return null;
    const path = window.location.pathname;
    const sp = new URLSearchParams(window.location.search);
    if (/^\/(admin|proctor)\/verify-mawcha\/?$/i.test(path)) {
      const code = (sp.get('code') || '').trim().toUpperCase();
      if (!code) return null;
      return { code, token: sp.get('t') || '' };
    }
    const legacy = path.match(/^\/verify-mawcha\/([^/]+)\/?$/i);
    if (legacy) {
      return {
        code: decodeURIComponent(legacy[1]).trim().toUpperCase(),
        token: sp.get('t') || '',
      };
    }
    return null;
  });

  if (!user) {
    return (
      <LoginView
        onSuccess={handleLogin}
        defaultRole={
          mawchaVerifyLink
            ? typeof window !== 'undefined' && /^\/proctor\//i.test(window.location.pathname)
              ? 'proctor'
              : 'admin'
            : undefined
        }
      />
    );
  }

  // Blocking gate for first-login or Admin-reset accounts
  if (user.must_change_password) {
    return (
      <div className="min-h-screen bg-[#f4f6f9] flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-7">
          <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100">
            <div className="flex items-center gap-3 min-w-0">
              <SamaraCrest className="h-9 w-9 shrink-0" />
              <div className="min-w-0">
                <h1 className="text-base font-bold text-navy-900">{t('passwordGate.title')}</h1>
                <p className="text-xs text-slate-500 font-mono truncate">{user.login_id} · {t(`roles.${user.role}`)}</p>
              </div>
            </div>
            <LanguageToggle />
          </div>

          <p className="mt-4 text-xs text-slate-600 leading-relaxed">
            {t('passwordGate.description')}
          </p>

          {pwdMsg && (
            <div
              role="alert"
              className={`mt-4 rounded-lg border px-3.5 py-2.5 text-xs ${
                pwdMsg.type === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {pwdMsg.text}
            </div>
          )}

          <form onSubmit={handlePasswordChange} className="mt-5 space-y-3.5 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{t('passwordGate.currentTempPassword')}</label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={pwdForm.currentPassword}
                onChange={(e) => setPwdForm({ ...pwdForm, currentPassword: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-blue focus:outline-none focus:ring-2 focus:ring-blue-100"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{t('passwordGate.newPassword')}</label>
              <input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={pwdForm.newPassword}
                onChange={(e) => setPwdForm({ ...pwdForm, newPassword: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-blue focus:outline-none focus:ring-2 focus:ring-blue-100"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{t('passwordGate.confirmPassword')}</label>
              <input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={pwdForm.confirmPassword}
                onChange={(e) => setPwdForm({ ...pwdForm, confirmPassword: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-blue focus:outline-none focus:ring-2 focus:ring-blue-100"
              />
            </div>
            <div className="pt-2 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleLogout}
                className="rounded-lg border border-slate-300 px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                {t('common.signOut')}
              </button>
              <button
                type="submit"
                disabled={pwdSaving}
                className="rounded-lg bg-navy-900 px-4 py-2 font-semibold text-white hover:bg-navy-800 disabled:opacity-60 cursor-pointer"
              >
                {pwdSaving ? t('common.updating') : t('passwordGate.setAndContinue')}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  const isPendingStudent =
    user.role === 'student' && Boolean(user.account_status && user.account_status !== 'ACTIVE');
  const navItems =
    user.role === 'admin'
      ? ADMIN_NAV
      : user.role === 'proctor'
        ? PROCTOR_NAV
        : isPendingStudent
          ? PENDING_STUDENT_NAV
          : STUDENT_NAV;
  const currentLabel =
    activeTab === 'about'
      ? t('nav.about')
      : isPendingStudent
        ? t('nav.applicationStatus')
        : t(navItems.find((n) => n.id === activeTab)?.labelKey || 'nav.dashboard');

  return (
    <div className="min-h-screen flex bg-[#f4f6f9] text-slate-900">
      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/50 lg:hidden no-print"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`no-print fixed lg:sticky top-0 left-0 z-40 h-screen w-64 shrink-0 bg-navy-900 text-slate-100 flex flex-col transition-transform duration-200 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="flex items-center justify-between px-5 h-16 border-b border-white/10 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <SamaraCrest className="h-8 w-8 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-bold tracking-tight text-white truncate">{t('app.shortTitle')}</p>
              <p className="text-[11px] text-sky-300 truncate">{t('app.portalSubtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="lg:hidden text-slate-300 hover:text-white cursor-pointer"
            aria-label={t('nav.closeNavigation')}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`w-full flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  active ? 'bg-brand-blue text-white' : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate flex-1 text-left">{t(item.labelKey)}</span>
                {item.id === 'approvals' && pendingApprovals > 0 && (
                  <span className="ml-auto rounded-md bg-amber-400 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-900">
                    {pendingApprovals}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-white/10 space-y-1 shrink-0">
          <button
            type="button"
            onClick={() => { setShowPwdModal(true); setPwdMsg(null); setMobileOpen(false); }}
            className="w-full flex items-center gap-3 rounded-lg px-3 py-2 text-xs font-medium text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <KeyRound className="h-4 w-4 shrink-0" />
            <span className="truncate">{t('nav.changePassword')}</span>
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-3 rounded-lg px-3 py-2 text-xs font-medium text-slate-300 hover:bg-rose-600/80 hover:text-white cursor-pointer"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            <span className="truncate">{t('nav.logout')}</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="no-print sticky top-0 z-20 h-16 bg-white border-b border-slate-200 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 cursor-pointer shrink-0"
              aria-label={t('nav.openNavigation')}
            >
              <Menu className="h-4 w-4" />
            </button>
            <p className="text-sm font-medium text-slate-500 truncate">
              {t(`roles.${user.role}`)} /{' '}
              <span className="font-semibold text-slate-900">{currentLabel}</span>
            </p>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 text-right shrink-0">
            <LanguageToggle />
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  const next = !notifOpen;
                  setNotifOpen(next);
                  if (next) fetchNotifications();
                }}
                aria-label={t('common.notifications')}
                className="relative rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 font-mono text-[10px] font-bold text-white">
                    {unreadCount}
                  </span>
                )}
              </button>
              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white shadow-lg z-40 text-left overflow-hidden">
                  <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-slate-100 bg-slate-50">
                    <span className="text-xs font-bold text-slate-900">{t('common.notifications')}</span>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          apiRequest('/api/notifications/read-all', { method: 'POST' })
                            .then(() => fetchNotifications())
                            .catch(() => {});
                        }}
                        className="text-[11px] font-semibold text-brand-blue hover:underline cursor-pointer"
                      >
                        {t('common.markAllRead')}
                      </button>
                    )}
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                    {notifications.length === 0 ? (
                      <p className="px-4 py-6 text-center text-xs text-slate-500">{t('common.noNotifications')}</p>
                    ) : (
                      notifications.slice(0, 12).map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => {
                            if (!n.is_read) {
                              apiRequest(`/api/notifications/${n.id}/read`, { method: 'POST' })
                                .then(() => fetchNotifications())
                                .catch(() => {});
                            }
                            if (user.role === 'admin' && n.application_id) {
                              handleNavigate('approvals');
                              setNotifOpen(false);
                            }
                          }}
                          className={`w-full text-left px-3.5 py-2.5 hover:bg-slate-50 cursor-pointer ${
                            n.is_read ? '' : 'bg-blue-50/50'
                          }`}
                        >
                          <p className="text-xs font-semibold text-slate-900">{n.title}</p>
                          <p className="text-[11px] text-slate-600 mt-0.5 leading-snug">{n.message}</p>
                          <p className="text-[10px] font-mono text-slate-400 mt-1">
                            {n.created_at.slice(0, 16).replace('T', ' ')}
                          </p>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
            <div className="hidden sm:block">
              <p className="text-xs font-semibold text-slate-900 truncate max-w-[200px]">{user.full_name}</p>
              <p className="font-mono text-[11px] text-slate-500">
                {user.login_id}
                {user.role === 'proctor' && user.assigned_blocks.length > 0 && ` · ${user.assigned_blocks.map((b) => b.block_code).join(', ')}`}
              </p>
            </div>
            <span className="sm:hidden font-mono text-xs font-semibold text-navy-900">{user.login_id}</span>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          <Suspense
            fallback={
              <div className="space-y-4 py-4">
                <div className="h-8 w-56 rounded-lg bg-slate-200 animate-pulse" />
                <div className="h-64 rounded-xl bg-white border border-slate-200 animate-pulse" />
              </div>
            }
          >
            {activeTab === 'about' ? (
              <About onBack={() => handleNavigate('dashboard')} />
            ) : user.role === 'student' ? (
              isPendingStudent ? (
                <PendingStudentPortal />
              ) : (
                <StudentPortal section={activeTab} onOpenNotice={setNoticeId} />
              )
            ) : (
              <>
                {activeTab === 'dashboard' && user.role === 'admin' && (
                  <AdminDashboard currentUser={user} onNavigate={handleNavigate} onOpenNotice={setNoticeId} />
                )}
                {activeTab === 'approvals' && user.role === 'admin' && (
                  <ApprovalsModule onCountsChanged={setPendingApprovals} />
                )}
                {activeTab === 'register' && user.role === 'admin' && (
                  <AdminStudentRegistration onNavigate={handleNavigate} />
                )}
                {activeTab === 'dashboard' && user.role === 'proctor' && (
                  <ProctorDashboard currentUser={user} onNavigate={handleNavigate} onOpenNotice={setNoticeId} />
                )}
                {activeTab === 'blocks' && (
                  <BlocksExplorer
                    initialBlockId={contextBlockId}
                    onTakeAttendance={(blockId) => handleNavigate('attendance', { blockId })}
                  />
                )}
                {activeTab === 'map' && <CampusMapModule role={user.role} />}
                {activeTab === 'attendance' && <AttendanceModule initialBlockId={contextBlockId} userRole={user.role} />}
                {activeTab === 'students' && <StudentsModule role={user.role} />}
                {activeTab === 'proctors' && user.role === 'admin' && <ProctorsModule currentUser={user} />}
                {activeTab === 'inventory' && <InventoryModule />}
                {activeTab === 'issues' && <IssuesAndNotesModule initialTab="issues" />}
                {activeTab === 'notes' && <IssuesAndNotesModule initialTab="notes" />}
                {activeTab === 'warnings' && <WarningsModule role={user.role} onOpenNotice={setNoticeId} />}
                {activeTab === 'mawcha' && (user.role === 'admin' || user.role === 'proctor') && (
                  <MawchaManagementModule user={user} initialVerify={mawchaVerifyLink} />
                )}
                {activeTab === 'reports' && <ReportsModule role={user.role} />}
                {activeTab === 'audit' && user.role === 'admin' && <AuditLogsModule />}
                {activeTab === 'settings' && user.role === 'admin' && <SettingsModule />}
              </>
            )}
          </Suspense>
        </main>
      </div>

      {/* Warning Notice Modal */}
      {noticeId !== null && (
        <Suspense fallback={null}>
          <WarningNoticeModal warningId={noticeId} onClose={() => setNoticeId(null)} />
        </Suspense>
      )}

      {/* Change Password Modal */}
      {showPwdModal && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-sm bg-white rounded-xl border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-slate-900">{t('passwordGate.changePasswordTitle')}</h3>
              <button type="button" onClick={() => setShowPwdModal(false)} aria-label={t('common.close')} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            {pwdMsg && (
              <div className={`mb-3 rounded-lg border px-3 py-2 text-xs ${pwdMsg.type === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'}`}>
                {pwdMsg.text}
              </div>
            )}
            <form onSubmit={handlePasswordChange} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{t('passwordGate.currentPassword')}</label>
                <input type="password" required value={pwdForm.currentPassword} onChange={(e) => setPwdForm({ ...pwdForm, currentPassword: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{t('passwordGate.newPasswordShort')}</label>
                <input type="password" required minLength={8} value={pwdForm.newPassword} onChange={(e) => setPwdForm({ ...pwdForm, newPassword: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">{t('passwordGate.confirmPassword')}</label>
                <input type="password" required minLength={8} value={pwdForm.confirmPassword} onChange={(e) => setPwdForm({ ...pwdForm, confirmPassword: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowPwdModal(false)} className="rounded-lg border border-slate-300 px-3.5 py-2 font-semibold cursor-pointer">{t('common.close')}</button>
                <button type="submit" disabled={pwdSaving} className="rounded-lg bg-navy-900 px-3.5 py-2 font-semibold text-white disabled:opacity-60 cursor-pointer">{pwdSaving ? t('common.updating') : t('common.update')}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
