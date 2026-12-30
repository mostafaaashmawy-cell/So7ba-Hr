'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import Navbar from '@/components/Navbar';
import {
  ShiftAssignmentRecord,
  ShiftRecord,
  ShiftSwapRequestRecord,
  UserProfile,
} from '@/lib/types/database';
import { useLanguage } from '@/lib/context/LanguageContext';
import { useTenantSettings } from '@/lib/context/SettingsContext';
import PlanUpgradePrompt from '@/components/common/PlanUpgradePrompt';
import { isPlanFeatureAllowed } from '@/lib/planGating';
import {
  Clock,
  Plus,
  Trash2,
  Check,
  X,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Pencil,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import TimeRangeText from '@/components/common/TimeRangeText';
import { formatUiNumber, getCairoDateString } from '@/lib/utils/dateUtils';
import {
  assignmentKey,
  resolveEffectiveShift,
} from '@/lib/utils/effectiveShift';
import {
  isAdminReviewableSwapStatus,
  swapStatusLabel,
} from '@/lib/utils/shiftSwapWorkflow';
import {
  canEditWeeklyRosterAssignment,
  canManageShiftTemplates,
  canReviewShiftSwap,
  isDirectReportOf,
  swapInvolvesDirectReport,
  swapRequiresSuperAdminApproval,
} from '@/lib/utils/shiftPermissions';
import { extractRpcErrorMessage, localizeBilingualRpcError } from '@/lib/utils/rpcError';
import {
  directoryById,
  listTenantDirectory,
  type TenantDirectoryEntry,
} from '@/lib/supabase/tenantDirectory';

interface ShiftWithHeadcount extends ShiftRecord {
  employeeCount: number;
}

const WEEKDAYS = [
  { en: 'Sunday', ar: 'الأحد' },
  { en: 'Monday', ar: 'الاثنين' },
  { en: 'Tuesday', ar: 'الثلاثاء' },
  { en: 'Wednesday', ar: 'الأربعاء' },
  { en: 'Thursday', ar: 'الخميس' },
  { en: 'Friday', ar: 'الجمعة' },
  { en: 'Saturday', ar: 'السبت' },
];

function startOfWeekSunday(dateIso: string): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  dt.setUTCDate(dt.getUTCDate() - dt.getUTCDay());
  return dt.toISOString().slice(0, 10);
}

function addDaysIso(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function profileFromDirectory(
  entry: TenantDirectoryEntry | undefined,
  fallbackId: string
): UserProfile | undefined {
  if (!entry) return undefined;
  return {
    id: entry.id || fallbackId,
    full_name: entry.full_name,
    full_name_ar: entry.full_name_ar,
    full_name_en: entry.full_name_en,
    job_title: entry.job_title,
    role: (entry.role as UserProfile['role']) || 'employee',
    department_id: entry.department_id,
    manager_id: entry.manager_id,
    shift_id: entry.shift_id,
    basic_salary: 0,
    kpi_unit: 'tasks',
  };
}

function mergeDirectoryProfile(
  embedded: UserProfile | undefined,
  userId: string,
  directory: Map<string, TenantDirectoryEntry>
): UserProfile | undefined {
  const fallback = profileFromDirectory(directory.get(userId), userId);
  if (!embedded?.id) return fallback;
  if (!fallback) return embedded;
  return {
    ...fallback,
    ...embedded,
    full_name: embedded.full_name || fallback.full_name,
    manager_id: embedded.manager_id ?? fallback.manager_id,
  };
}

function hydrateSwapUsers(
  swap: ShiftSwapRequestRecord,
  directory: Map<string, TenantDirectoryEntry>
): ShiftSwapRequestRecord {
  return {
    ...swap,
    requester: mergeDirectoryProfile(swap.requester, swap.requester_id, directory),
    target_user: mergeDirectoryProfile(swap.target_user, swap.target_user_id, directory),
  };
}

const emptyForm = {
  name: '',
  startTime: '08:00',
  endTime: '16:00',
  nightAllowance: 0,
  isSplit: false,
  splitStart2: '17:00',
  splitEnd2: '21:00',
  breakMins: 0,
  rosterType: 'fixed' as 'fixed' | 'rotational_2week',
  workDays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'],
  weekBDays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'],
};

export default function ShiftsManagementPage() {
  const router = useRouter();
  const { isRtl } = useLanguage();
  const { planTier } = useTenantSettings();
  const shiftsAllowed = isPlanFeatureAllowed(planTier, 'shifts_roster');
  const supabase = createClient();

  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [shifts, setShifts] = useState<ShiftWithHeadcount[]>([]);
  const [employees, setEmployees] = useState<UserProfile[]>([]);
  const [assignments, setAssignments] = useState<ShiftAssignmentRecord[]>([]);
  const [swapRequests, setSwapRequests] = useState<ShiftSwapRequestRecord[]>([]);
  const [activeTab, setActiveTab] = useState<'roster' | 'weekly' | 'swaps'>('roster');
  const [weekStart, setWeekStart] = useState(() => startOfWeekSunday(getCairoDateString()));

  const [showEditor, setShowEditor] = useState(false);
  const [editingShiftId, setEditingShiftId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);

  const isAdmin = canManageShiftTemplates(currentUser?.role);
  const isManager = currentUser?.role === 'manager';
  const weekDates = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDaysIso(weekStart, i)),
    [weekStart]
  );
  const shiftsById = useMemo(() => new Map(shifts.map((s) => [s.id, s])), [shifts]);
  const assignmentMap = useMemo(() => {
    const map = new Map<string, ShiftAssignmentRecord>();
    assignments.forEach((row) => map.set(assignmentKey(row.user_id, row.assignment_date), row));
    return map;
  }, [assignments]);
  const rosterEmployees = useMemo(() => {
    if (!currentUser) return employees;
    if (isAdmin) return employees;
    return employees.filter((emp) =>
      isDirectReportOf({
        managerId: currentUser.id,
        employeeId: emp.id,
        employeeManagerId: emp.manager_id,
      })
    );
  }, [currentUser, employees, isAdmin]);
  const visibleSwapRequests = useMemo(() => {
    if (!currentUser || isAdmin) return swapRequests;
    return swapRequests.filter((swap) =>
      swapInvolvesDirectReport({
        managerId: currentUser.id,
        requesterId: swap.requester_id,
        requesterManagerId: swap.requester?.manager_id,
        targetUserId: swap.target_user_id,
        targetManagerId: swap.target_user?.manager_id,
      })
    );
  }, [currentUser, isAdmin, swapRequests]);

  const fetchShiftsData = async () => {
    setLoading(true);
    const {
      data: { user: authUser },
    } = await supabase.auth.getUser();

    if (!authUser) return;

    const { data: profile } = await supabase
      .from('users')
      .select('*')
      .eq('id', authUser.id)
      .single();

    if (!profile) return;
    if (profile.role !== 'super_admin' && profile.role !== 'manager') {
      router.push('/dashboard/employee');
      return;
    }
    setCurrentUser(profile as UserProfile);

    const { data: shiftsData } = await supabase
      .from('shifts')
      .select('*')
      .eq('tenant_id', profile.tenant_id)
      .order('start_time');

    const usersQuery = supabase
      .from('users')
      .select('id, full_name, shift_id, manager_id, job_title, custom_schedule_enabled, custom_start_time, custom_end_time, custom_work_days')
      .eq('tenant_id', profile.tenant_id)
      .order('full_name');

    const { data: usersData } = await usersQuery;
    let directoryEntries: TenantDirectoryEntry[] = [];
    try {
      directoryEntries = await listTenantDirectory(supabase);
    } catch (directoryErr) {
      console.warn('Could not load tenant directory for shift names:', directoryErr);
    }
    const directory = directoryById(directoryEntries);
    const userList = ((usersData || []) as UserProfile[]).map((row) => {
      const fallback = directory.get(row.id);
      if (!fallback) return row;
      return {
        ...row,
        full_name: row.full_name || fallback.full_name,
        manager_id: row.manager_id ?? fallback.manager_id,
      };
    });
    setEmployees(userList);

    if (shiftsData) {
      setShifts(
        (shiftsData as ShiftRecord[]).map((s) => ({
          ...s,
          employeeCount: userList.filter((u) => u.shift_id === s.id).length,
        }))
      );
    }

    const weekEnd = addDaysIso(weekStart, 6);
    const { data: assignmentData } = await supabase
      .from('shift_assignments')
      .select('*')
      .eq('tenant_id', profile.tenant_id)
      .gte('assignment_date', weekStart)
      .lte('assignment_date', weekEnd);
    setAssignments((assignmentData || []) as ShiftAssignmentRecord[]);

    const { data: swapData } = await supabase
      .from('shift_swap_requests')
      .select(
        '*, requester:users!requester_id(*), target_user:users!target_user_id(*), requester_shift:shifts!requester_shift_id(*), target_shift:shifts!target_shift_id(*)'
      )
      .eq('tenant_id', profile.tenant_id)
      .order('created_at', { ascending: false });

    if (swapData) {
      setSwapRequests(
        (swapData as ShiftSwapRequestRecord[]).map((swap) => hydrateSwapUsers(swap, directory))
      );
    }

    setLoading(false);
  };

  useEffect(() => {
    fetchShiftsData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekStart]);

  const openCreate = () => {
    setEditingShiftId(null);
    setForm(emptyForm);
    setShowEditor(true);
  };

  const openEdit = (shift: ShiftRecord) => {
    setEditingShiftId(shift.id);
    setForm({
      name: shift.name,
      startTime: shift.start_time,
      endTime: shift.end_time,
      nightAllowance: Number(shift.night_shift_allowance || 0),
      isSplit: Boolean(shift.is_split),
      splitStart2: shift.split_start_time_2 || '17:00',
      splitEnd2: shift.split_end_time_2 || '21:00',
      breakMins: Number(shift.break_minutes || 0),
      rosterType: shift.roster_type === 'rotational_2week' ? 'rotational_2week' : 'fixed',
      workDays: shift.work_days && shift.work_days.length > 0 ? shift.work_days : emptyForm.workDays,
      weekBDays:
        shift.roster_week_b_days && shift.roster_week_b_days.length > 0
          ? shift.roster_week_b_days
          : emptyForm.weekBDays,
    });
    setShowEditor(true);
  };

  const handleSaveShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !currentUser?.tenant_id || !canManageShiftTemplates(currentUser.role)) return;

    setSaving(true);
    setMsg(null);

    const payload = {
      tenant_id: currentUser.tenant_id,
      name: form.name.trim(),
      start_time: form.startTime,
      end_time: form.endTime,
      night_shift_allowance: Number(form.nightAllowance || 0),
      is_split: Boolean(form.isSplit),
      split_start_time_2: form.isSplit ? form.splitStart2 : null,
      split_end_time_2: form.isSplit ? form.splitEnd2 : null,
      break_minutes: Number(form.breakMins || 0),
      roster_type: form.rosterType,
      work_days: form.workDays,
      roster_week_b_days: form.rosterType === 'rotational_2week' ? form.weekBDays : form.workDays,
    };

    try {
      if (editingShiftId) {
        const { error } = await supabase.from('shifts').update(payload).eq('id', editingShiftId);
        if (error) throw error;
        setMsg({ text: isRtl ? 'تم تحديث الوردية بنجاح!' : 'Shift updated successfully!', error: false });
      } else {
        const { error } = await supabase.from('shifts').insert(payload);
        if (error) throw error;
        setMsg({ text: isRtl ? 'تم إنشاء الوردية بنجاح!' : 'Shift created successfully!', error: false });
      }
      setShowEditor(false);
      fetchShiftsData();
    } catch (err: unknown) {
      setMsg({ text: extractRpcErrorMessage(err, isRtl ? 'تعذر حفظ الوردية' : 'Failed to save shift'), error: true });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteShift = async (id: string, shiftName: string) => {
    if (!isAdmin) return;
    if (!confirm(isRtl ? `هل تريد حذف وردية "${shiftName}"؟` : `Delete shift "${shiftName}"?`)) return;

    try {
      const { error } = await supabase.from('shifts').delete().eq('id', id);
      if (error) throw error;
      setShifts((prev) => prev.filter((s) => s.id !== id));
      setMsg({ text: isRtl ? 'تم حذف الوردية بنجاح.' : 'Shift deleted.', error: false });
    } catch (err: unknown) {
      setMsg({ text: extractRpcErrorMessage(err, 'Delete failed'), error: true });
    }
  };

  const handleAssignDay = async (userId: string, dateIso: string, shiftId: string) => {
    if (!currentUser?.tenant_id) return;
    const target = employees.find((emp) => emp.id === userId);
    if (
      !canEditWeeklyRosterAssignment({
        role: currentUser.role,
        actorId: currentUser.id,
        targetUserId: userId,
        targetManagerId: target?.manager_id,
      })
    ) {
      return;
    }
    setActionId(`${userId}-${dateIso}`);
    try {
      if (!shiftId) {
        const { error } = await supabase
          .from('shift_assignments')
          .delete()
          .eq('tenant_id', currentUser.tenant_id)
          .eq('user_id', userId)
          .eq('assignment_date', dateIso);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('shift_assignments').upsert(
          {
            tenant_id: currentUser.tenant_id,
            user_id: userId,
            shift_id: shiftId,
            assignment_date: dateIso,
            source: 'roster',
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'tenant_id,user_id,assignment_date' }
        );
        if (error) throw error;
      }
      await fetchShiftsData();
    } catch (err: unknown) {
      setMsg({
        text: extractRpcErrorMessage(err, isRtl ? 'تعذر حفظ تعيين الوردية' : 'Failed to save roster assignment'),
        error: true,
      });
    } finally {
      setActionId(null);
    }
  };

  const handleReviewSwap = async (id: string, status: 'approved' | 'rejected') => {
    if (!currentUser) return;
    const swap = swapRequests.find((row) => row.id === id);
    if (
      !swap ||
      !canReviewShiftSwap({
        role: currentUser.role,
        status: swap.status,
        actorId: currentUser.id,
        requesterId: swap.requester_id,
        requesterManagerId: swap.requester?.manager_id,
        targetUserId: swap.target_user_id,
        targetManagerId: swap.target_user?.manager_id,
      })
    ) {
      return;
    }
    setActionId(id);
    setMsg(null);

    try {
      const { data, error } = await supabase.rpc('review_shift_swap', {
        p_swap_id: id,
        p_status: status,
      });
      if (error) throw error;
      const result = data as { success?: boolean; error?: string } | null;
      if (result && result.success === false) {
        throw new Error(result.error || 'Review failed');
      }

      setSwapRequests((prev) => prev.map((r) => (r.id === id ? { ...r, status } : r)));
      setMsg({
        text:
          status === 'approved'
            ? isRtl
              ? 'تم اعتماد التبديل وتطبيقه على تاريخ الوردية.'
              : 'Shift swap approved and applied to the swap date.'
            : isRtl
              ? 'تم رفض طلب التبديل.'
              : 'Shift swap request rejected.',
        error: false,
      });
      fetchShiftsData();
    } catch (err: unknown) {
      setMsg({
        text: localizeBilingualRpcError(
          extractRpcErrorMessage(err, isRtl ? 'تعذر مراجعة الطلب' : 'Action failed'),
          isRtl
        ),
        error: true,
      });
    } finally {
      setActionId(null);
    }
  };

  const pendingSwaps = visibleSwapRequests.filter(
    (r) => isAdminReviewableSwapStatus(r.status) || r.status === 'pending_peer'
  );

  const toggleDay = (list: 'workDays' | 'weekBDays', day: string) => {
    setForm((prev) => {
      const current = prev[list];
      return {
        ...prev,
        [list]: current.includes(day) ? current.filter((d) => d !== day) : [...current, day],
      };
    });
  };

  return (
    <div className="min-h-screen bg-(--bg) text-slate-900 dark:text-slate-100 flex flex-col font-sans pb-16 md:pb-8 overflow-x-hidden">
      <Navbar user={currentUser} activeRoleView={currentUser?.role === 'super_admin' ? 'super_admin' : 'manager'} />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 lg:px-8 py-8 space-y-6 overflow-x-hidden">
        {!shiftsAllowed && (
          <PlanUpgradePrompt feature="shifts_roster" planTier={planTier} isRtl={isRtl} />
        )}
        {shiftsAllowed && (
        <>
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-2xl">⚡</span>
              <h1 className="text-xl font-extrabold text-slate-950 dark:text-white tracking-tight">
                {isRtl ? 'إدارة الورديات ومصفوفة تبديل الدوام' : 'Shift Management & Swap Matrix'}
              </h1>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {isAdmin
                ? isRtl
                  ? 'إعداد الورديات، الجدول الأسبوعي، ومراجعة طلبات التبديل'
                  : 'Configure shifts, assign the weekly roster, and review swap requests.'
                : isRtl
                  ? 'إدارة الجدول الأسبوعي وطلبات التبديل لفريقك المباشر. قوالب الورديات يديرها المشرف العام.'
                  : 'Manage your direct team roster and swap requests. Shift templates are managed by Super Admin.'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={fetchShiftsData}
              disabled={loading}
              className="p-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 rounded-xl text-slate-700 dark:text-slate-300 transition-colors cursor-pointer disabled:opacity-50"
              title="Refresh"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={openCreate}
                className="gradient-btn px-4 py-2 rounded-xl text-xs font-bold text-white shadow-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{isRtl ? 'إضافة وردية جديدة' : 'New Shift Schedule'}</span>
              </button>
            )}
          </div>
        </div>

        {msg && (
          <div
            className={`p-3.5 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
              msg.error
                ? 'bg-rose-50 border-rose-200 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                : 'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
            }`}
          >
            {msg.error ? <AlertTriangle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
            <span>{msg.text}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 font-sans">
          <div className="cleariq-card p-4 cleariq-card-hover space-y-1">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
              {isRtl ? 'إجمالي الورديات المعرفة' : 'Configured Shifts'}
            </span>
            <span className="text-2xl font-extrabold text-slate-950 dark:text-white font-sans">{shifts.length}</span>
          </div>
          <div className="cleariq-card p-4 cleariq-card-hover space-y-1">
            <span className="text-[11px] font-bold text-teal-600 dark:text-teal-400 uppercase tracking-wider block">
              {isRtl ? 'ورديات مقسمة (Split)' : 'Split Shifts'}
            </span>
            <span className="text-2xl font-extrabold text-teal-600 dark:text-teal-400 font-sans">
              {shifts.filter((s) => s.is_split).length}
            </span>
          </div>
          <div className="cleariq-card p-4 cleariq-card-hover space-y-1">
            <span className="text-[11px] font-bold text-amber-600 dark:text-amber-400 uppercase tracking-wider block">
              {isRtl ? 'طلبات تبديل مفتوحة' : 'Open Swap Requests'}
            </span>
            <span className="text-2xl font-extrabold text-amber-600 dark:text-amber-400 font-sans">
              {pendingSwaps.length}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 text-xs font-bold w-fit max-w-full">
          {(
            [
              ['roster', isRtl ? 'تعريف الورديات' : 'Shift Definitions'],
              ['weekly', isRtl ? 'الجدول الأسبوعي' : 'Weekly Roster'],
              ['swaps', isRtl ? `طلبات التبديل (${pendingSwaps.length})` : `Swap Approvals (${pendingSwaps.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`px-4 py-1.5 rounded-xl transition-all cursor-pointer ${
                activeTab === id
                  ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs font-extrabold'
                  : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {activeTab === 'roster' && (
          <div className="space-y-4">
            {!isAdmin && (
              <div className="cleariq-card p-3.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
                {isRtl
                  ? 'قوالب الورديات للعرض فقط. المشرف العام يتولى إنشاءها وتعديلها وحذفها، بينما يدير المديرون جدول فريقهم وطلبات التبديل.'
                  : 'Shift templates are read-only. Super Admin creates, edits, and deletes them, while managers run their team roster and swaps.'}
              </div>
            )}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {shifts.map((shift) => (
              <div key={shift.id} className="cleariq-card p-5 cleariq-card-hover flex flex-col justify-between space-y-4">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-extrabold text-slate-950 dark:text-white">{shift.name}</h3>
                      <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 block mt-0.5">
                        <TimeRangeText start={shift.start_time} end={shift.end_time} />
                      </span>
                      {shift.is_split && shift.split_start_time_2 && shift.split_end_time_2 && (
                        <span className="text-[11px] font-bold text-teal-600 dark:text-teal-400 block">
                          & <TimeRangeText start={shift.split_start_time_2} end={shift.split_end_time_2} /> (
                          {isRtl ? 'الفترة 2' : 'Session 2'})
                        </span>
                      )}
                    </div>
                    {isAdmin && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEdit(shift)}
                          className="p-1.5 text-slate-400 hover:text-emerald-600 transition-colors cursor-pointer"
                          title={isRtl ? 'تعديل' : 'Edit'}
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteShift(shift.id, shift.name)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 transition-colors cursor-pointer"
                          title="Delete"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5 mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 text-[10px] font-bold">
                    {Number(shift.night_shift_allowance || 0) > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200 dark:bg-purple-950/40 dark:text-purple-300">
                        🌙 +{formatUiNumber(Number(shift.night_shift_allowance), isRtl)} EGP
                      </span>
                    )}
                    {shift.is_split && (
                      <span className="px-2 py-0.5 rounded-full bg-teal-50 text-teal-700 border border-teal-200 dark:bg-teal-950/40 dark:text-teal-300">
                        {isRtl ? 'فترتان' : 'Dual Session'}
                      </span>
                    )}
                    {Number(shift.break_minutes || 0) > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-300">
                        ☕ {shift.break_minutes}m
                      </span>
                    )}
                    {shift.roster_type === 'rotational_2week' && (
                      <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-300">
                        {isRtl ? 'تدوير أسبوعين' : '2-Week Rotation'}
                      </span>
                    )}
                  </div>
                </div>
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
                  <span className="text-slate-500 font-sans">
                    {shift.employeeCount} {isRtl ? 'موظف مسكن' : 'staff assigned'}
                  </span>
                </div>
              </div>
            ))}
          </div>
          </div>
        )}

        {activeTab === 'weekly' && (
          <div className="cleariq-card overflow-hidden cleariq-card-hover">
            <div className="flex items-center justify-between gap-3 p-4 border-b border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setWeekStart(addDaysIso(weekStart, -7))}
                className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 cursor-pointer"
              >
                {isRtl ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
              </button>
              <div className="text-xs font-bold text-slate-700 dark:text-slate-200" dir="ltr">
                {weekDates[0]} → {weekDates[6]}
              </div>
              <button
                type="button"
                onClick={() => setWeekStart(addDaysIso(weekStart, 7))}
                className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 cursor-pointer"
              >
                {isRtl ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
            </div>
            {isManager && (
              <div className="px-4 py-3 text-xs font-semibold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                {isRtl
                  ? 'يمكنك تعيين أو تعديل أو مسح ورديات موظفيك المباشرين لهذا الأسبوع.'
                  : 'You can assign, edit, or clear date-specific shifts for your direct reports this week.'}
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-start text-xs border-collapse min-w-[720px]">
                <thead>
                  <tr className="bg-slate-100 dark:bg-slate-800/80 text-[10px] uppercase tracking-wider">
                    <th className="py-3 px-3 sticky start-0 bg-slate-100 dark:bg-slate-800">
                      {isRtl ? 'الموظف' : 'Employee'}
                    </th>
                    {weekDates.map((dateIso) => (
                      <th key={dateIso} className="py-3 px-2 font-sans" dir="ltr">
                        {dateIso.slice(5)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rosterEmployees.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-400">
                        {isRtl ? 'لا يوجد موظفون في الجدول الأسبوعي.' : 'No employees on this weekly roster.'}
                      </td>
                    </tr>
                  ) : (
                  rosterEmployees.map((emp) => (
                    <tr key={emp.id}>
                      <td className="py-2 px-3 font-bold sticky start-0 bg-white dark:bg-slate-900 whitespace-nowrap">
                        {emp.full_name}
                      </td>
                      {weekDates.map((dateIso) => {
                        const override = assignmentMap.get(assignmentKey(emp.id, dateIso));
                        const schedule = resolveEffectiveShift({
                          dateIso,
                          user: emp,
                          assignment: override ?? null,
                          shiftsById,
                        });
                        const canEditCell = canEditWeeklyRosterAssignment({
                          role: currentUser?.role,
                          actorId: currentUser?.id,
                          targetUserId: emp.id,
                          targetManagerId: emp.manager_id,
                        });
                        return (
                          <td key={dateIso} className="py-2 px-2 align-top">
                            {canEditCell ? (
                              <select
                                value={override?.shift_id || ''}
                                disabled={actionId === `${emp.id}-${dateIso}`}
                                onChange={(e) => handleAssignDay(emp.id, dateIso, e.target.value)}
                                className="w-full min-w-[110px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px] font-semibold"
                              >
                                <option value="">
                                  {isRtl ? 'الوردية الأساسية' : 'Baseline'}
                                  {emp.shift_id && shiftsById.get(emp.shift_id)
                                    ? ` (${shiftsById.get(emp.shift_id)?.name})`
                                    : ''}
                                </option>
                                {shifts.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.name}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                                {schedule.shiftName}
                              </span>
                            )}
                            <div className="text-[10px] text-slate-400 mt-1">
                              <TimeRangeText start={schedule.startTime} end={schedule.endTime} />
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'swaps' && (
          <div className="cleariq-card overflow-hidden cleariq-card-hover">
            <div className="overflow-x-auto">
              <table className="w-full text-start text-xs border-collapse min-w-[720px]">
                <thead>
                  <tr className="bg-slate-100 dark:bg-slate-800/80 text-slate-950 dark:text-slate-100 font-semibold uppercase text-[10px] tracking-wider border-b border-slate-200 dark:border-slate-700">
                    <th className="py-3 px-4">{isRtl ? 'الموظف الطالب' : 'Requester'}</th>
                    <th className="py-3 px-4">{isRtl ? 'الزميل المطلوب' : 'Target Peer'}</th>
                    <th className="py-3 px-4">{isRtl ? 'تاريخ التبديل' : 'Date'}</th>
                    <th className="py-3 px-4">{isRtl ? 'تبديل الوردية' : 'Shift Swap'}</th>
                    <th className="py-3 px-4">{isRtl ? 'الحالة' : 'Status'}</th>
                    <th className="py-3 px-4 text-end">{isRtl ? 'الإجراء' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-800 dark:text-slate-200 font-sans">
                  {visibleSwapRequests.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        {isRtl ? 'لا توجد طلبات تبديل ورديات مسجلة.' : 'No shift swap requests found.'}
                      </td>
                    </tr>
                  ) : (
                    visibleSwapRequests.map((r) => {
                      const canReview = canReviewShiftSwap({
                        role: currentUser?.role,
                        status: r.status,
                        actorId: currentUser?.id,
                        requesterId: r.requester_id,
                        requesterManagerId: r.requester?.manager_id,
                        targetUserId: r.target_user_id,
                        targetManagerId: r.target_user?.manager_id,
                      });
                      const needsSuperAdmin = swapRequiresSuperAdminApproval({
                        role: currentUser?.role,
                        status: r.status,
                        actorId: currentUser?.id,
                        requesterId: r.requester_id,
                        requesterManagerId: r.requester?.manager_id,
                        targetUserId: r.target_user_id,
                        targetManagerId: r.target_user?.manager_id,
                      });
                      return (
                      <tr key={r.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition-colors">
                        <td className="py-3.5 px-4 font-bold text-slate-950 dark:text-white">
                          {r.requester?.full_name || 'Requester'}
                        </td>
                        <td className="py-3.5 px-4 font-bold text-slate-950 dark:text-white">
                          {r.target_user?.full_name || 'Peer'}
                        </td>
                        <td className="py-3.5 px-4 font-sans font-bold" dir="ltr">{r.requested_date}</td>
                        <td className="py-3.5 px-4">
                          <span className="font-sans text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                            {r.requester_shift?.name || 'Shift A'} ⇄ {r.target_shift?.name || 'Shift B'}
                          </span>
                        </td>
                        <td className="py-3.5 px-4">{swapStatusLabel(r.status, isRtl)}</td>
                        <td className="py-3.5 px-4 text-end">
                          {canReview ? (
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleReviewSwap(r.id, 'approved')}
                                disabled={actionId === r.id}
                                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                              >
                                <Check className="w-3.5 h-3.5 inline" /> {isRtl ? 'موافقة' : 'Approve'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleReviewSwap(r.id, 'rejected')}
                                disabled={actionId === r.id}
                                className="px-3 py-1.5 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 text-xs font-bold cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5 inline" /> {isRtl ? 'رفض' : 'Reject'}
                              </button>
                            </div>
                          ) : needsSuperAdmin ? (
                            <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300">
                              {isRtl ? 'يتطلب موافقة المشرف العام' : 'Requires Super Admin approval'}
                            </span>
                          ) : (
                            <span className="text-[10px] text-slate-400">{swapStatusLabel(r.status, isRtl)}</span>
                          )}
                        </td>
                      </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {showEditor && isAdmin && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
            <div className="cleariq-card p-6 w-full max-w-lg space-y-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between border-b pb-3 border-slate-200 dark:border-slate-700">
                <h3 className="text-sm font-extrabold text-slate-950 dark:text-white flex items-center gap-2">
                  <Clock className="w-4 h-4 text-emerald-600" />
                  {editingShiftId
                    ? isRtl
                      ? 'تعديل جدول الوردية'
                      : 'Edit Shift Schedule'
                    : isRtl
                      ? 'إنشاء وتحديد جدول وردية جديد'
                      : 'Create New Shift Schedule'}
                </h3>
                <button type="button" onClick={() => setShowEditor(false)} className="text-slate-400 hover:text-slate-600">
                  ✕
                </button>
              </div>

              <form onSubmit={handleSaveShift} className="space-y-4">
                <div>
                  <label className="block text-xs font-bold mb-1">{isRtl ? 'اسم الوردية' : 'Shift Name'}</label>
                  <input
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2 text-xs font-semibold"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold mb-1">{isRtl ? 'وقت البدء' : 'Start Time'}</label>
                    <input
                      type="time"
                      value={form.startTime}
                      onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                      className="w-full bg-slate-50 dark:bg-slate-800 border rounded-xl px-3.5 py-2 text-xs font-sans"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold mb-1">{isRtl ? 'وقت الانتهاء' : 'End Time'}</label>
                    <input
                      type="time"
                      value={form.endTime}
                      onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                      className="w-full bg-slate-50 dark:bg-slate-800 border rounded-xl px-3.5 py-2 text-xs font-sans"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold mb-1">{isRtl ? 'بدل ليلي' : 'Night Allowance'}</label>
                    <input
                      type="number"
                      value={form.nightAllowance}
                      onChange={(e) => setForm({ ...form, nightAllowance: Number(e.target.value) })}
                      className="w-full bg-slate-50 dark:bg-slate-800 border rounded-xl px-3.5 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold mb-1">{isRtl ? 'استراحة (دقائق)' : 'Break Minutes'}</label>
                    <input
                      type="number"
                      value={form.breakMins}
                      onChange={(e) => setForm({ ...form, breakMins: Number(e.target.value) })}
                      className="w-full bg-slate-50 dark:bg-slate-800 border rounded-xl px-3.5 py-2 text-xs"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-bold mb-1">{isRtl ? 'نظام التدوير' : 'Roster Pattern'}</label>
                  <select
                    value={form.rosterType}
                    onChange={(e) =>
                      setForm({ ...form, rosterType: e.target.value as 'fixed' | 'rotational_2week' })
                    }
                    className="w-full bg-slate-50 dark:bg-slate-800 border rounded-xl px-3.5 py-2 text-xs font-bold"
                  >
                    <option value="fixed">{isRtl ? 'ثابت أسبوعياً' : 'Fixed weekly'}</option>
                    <option value="rotational_2week">{isRtl ? 'تدوير كل أسبوعين' : '2-week rotation'}</option>
                  </select>
                </div>
                <label className="flex items-center gap-2 cursor-pointer text-xs font-bold">
                  <input
                    type="checkbox"
                    checked={form.isSplit}
                    onChange={(e) => setForm({ ...form, isSplit: e.target.checked })}
                  />
                  <span>{isRtl ? 'وردية مقسمة على فترتين' : 'Enable split shift'}</span>
                </label>
                {form.isSplit && (
                  <div className="grid grid-cols-2 gap-3">
                    <input
                      type="time"
                      value={form.splitStart2}
                      onChange={(e) => setForm({ ...form, splitStart2: e.target.value })}
                      className="w-full bg-slate-50 dark:bg-slate-800 border rounded-xl px-3.5 py-2 text-xs"
                    />
                    <input
                      type="time"
                      value={form.splitEnd2}
                      onChange={(e) => setForm({ ...form, splitEnd2: e.target.value })}
                      className="w-full bg-slate-50 dark:bg-slate-800 border rounded-xl px-3.5 py-2 text-xs"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-xs font-bold mb-1">
                    {form.rosterType === 'rotational_2week'
                      ? isRtl
                        ? 'أيام الأسبوع أ'
                        : 'Week A working days'
                      : isRtl
                        ? 'أيام العمل'
                        : 'Working days'}
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {WEEKDAYS.map((day) => (
                      <button
                        key={day.en}
                        type="button"
                        onClick={() => toggleDay('workDays', day.en)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${
                          form.workDays.includes(day.en)
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-200'
                        }`}
                      >
                        {isRtl ? day.ar : day.en.slice(0, 3)}
                      </button>
                    ))}
                  </div>
                </div>
                {form.rosterType === 'rotational_2week' && (
                  <div>
                    <label className="block text-xs font-bold mb-1">{isRtl ? 'أيام الأسبوع ب' : 'Week B working days'}</label>
                    <div className="flex flex-wrap gap-1.5">
                      {WEEKDAYS.map((day) => (
                        <button
                          key={day.en}
                          type="button"
                          onClick={() => toggleDay('weekBDays', day.en)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${
                            form.weekBDays.includes(day.en)
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-slate-50 dark:bg-slate-800 border-slate-200'
                          }`}
                        >
                          {isRtl ? day.ar : day.en.slice(0, 3)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="flex items-center justify-end gap-2 pt-3 border-t">
                  <button type="button" onClick={() => setShowEditor(false)} className="px-4 py-2 rounded-xl text-xs font-bold">
                    {isRtl ? 'إلغاء' : 'Cancel'}
                  </button>
                  <button
                    type="submit"
                    disabled={saving || !form.name.trim()}
                    className="gradient-btn px-5 py-2 rounded-xl text-xs font-bold text-white disabled:opacity-50"
                  >
                    {saving && <RefreshCw className="w-3.5 h-3.5 animate-spin inline" />}
                    <span>{editingShiftId ? (isRtl ? 'حفظ التعديل' : 'Save Changes') : isRtl ? 'حفظ الوردية' : 'Create Shift'}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
        </>
        )}
      </main>
    </div>
  );
}
