'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { UserProfile } from '@/lib/types/database';
import {
  LogOut,
  ShieldCheck,
  Briefcase,
  UserCheck,
  Globe,
  Menu,
  Bell,
  Search,
  LayoutDashboard,
  Users,
  Target,
  Star,
  Sun,
  Moon,
  Building2,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useRouter, usePathname } from 'next/navigation';
import { useLanguage } from '@/lib/context/LanguageContext';
import { useTheme } from '@/lib/context/ThemeContext';
import { useSidebar } from '@/lib/context/SidebarContext';
import { useTenantSettings } from '@/lib/context/SettingsContext';
import { generateDynamicNotifications } from '@/lib/utils/notificationHelper';
import PageGuideModal from '@/components/common/PageGuideModal';
import HumAiLogo from '@/components/common/HumAiLogo';
import CairoClockBadge from '@/components/common/CairoClockBadge';
import PwaInstallButton from '@/components/common/PwaInstallButton';
import { MOBILE_NAV_BY_ROLE } from '@/lib/config/navConfig';
import { formatUiDate } from '@/lib/utils/dateUtils';

interface NavbarProps {
  user: UserProfile | null;
  activeRoleView?: 'employee' | 'manager' | 'super_admin';
}

interface DBNotification {
  id: string;
  title: string;
  message: string;
  is_read: boolean;
  type: string;
  created_at: string;
}

export default function Navbar({ user, activeRoleView }: NavbarProps) {
  const router = useRouter();
  const pathname = usePathname();
  const supabase = createClient();
  const { language, setLanguage, t, isRtl } = useLanguage();
  const { theme, toggleTheme } = useTheme();
  const { toggleSidebar } = useSidebar();
  const { companyName } = useTenantSettings();
  const displayCompanyName = user?.tenant_name || companyName || '';

  // Notifications State
  const [notifications, setNotifications] = useState<DBNotification[]>([]);
  const [showNotifDropdown, setShowNotifDropdown] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    router.push('/login');
    router.refresh();
  };

  const toggleLanguage = () => setLanguage(language === 'en' ? 'ar' : 'en');

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(event.target as Node)) {
        setShowNotifDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const loadNotifications = async () => {
    if (!user || !user.tenant_id) return;
    await generateDynamicNotifications(supabase, user.id, user.role, user.tenant_id);
    const { data } = await supabase
      .from('notifications')
      .select('*')
      .eq('user_id', user.id)
      .eq('is_read', false)
      .order('created_at', { ascending: false });
    if (data) setNotifications(data as DBNotification[]);
  };

  useEffect(() => {
    loadNotifications();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const markAllAsRead = async () => {
    if (!user) return;
    const { error } = await supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('user_id', user.id);
    if (!error) setNotifications([]);
  };

  const handleNotificationClick = async (n: DBNotification) => {
    try {
      await supabase
        .from('notifications')
        .update({ is_read: true })
        .eq('id', n.id);
      setNotifications((prev) => prev.filter((item) => item.id !== n.id));
    } catch (err) {
      console.error('Failed to mark notification read:', err);
    }

    setShowNotifDropdown(false);

    const text = `${n.title} ${n.message} ${n.type || ''}`.toLowerCase();
    if (text.includes('leave') || text.includes('permission') || text.includes('إجازة') || text.includes('إذن') || text.includes('طلب')) {
      if (user?.role === 'super_admin' || user?.role === 'manager') {
        router.push('/dashboard/manager');
      } else {
        router.push('/dashboard/employee#leaves-section');
      }
    } else if (text.includes('advance') || text.includes('salary') || text.includes('payroll') || text.includes('سلفة') || text.includes('راتب')) {
      if (user?.role === 'super_admin') {
        router.push('/dashboard/payroll');
      } else {
        router.push('/dashboard/payslips');
      }
    } else if (text.includes('target') || text.includes('kpi') || text.includes('هدف') || text.includes('مستهدف')) {
      router.push('/dashboard/targets');
    } else if (text.includes('sale') || text.includes('مبيع') || text.includes('عمول')) {
      router.push('/dashboard/sales');
    } else if (text.includes('eval') || text.includes('تقييم')) {
      router.push('/dashboard/evaluations');
    }
  };

  const getRoleBadge = (role?: string) => {
    switch (role) {
      case 'super_admin':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-800 border border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700">
            <ShieldCheck className="w-3 h-3 text-emerald-600" /> {t('superAdmin')}
          </span>
        );
      case 'manager':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-800">
            <Briefcase className="w-3 h-3" /> {t('teamView')}
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700">
            <UserCheck className="w-3 h-3 text-emerald-600" /> Employee
          </span>
        );
    }
  };

  const isSuperAdmin = user?.role === 'super_admin';
  const isManager = user?.role === 'manager' || isSuperAdmin;

  const headerStyle: React.CSSProperties = {
    backgroundColor: 'var(--bg-card)',
    borderBottomColor: 'var(--border)',
  };

  const iconBtnStyle: React.CSSProperties = {
    backgroundColor: 'var(--bg-input)',
    borderColor: 'var(--border)',
    color: 'var(--text-secondary)',
  };

  return (
    <>
      <header
        className="fixed top-0 start-0 end-0 z-50 lg:sticky lg:top-0 backdrop-blur-md bg-white/95 dark:bg-slate-900/95 border-b border-slate-200 dark:border-slate-800 px-4 lg:px-6 py-2.5 transition-colors shadow-xs"
      >
        <div className="flex items-center justify-between gap-3">
          {/* Left: Sidebar toggle + Brand */}
          <div className="flex items-center gap-3">
            {/* Hamburger — opens sidebar on mobile, or can toggle collapse on desktop */}
            <button
              type="button"
              onClick={toggleSidebar}
              className="flex items-center justify-center w-8 h-8 rounded-xl border transition-colors cursor-pointer hover:border-emerald-500 hover:text-emerald-600"
              style={iconBtnStyle}
              title="Toggle sidebar"
            >
              <Menu className="w-4 h-4" />
            </button>

            {/* Brand (visible when sidebar is collapsed on desktop) */}
            <Link href="/" className="hidden lg:flex items-center gap-2 group">
              <HumAiLogo variant="horizontal" size="xs" />
            </Link>

            {/* Search (desktop) */}
            <div className="hidden xl:flex items-center relative w-52">
              <Search className="w-3.5 h-3.5 absolute start-3" style={{ color: 'var(--text-muted)' }} />
              <input
                type="search"
                placeholder={isRtl ? 'بحث سريع...' : 'Search HumAi...'}
                className="w-full rounded-xl border ps-8 pe-3 py-1.5 text-xs transition-all focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
          </div>

          {/* Center: Role nav tabs (desktop) */}
          {user && user.tenant_id && (
            <nav className="hidden md:flex items-center gap-1 rounded-2xl border px-1 py-1"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border)' }}>
              <Link
                href="/dashboard/employee"
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                  activeRoleView === 'employee'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'hover:bg-white dark:hover:bg-slate-700'
                }`}
                style={activeRoleView === 'employee' ? {} : { color: 'var(--text-secondary)' }}
              >
                {t('myWorkspace')}
              </Link>

              {isManager && (
                <Link
                  href="/dashboard/manager"
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                    activeRoleView === 'manager'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'hover:bg-white dark:hover:bg-slate-700'
                  }`}
                  style={activeRoleView === 'manager' ? {} : { color: 'var(--text-secondary)' }}
                >
                  {t('teamView')}
                </Link>
              )}

              {isSuperAdmin && (
                <Link
                  href="/dashboard/admin"
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                    activeRoleView === 'super_admin'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'hover:bg-white dark:hover:bg-slate-700'
                  }`}
                  style={activeRoleView === 'super_admin' ? {} : { color: 'var(--text-secondary)' }}
                >
                  {t('superAdmin')}
                </Link>
              )}

              {Boolean(user?.email?.toLowerCase() === 'ashmawy.ai25@gmail.com') && (
                <Link
                  href="/platform-admin"
                  className="px-2.5 py-1.5 rounded-xl text-xs font-bold transition-all hover:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 bg-emerald-500/5 flex items-center gap-1"
                  title="Platform Owner Super Console"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span className="hidden lg:inline">Platform</span>
                </Link>
              )}
            </nav>
          )}

          {/* Right: Action icons */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            {/* Cairo Internet Network Clock */}
            <CairoClockBadge compact />

            {/* PWA Mobile Install Button */}
            <PwaInstallButton />

            {/* Page Guide */}
            <PageGuideModal />

            {/* Dark / Light mode toggle */}
            <button
              type="button"
              onClick={toggleTheme}
              className="flex items-center justify-center w-8 h-8 rounded-xl border transition-all cursor-pointer hover:border-emerald-500"
              style={iconBtnStyle}
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {theme === 'dark'
                ? <Sun className="w-3.5 h-3.5 text-amber-400" />
                : <Moon className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />}
            </button>

            {/* Language Toggle */}
            <button
              onClick={toggleLanguage}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl border text-xs font-bold transition-all hover:border-emerald-500 cursor-pointer"
              style={iconBtnStyle}
              title="Toggle Language"
            >
              <Globe className="w-3.5 h-3.5" />
              <span className="uppercase text-[10px] font-sans">{language}</span>
            </button>

            {/* Notifications Bell */}
            {user && (
              <div className="relative" ref={notifRef}>
                <button
                  type="button"
                  onClick={() => setShowNotifDropdown(!showNotifDropdown)}
                  className="relative flex items-center justify-center w-8 h-8 rounded-xl border transition-all cursor-pointer hover:border-emerald-500"
                  style={iconBtnStyle}
                >
                  <Bell className="w-3.5 h-3.5" />
                  {notifications.length > 0 && (
                    <span className="absolute -top-1 -end-1 w-4 h-4 bg-emerald-600 text-white rounded-full text-[9px] font-extrabold flex items-center justify-center font-sans">
                      {notifications.length > 9 ? '9+' : notifications.length}
                    </span>
                  )}
                </button>

                {showNotifDropdown && (
                  <div
                    className="fixed sm:absolute inset-x-3 sm:inset-x-auto top-16 sm:top-full sm:mt-2 w-auto sm:w-96 rounded-2xl border shadow-2xl z-50 p-4 space-y-3 animate-in max-h-[80vh] flex flex-col"
                    style={{
                      right: isRtl ? 'auto' : 0,
                      left: isRtl ? 0 : 'auto',
                      backgroundColor: 'var(--bg-card)',
                      borderColor: 'var(--border)',
                      boxShadow: 'var(--shadow-modal)',
                    }}
                  >
                    <div className="flex items-center justify-between border-b pb-2.5"
                      style={{ borderColor: 'var(--border)' }}>
                      <div className="flex items-center gap-2">
                        <Bell className="w-4 h-4 text-emerald-600" />
                        <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                          {isRtl ? 'الإشعارات والتنبيهات' : 'Smart Notifications'}
                        </span>
                      </div>
                      {notifications.length > 0 && (
                        <button type="button" onClick={markAllAsRead}
                          className="text-[10px] text-emerald-600 hover:underline font-bold cursor-pointer">
                          {isRtl ? 'تعيين الكل كمقروء' : 'Mark all read'}
                        </button>
                      )}
                    </div>

                    <div className="space-y-2 overflow-y-auto flex-1 pe-0.5">
                      {notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => handleNotificationClick(n)}
                          className="w-full text-start p-3 rounded-xl border space-y-1 transition-all hover:border-emerald-500/60 hover:bg-emerald-50/20 dark:hover:bg-emerald-950/20 cursor-pointer group"
                          style={{ backgroundColor: 'var(--bg-card-hover)', borderColor: 'var(--border)' }}
                        >
                          <div className="text-xs font-bold flex items-center justify-between"
                            style={{ color: 'var(--text-primary)' }}>
                            <span className="group-hover:text-emerald-600 transition-colors font-extrabold">{n.title}</span>
                            <div className="flex items-center gap-1.5">
                              <span className="text-[9px] font-sans" style={{ color: 'var(--text-muted)' }}>
                                {formatUiDate(n.created_at, isRtl)}
                              </span>
                              <span className="text-xs text-emerald-600 opacity-0 group-hover:opacity-100 transition-opacity">
                                {isRtl ? '←' : '→'}
                              </span>
                            </div>
                          </div>
                          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                            {n.message}
                          </p>
                        </button>
                      ))}
                      {notifications.length === 0 && (
                        <div className="text-center py-8 text-xs" style={{ color: 'var(--text-muted)' }}>
                          {isRtl ? 'لا توجد إشعارات جديدة' : 'No new notifications'}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Profile Avatar / Logout */}
            {user ? (
              <div className="flex items-center gap-2 ps-1">
                <div className="hidden lg:flex flex-col items-end">
                  <span className="text-xs font-bold leading-tight" style={{ color: 'var(--text-primary)' }}>
                    {user.full_name ?? 'User'}
                  </span>
                  {displayCompanyName && (
                    <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 leading-tight truncate max-w-[150px] flex items-center gap-1 font-sans">
                      <Building2 className="w-2.5 h-2.5 shrink-0" />
                      <span className="truncate">{displayCompanyName}</span>
                    </span>
                  )}
                  {getRoleBadge(user.role)}
                </div>

                <div className="w-8 h-8 rounded-full text-white font-bold text-xs flex items-center justify-center bg-emerald-600 shadow-xs">
                  {user.full_name ? user.full_name.charAt(0).toUpperCase() : 'U'}
                </div>

                <button
                  onClick={handleSignOut}
                  className="flex items-center justify-center w-8 h-8 rounded-xl border transition-all cursor-pointer hover:border-rose-300 hover:text-rose-500"
                  style={iconBtnStyle}
                  title={t('signOut')}
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <Link href="/login" className="gradient-btn px-4 py-2 rounded-xl text-xs font-bold shadow-xs">
                {t('signIn')}
              </Link>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Top Spacer so page content is never hidden behind the fixed header */}
      <div className="h-14 lg:hidden shrink-0" aria-hidden="true" />

      {/* Mobile Bottom Navigation Bar (5-Slot Role-Tailored Thumb-Zone) */}
      {user && user.tenant_id && (
        <div
          className="md:hidden fixed bottom-0 start-0 end-0 z-40 border-t h-16 px-2 py-2 flex items-center justify-around backdrop-blur-md bg-white/95 dark:bg-slate-900/95 border-slate-200 dark:border-slate-800 shadow-lg"
        >
          {(() => {
            const roleKey = isSuperAdmin ? 'super_admin' : isManager ? 'manager' : 'employee';
            const roleItems = MOBILE_NAV_BY_ROLE[roleKey] || MOBILE_NAV_BY_ROLE.employee;

            return (
              <>
                {roleItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = pathname === item.href || (item.href.includes('#') && pathname === item.href.split('#')[0]);

                  return (
                    <Link
                      key={item.id}
                      href={item.href}
                      className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold px-2 py-1 rounded-xl transition-all ${
                        isActive
                          ? 'text-emerald-600 dark:text-emerald-400 font-extrabold'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <Icon className="w-5 h-5 shrink-0" />
                      <span className="truncate max-w-[58px]">{isRtl ? item.titleAr : item.titleEn}</span>
                    </Link>
                  );
                })}

                {/* 5th Slot: More / Navigation Drawer */}
                <button
                  type="button"
                  onClick={toggleSidebar}
                  className="flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold px-2 py-1 rounded-xl text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:text-slate-100 cursor-pointer"
                >
                  <Menu className="w-5 h-5 shrink-0" />
                  <span>{isRtl ? 'المزيد' : 'More'}</span>
                </button>
              </>
            );
          })()}
        </div>
      )}
    </>
  );
}
