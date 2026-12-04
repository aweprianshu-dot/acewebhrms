import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { X, Bell } from 'lucide-react';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { db } from './firebase';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { HrmsDataProvider, useHrmsData } from './contexts/HrmsDataContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { BrandSplash } from './components/common/BrandSplash';
import { AuthPortal } from './components/auth/AuthPortal';
import { Sidebar } from './components/layout/Sidebar';
import { TopBar } from './components/layout/TopBar';
import { NotificationsPanel } from './components/modules/NotificationsPanel';


















import type { ActiveTab, DirectoryEntry, NotificationItem } from './types/hrms';

const DashboardModule = lazy(() => import('./components/modules/DashboardModule').then((module) => ({ default: module.DashboardModule })));
const SelfServiceModule = lazy(() => import('./components/modules/SelfServiceModule').then((module) => ({ default: module.SelfServiceModule })));
const EmployeesModule = lazy(() => import('./components/modules/EmployeesModule').then((module) => ({ default: module.EmployeesModule })));
const AttendanceModule = lazy(() => import('./components/modules/AttendanceModule').then((module) => ({ default: module.AttendanceModule })));
const TasksModule = lazy(() => import('./components/modules/TasksModule').then((module) => ({ default: module.TasksModule })));
const LeaveModule = lazy(() => import('./components/modules/LeaveModule').then((module) => ({ default: module.LeaveModule })));
const PayrollModule = lazy(() => import('./components/modules/PayrollModule').then((module) => ({ default: module.PayrollModule })));
const RecruitmentModule = lazy(() => import('./components/modules/RecruitmentModule').then((module) => ({ default: module.RecruitmentModule })));
const OnboardingModule = lazy(() => import('./components/modules/OnboardingModule').then((module) => ({ default: module.OnboardingModule })));
const OffboardingModule = lazy(() => import('./components/modules/OffboardingModule').then((module) => ({ default: module.OffboardingModule })));
const PerformanceModule = lazy(() => import('./components/modules/PerformanceModule').then((module) => ({ default: module.PerformanceModule })));
const AnnouncementsModule = lazy(() => import('./components/modules/AnnouncementsModule').then((module) => ({ default: module.AnnouncementsModule })));
const ReportsModule = lazy(() => import('./components/modules/ReportsModule').then((module) => ({ default: module.ReportsModule })));
const SettingsModule = lazy(() => import('./components/modules/SettingsModule').then((module) => ({ default: module.SettingsModule })));
const WorkHubModule = lazy(() => import('./components/modules/WorkHubModule').then((module) => ({ default: module.WorkHubModule })));
const AdvancedOperationsModule = lazy(() => import('./components/modules/AdvancedOperationsModule').then((module) => ({ default: module.AdvancedOperationsModule })));
const MonitoringModule = lazy(() => import('./components/modules/MonitoringModule').then((module) => ({ default: module.MonitoringModule })));
const OrgChartModule = lazy(() => import('./components/modules/OrgChartModule').then((module) => ({ default: module.OrgChartModule })));

const WorkspaceShell: React.FC = () => {
  const {
    firebaseUser,
    employeeProfile,
    effectiveRole,
    loading,
    needsEmailVerification,
    needsInitialSetup,
    isPendingApproval,
    isDeactivated,
    logout,
  } = useAuth();
  const { directory, notifications, notificationPref, companySettings, dataLoading } = useHrmsData();

  const [splashDone, setSplashDone] = useState(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>(
    effectiveRole === 'employee' ? 'self_service' : 'dashboard'
  );
  const [selectedEmpId, setSelectedEmpId] = useState<string | null>(null);
  const [employeeView, setEmployeeView] = useState(effectiveRole === 'employee');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [toast, setToast] = useState<NotificationItem | null>(null);
  const [birthdayPopup, setBirthdayPopup] = useState<DirectoryEntry | null>(null);
  const seenNotifIds = useRef<Set<string>>(new Set());
  const seededNotifs = useRef(false);

  // Birthday reminders: previous-day toast and a once-per-day celebration popup.
  useEffect(() => {
    if (!firebaseUser || dataLoading || !directory.length) return;
    const today = new Date();
    const todayKey = today.toISOString().slice(0, 10);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const monthDay = (d: Date) => d.toISOString().slice(5, 10);
    const todays = directory.filter((e) => e.status === 'active' && e.birthMonthDay === monthDay(today));
    const tomorrows = directory.filter((e) => e.status === 'active' && e.birthMonthDay === monthDay(tomorrow));
    const prevKey = 'acehrms-birthday-reminder-' + todayKey;
    if (tomorrows.length && localStorage.getItem(prevKey) !== '1') {
      const first = tomorrows[0];
      setToast({
        id: 'birthday-eve-' + todayKey,
        recipientUid: firebaseUser.uid,
        title: tomorrows.length === 1 ? 'Birthday Tomorrow 🎂' : 'Birthdays Tomorrow 🎂',
        message: tomorrows.map((e) => e.fullName).join(', ') + (tomorrows.length === 1 ? ' has a birthday tomorrow!' : ' have birthdays tomorrow!'),
        type: 'system', linkTab: 'employees', read: false, emailSent: false,
      });
      localStorage.setItem(prevKey, '1');
    }
    const popupKey = 'acehrms-birthday-popup-' + todayKey;
    if (todays.length && localStorage.getItem(popupKey) !== '1') {
      setBirthdayPopup(todays[0]);
      localStorage.setItem(popupKey, '1');
    }
  }, [firebaseUser, directory, dataLoading]);

  // Branded opening splash timer (~900ms minimum so logo & animated indicator render smoothly)
  useEffect(() => {
    const timer = setTimeout(() => setSplashDone(true), 900);
    return () => clearTimeout(timer);
  }, []);

  // Security: end an authenticated session after 30 minutes without user activity.
  useEffect(() => {
    if (!firebaseUser) return;
    let timer: ReturnType<typeof setTimeout>;
    const resetIdleTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { void logout(); }, 30 * 60 * 1000);
    };
    const events: (keyof WindowEventMap)[] = ['pointerdown','keydown','mousemove','touchstart','scroll'];
    events.forEach((eventName) => window.addEventListener(eventName, resetIdleTimer, { passive: true }));
    resetIdleTimer();
    return () => {
      clearTimeout(timer);
      events.forEach((eventName) => window.removeEventListener(eventName, resetIdleTimer));
    };
  }, [firebaseUser, logout]);

  // Adjust default landing tab when role resolves
  useEffect(() => {
    if (effectiveRole === 'employee') { setEmployeeView(true); setActiveTab('self_service'); }
  }, [effectiveRole]);

  // Real-time popup notification toast for newly arrived unread items
  useEffect(() => {
    if (dataLoading) return;
    if (!seededNotifs.current) {
      notifications.forEach((n) => seenNotifIds.current.add(n.id));
      seededNotifs.current = true;
      return;
    }
    const fresh = notifications.find((n) => !n.read && !seenNotifIds.current.has(n.id));
    notifications.forEach((n) => seenNotifIds.current.add(n.id));
    if (fresh && (notificationPref?.pushEnabled ?? true)) {
      setToast(fresh);
      const timer = setTimeout(() => setToast(null), 6500);
      return () => clearTimeout(timer);
    }
  }, [notifications, dataLoading, notificationPref?.pushEnabled]);

  if (loading || !splashDone) {
    return <BrandSplash message="Loading ACE Web Experts HRMS..." />;
  }

  if (
    !firebaseUser ||
    needsEmailVerification ||
    needsInitialSetup ||
    isPendingApproval ||
    isDeactivated
  ) {
    return <AuthPortal />;
  }

  const unreadCount = notifications.filter((n) => !n.read).length;
  const userName = employeeProfile?.fullName || firebaseUser.displayName || 'Team Member';

  const handleGlobalEmployeeSelect = (entry: DirectoryEntry) => {
    if (effectiveRole === 'employee') {
      setActiveTab('self_service');
      return;
    }
    setSelectedEmpId(entry.id);
    setActiveTab('employees');
  };

  const renderModule = () => {
    const viewRole = employeeView ? 'employee' : effectiveRole;
    switch (activeTab) {
      case 'dashboard':
        return viewRole === 'employee' ? (
          <SelfServiceModule onNavigate={setActiveTab} />
        ) : (
          <DashboardModule onNavigate={setActiveTab} />
        );
      case 'self_service':
        return <SelfServiceModule onNavigate={setActiveTab} />;
      case 'employees':
        return viewRole === 'employee' ? (
          <SelfServiceModule onNavigate={setActiveTab} />
        ) : (
          <EmployeesModule
            initialSelectedEmployeeId={selectedEmpId}
            onClearSelectedEmployee={() => setSelectedEmpId(null)}
          />
        );
      case 'attendance':
        return <AttendanceModule />;
      case 'tasks':
        return <TasksModule />;
      case 'leave':
        return <LeaveModule />;
      case 'payroll':
        return viewRole === 'super_admin' || viewRole === 'hr_manager' ? (
          <PayrollModule />
        ) : (
          <SelfServiceModule onNavigate={setActiveTab} />
        );
      case 'recruitment':
        return <RecruitmentModule />;
      case 'onboarding':
        return <OnboardingModule />;
      case 'offboarding':
        return <OffboardingModule />;
      case 'performance':
        return <PerformanceModule initialSubTab="reviews" />;
      case 'goals':
        return <PerformanceModule initialSubTab="goals" />;
      case 'announcements':
        return <AnnouncementsModule />;
      case 'notifications':
        return (
          <NotificationsPanel
            open
            mode="page"
            onClose={() => {}}
            onNavigateTab={setActiveTab}
          />
        );
      case 'reports':
        return viewRole === 'employee' ? <SelfServiceModule onNavigate={setActiveTab} /> : <ReportsModule />;
      case 'work_hub':
        return <WorkHubModule />;
      case 'advanced_operations':
        return <AdvancedOperationsModule />;
      case 'monitoring':
        return viewRole === 'employee' ? <SelfServiceModule onNavigate={setActiveTab} /> : <MonitoringModule />;
      case 'org_chart':
        return viewRole === 'employee' ? <SelfServiceModule onNavigate={setActiveTab} /> : <OrgChartModule />;
      case 'settings':
        return viewRole === 'super_admin' || viewRole === 'hr_manager' ? (
          <SettingsModule />
        ) : (
          <SelfServiceModule onNavigate={setActiveTab} />
        );
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0D12] text-[#FFFFFF] flex">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        role={employeeView ? 'employee' : effectiveRole}
        companyName={companySettings.companyName}
        domain={companySettings.domain}
        unreadNotifications={unreadCount}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <TopBar
          activeTab={activeTab}
          userName={userName}
          userEmail={firebaseUser.email || ''}
          role={effectiveRole}
          unreadCount={unreadCount}
          directory={directory}
          onSelectEmployee={handleGlobalEmployeeSelect}
          onOpenNotifications={() => setNotifOpen(true)}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onLogout={logout}
          employeeView={employeeView}
          onSwitchView={() => {
            const next = !employeeView;
            setEmployeeView(next);
            setActiveTab(next ? 'self_service' : 'dashboard');
          }}
        />

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          <Suspense fallback={<div className="min-h-[240px] flex items-center justify-center text-sm text-[#A1A9B8]">Loading module...</div>}>
            {renderModule()}
          </Suspense>
        </main>
      </div>

      <NotificationsPanel
        open={notifOpen}
        mode="drawer"
        onClose={() => setNotifOpen(false)}
        onNavigateTab={setActiveTab}
      />

      {birthdayPopup && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
          <button className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => setBirthdayPopup(null)} aria-label="Close birthday popup" />
          <div className="relative w-full max-w-lg rounded-3xl border border-[#FF6A33]/40 bg-[#151922] p-8 text-center shadow-2xl">
            <div className="text-5xl mb-3">🎉🎂🎉</div>
            {birthdayPopup.avatarUrl ? <img src={birthdayPopup.avatarUrl} alt={birthdayPopup.fullName} className="mx-auto h-28 w-28 rounded-full object-cover border-4 border-[#FF6A33] mb-4" /> : <div className="mx-auto mb-4 flex h-28 w-28 items-center justify-center rounded-full bg-[#FF6A33]/15 text-3xl font-bold text-[#FF6A33]">{birthdayPopup.fullName.split(' ').map((s) => s[0]).slice(0,2).join('')}</div>}
            <h2 className="text-2xl font-bold text-white">Happy Birthday, {birthdayPopup.fullName}!</h2>
            <p className="mt-2 text-sm text-[#A1A9B8]">{birthdayPopup.designation} · {birthdayPopup.departmentName}</p>
            <p className="mt-4 text-lg text-white">Let’s all wish them a wonderful birthday! 🎈</p>
            <button onClick={() => setBirthdayPopup(null)} className="mt-6 rounded-xl bg-gradient-to-r from-[#FF4634] to-[#FF6A33] px-6 py-3 text-sm font-semibold text-white">Celebrate 🎊</button>
          </div>
        </div>
      )}

      {/* Real-time Popup Notification Toast */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 max-w-sm w-full bg-[#151922] border border-[#FF4634]/40 rounded-2xl p-4 shadow-2xl shadow-black/60 flex items-start gap-3">
          <Bell className="w-4 h-4 text-[#FF6A33] shrink-0 mt-0.5" />
          <button
            type="button"
            onClick={() => {
              const target = toast;
              setToast(null);
              if (!target.read) {
                updateDoc(doc(db, 'notifications', target.id), {
                  read: true,
                  updatedAt: serverTimestamp(),
                }).catch(() => {});
              }
              if (target.linkTab) {
                setActiveTab(target.linkTab as ActiveTab);
              }
            }}
            className="flex-1 min-w-0 text-left"
          >
            <div className="text-xs font-semibold text-[#FFFFFF] truncate">{toast.title}</div>
            <div className="text-xs text-[#A1A1AA] mt-0.5 line-clamp-2">{toast.message}</div>
          </button>
          <button type="button" onClick={() => setToast(null)} className="text-[#A1A1AA] hover:text-[#FFFFFF]" aria-label="Dismiss notification">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <HrmsDataProvider>
          <WorkspaceShell />
        </HrmsDataProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
