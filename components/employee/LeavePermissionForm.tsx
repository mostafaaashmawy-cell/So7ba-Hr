'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, CheckCircle, AlertCircle, Plus, Sparkles } from 'lucide-react';
import { LeavePermissionRecord } from '@/lib/types/database';
import { formatDate, getCairoDate, getCairoDateString } from '@/lib/utils/dateUtils';
import { createClient } from '@/lib/supabase/client';
import { listTenantDirectory } from '@/lib/supabase/tenantDirectory';
import { useLanguage } from '@/lib/context/LanguageContext';
import {
  countLeaveWorkdays,
  findOverlappingLeave,
  leaveRangeBounds,
} from '@/lib/utils/leaveWorkdays';
import {
  canRequestLeaveDays,
  remainingLeaveDays,
  type LeaveBalanceProfile,
} from '@/lib/utils/leaveBalances';

interface LeavePermissionProps {
  userId: string;
  initialRecords: LeavePermissionRecord[];
  holidayWorkCount: number;
  annualLeaveAllowance?: number | null;
  casualLeaveAllowance?: number | null;
  sickLeaveAllowance?: number | null;
  userRole?: string;
  managerId?: string | null;
  tenantId?: string | null;
  userName?: string | null;
  leaveApprovalMode?: 'auto_approve' | 'hierarchical';
  workDays?: string[] | null;
}

export default function LeavePermissionForm({
  userId,
  initialRecords,
  holidayWorkCount,
  annualLeaveAllowance = null,
  casualLeaveAllowance = null,
  sickLeaveAllowance = null,
  userRole = 'employee',
  managerId,
  tenantId,
  userName,
  leaveApprovalMode = 'auto_approve',
  workDays = null,
}: LeavePermissionProps) {
  const { t, isRtl } = useLanguage();
  const [records, setRecords] = useState<LeavePermissionRecord[]>(initialRecords);
  const [type, setType] = useState<'leave' | 'permission'>('leave');
  const [leaveSubType, setLeaveSubType] = useState<'annual' | 'casual' | 'sick' | 'unpaid'>('annual');
  const [startDate, setStartDate] = useState<string>(() => getCairoDateString());
  const [endDate, setEndDate] = useState<string>(() => getCairoDateString());
  const [timeframe, setTimeframe] = useState<'morning' | 'evening'>('morning');
  const [excuseTime, setExcuseTime] = useState<string>('10:00');
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [holidayDates, setHolidayDates] = useState<string[]>([]);
  const [tenantWorkDays, setTenantWorkDays] = useState<string[] | null>(workDays);

  const supabase = createClient();

  const profile: LeaveBalanceProfile = {
    annual_leave_allowance: annualLeaveAllowance,
    casual_leave_allowance: casualLeaveAllowance,
    sick_leave_allowance: sickLeaveAllowance,
  };

  useEffect(() => {
    async function loadCalendar() {
      if (!tenantId) return;
      const [{ data: holidays }, { data: settings }] = await Promise.all([
        supabase.from('holidays').select('holiday_date').eq('tenant_id', tenantId),
        supabase.from('tenant_settings').select('work_days').eq('tenant_id', tenantId).maybeSingle(),
      ]);
      setHolidayDates((holidays || []).map((row) => String(row.holiday_date).slice(0, 10)));
      if (settings?.work_days) setTenantWorkDays(settings.work_days as string[]);
    }
    loadCalendar();
  }, [supabase, tenantId]);

  const requestedDays = useMemo(() => {
    if (type === 'permission') return 1;
    return countLeaveWorkdays({
      startDate,
      endDate: endDate || startDate,
      workDays: tenantWorkDays,
      holidayDates,
    });
  }, [type, startDate, endDate, tenantWorkDays, holidayDates]);

  const remainingAnnual = remainingLeaveDays({
    profile,
    records,
    leaveType: 'annual',
    holidayWorkCount,
  });
  const remainingCasual = remainingLeaveDays({ profile, records, leaveType: 'casual' });
  const remainingSick = remainingLeaveDays({ profile, records, leaveType: 'sick' });

  const currentMonthStr = getCairoDate().toISOString().slice(0, 7);
  const permissionsCount = records.filter(
    (r) =>
      r.type === 'permission' &&
      (r.status === 'active' || r.status === 'approved') &&
      r.date.startsWith(currentMonthStr)
  ).length;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setMsg(null);

    const rangeEnd = type === 'permission' ? startDate : endDate || startDate;
    if (rangeEnd < startDate) {
      setMsg({
        text: isRtl ? 'تاريخ النهاية يجب أن يكون بعد تاريخ البداية.' : 'End date must be on or after the start date.',
        error: true,
      });
      setLoading(false);
      return;
    }

    if (type === 'leave' && requestedDays <= 0) {
      setMsg({
        text: isRtl
          ? 'الفترة المختارة لا تحتوي على أيام عمل بعد استبعاد العطلات الأسبوعية والرسمية.'
          : 'The selected range has no working days after excluding weekends and public holidays.',
        error: true,
      });
      setLoading(false);
      return;
    }

    if (type === 'leave') {
      const balanceCheck = canRequestLeaveDays({
        profile,
        records,
        leaveType: leaveSubType,
        requestedDays,
        holidayWorkCount,
      });
      if (!balanceCheck.allowed) {
        setMsg({
          text: isRtl
            ? `الرصيد المتبقي (${balanceCheck.remaining} يوم) لا يكفي لهذا الطلب.`
            : `Remaining balance (${balanceCheck.remaining} days) is not enough for this request.`,
          error: true,
        });
        setLoading(false);
        return;
      }
    }

    const overlap = findOverlappingLeave(
      { type, start_date: startDate, end_date: rangeEnd, date: startDate, status: 'pending' },
      records
    );
    if (overlap) {
      setMsg({
        text: isRtl
          ? 'لديك بالفعل طلب قيد المراجعة أو معتمد يتداخل مع هذه الفترة ونفس النوع.'
          : 'You already have a pending or approved request overlapping this date range and type.',
        error: true,
      });
      setLoading(false);
      return;
    }

    const { data: existingRows, error: duplicateErr } = await supabase
      .from('leaves_permissions')
      .select('id, status, type, date, start_date, end_date')
      .eq('user_id', userId)
      .eq('type', type)
      .in('status', ['pending', 'approved', 'active']);

    if (duplicateErr) {
      setMsg({ text: duplicateErr.message, error: true });
      setLoading(false);
      return;
    }
    if (
      existingRows &&
      findOverlappingLeave(
        { type, start_date: startDate, end_date: rangeEnd, date: startDate, status: 'pending' },
        existingRows
      )
    ) {
      setMsg({
        text: isRtl
          ? 'لديك بالفعل طلب قيد المراجعة أو معتمد يتداخل مع هذه الفترة ونفس النوع.'
          : 'You already have a pending or approved request overlapping this date range and type.',
        error: true,
      });
      setLoading(false);
      return;
    }

    if (type === 'permission') {
      const selectedMonthStr = startDate.slice(0, 7);
      const countInSelectedMonth = records.filter(
        (r) =>
          r.type === 'permission' &&
          (r.status === 'active' || r.status === 'approved') &&
          r.date.startsWith(selectedMonthStr)
      ).length;

      if (countInSelectedMonth >= 4) {
        setMsg({ text: t('maxPermsExceeded'), error: true });
        setLoading(false);
        return;
      }
    }

    const requiresApproval = leaveApprovalMode === 'hierarchical' || userRole === 'employee';
    const initialStatus = requiresApproval ? 'pending' : 'active';

    const subTypeLabel =
      leaveSubType === 'annual'
        ? (isRtl ? 'إجازة اعتيادية' : 'Annual Leave')
        : leaveSubType === 'casual'
        ? (isRtl ? 'إجازة عارضة' : 'Casual Leave')
        : leaveSubType === 'sick'
        ? (isRtl ? 'إجازة مرضية' : 'Sick Leave')
        : (isRtl ? 'إجازة بدون مرتب' : 'Unpaid Leave');

    const initialTrail = [
      {
        stage: 'submission',
        role: userRole,
        reviewer_name: userName || (isRtl ? 'الموظف' : 'Employee'),
        action: requiresApproval ? 'pending' : 'approved',
        note: requiresApproval
          ? (isRtl ? `تم تقديم الطلب (${subTypeLabel}) بانتظار موافقة الإدارة` : `Request submitted (${subTypeLabel}) pending review`)
          : (isRtl ? 'معتمد تلقائياً حسب سياسة المؤسسة' : 'Auto-approved per company policy'),
        timestamp: new Date().toISOString(),
      },
    ];

    const { data, error } = await supabase
      .from('leaves_permissions')
      .insert({
        user_id: userId,
        tenant_id: tenantId,
        type,
        leave_sub_type: type === 'leave' ? leaveSubType : null,
        date: startDate,
        start_date: startDate,
        end_date: rangeEnd,
        days_count: requestedDays,
        status: initialStatus,
        timeframe: type === 'permission' ? timeframe : null,
        excuse_time: type === 'permission' ? excuseTime : null,
        approval_trail: initialTrail,
      })
      .select()
      .single();

    if (error) {
      setMsg({ text: error.message, error: true });
    } else if (data) {
      setRecords([data as LeavePermissionRecord, ...records]);

      try {
        let recipientId: string | null = null;

        if (userRole === 'employee' && managerId) {
          recipientId = managerId;
        } else if (tenantId) {
          const directory = await listTenantDirectory(supabase);
          recipientId = directory.find((person) => person.role === 'super_admin' && person.id !== userId)?.id || null;
        }

        if (recipientId && tenantId) {
          const rangeLabel = rangeEnd !== startDate ? `${startDate} → ${rangeEnd}` : startDate;
          const notifTitle = requiresApproval
            ? (isRtl ? 'طلب إجازة / إذن بانتظار موافقتك' : 'New Leave / Permission Request Pending Approval')
            : (isRtl ? 'طلب إجازة / إذن مسجل (معتمد تلقائياً)' : 'New Leave / Permission Request (Auto-Approved)');

          const notifMsg = requiresApproval
            ? (isRtl
                ? `قدم ${userName || 'الموظف'} طلب ${type === 'leave' ? 'إجازة' : 'إذن مغادرة'} لتاريخ ${rangeLabel}. يرجى المراجعة في صفحة الفريق.`
                : `${userName || 'An employee'} submitted a ${type} request for ${rangeLabel}. Please review in Team View.`)
            : (isRtl
                ? `قام ${userName || 'الموظف'} بتسجيل طلب ${type === 'leave' ? 'إجازة' : 'إذن مغادرة'} لتاريخ ${rangeLabel}.`
                : `${userName || 'An employee'} logged a ${type} request for ${rangeLabel}.`);

          await supabase.from('notifications').insert({
            tenant_id: tenantId,
            user_id: recipientId,
            title: notifTitle,
            message: notifMsg,
            type: 'info',
            is_read: false,
          });
        }
      } catch (notifErr) {
        console.error('Failed to send leave notification:', notifErr);
      }

      setMsg({
        text: requiresApproval
          ? (isRtl ? 'تم إرسال الطلب بنجاح وهو بانتظار موافقة الإدارة.' : 'Request submitted successfully and is pending approval.')
          : (isRtl ? 'تم تسجيل واعتماد الطلب بنجاح.' : t('requestLogged')),
        error: false,
      });
    }
    setLoading(false);
  };

  const formatRange = (record: LeavePermissionRecord) => {
    const bounds = leaveRangeBounds(record);
    if (!bounds) return formatDate(record.date);
    if (bounds.start === bounds.end) return formatDate(bounds.start);
    return `${formatDate(bounds.start)} → ${formatDate(bounds.end)}`;
  };

  const balanceCards = [
    { key: 'annual', label: isRtl ? 'المتبقي اعتيادي' : 'Annual remaining', value: remainingAnnual },
    { key: 'casual', label: isRtl ? 'المتبقي عارضة' : 'Casual remaining', value: remainingCasual },
    { key: 'sick', label: isRtl ? 'المتبقي مرضي' : 'Sick remaining', value: remainingSick },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {balanceCards.map((card) => (
          <div key={card.key} className="cleariq-card p-4 cleariq-card-hover">
            <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-2">
              <span className="text-xs font-semibold">{card.label}</span>
              <Sparkles className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="text-2xl font-black text-emerald-400">
              {card.value === null ? (isRtl ? 'غير محدد' : 'Not set') : card.value}{' '}
              {card.value !== null && (
                <span className="text-xs font-normal text-slate-500 dark:text-slate-400">{t('days')}</span>
              )}
            </div>
          </div>
        ))}

        <div className="cleariq-card p-4 cleariq-card-hover">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-2">
            <span className="text-xs font-semibold">{t('permissionsTaken')}</span>
            <CheckCircle className="w-4 h-4 text-blue-400" />
          </div>
          <div className="text-2xl font-black text-blue-400">
            {permissionsCount} / 4{' '}
            <span className="text-xs font-normal text-slate-500 dark:text-slate-400">{t('requests')}</span>
          </div>
        </div>
      </div>

      <div className="cleariq-card p-6 cleariq-card-hover">
        <h3 className="font-bold text-lg text-slate-950 dark:text-white mb-1">{t('leavesTitle')}</h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 mb-5">{t('leavesDesc')}</p>

        {msg && (
          <div
            className={`mb-4 p-3 rounded-xl border text-xs flex items-center gap-2 ${
              msg.error
                ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/20'
                : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20'
            }`}
          >
            {msg.error ? <AlertCircle className="w-4 h-4 shrink-0" /> : <CheckCircle className="w-4 h-4 shrink-0" />}
            <span>{msg.text}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">{t('type')}</label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as 'leave' | 'permission')}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-purple-500"
              >
                <option value="leave">{isRtl ? 'إجازة كاملة' : 'Full Day Leave'}</option>
                <option value="permission">{t('permission')}</option>
              </select>
            </div>

            {type === 'leave' && (
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                  {isRtl ? 'تصنيف نوع الإجازة' : 'Leave Sub-Type'}
                </label>
                <select
                  value={leaveSubType}
                  onChange={(e) =>
                    setLeaveSubType(e.target.value as 'annual' | 'casual' | 'sick' | 'unpaid')
                  }
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-purple-500"
                >
                  <option value="annual">{isRtl ? 'إجازة اعتيادية (Annual)' : 'Annual Leave'}</option>
                  <option value="casual">{isRtl ? 'إجازة عارضة (Casual)' : 'Casual Leave'}</option>
                  <option value="sick">{isRtl ? 'إجازة مرضية (Sick)' : 'Sick Leave'}</option>
                  <option value="unpaid">{isRtl ? 'إجازة بدون مرتب (Unpaid)' : 'Unpaid Leave'}</option>
                </select>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                {type === 'leave' ? (isRtl ? 'من تاريخ' : 'Start Date') : t('date')}
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  if (type === 'permission' || endDate < e.target.value) setEndDate(e.target.value);
                }}
                required
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-purple-500"
              />
            </div>

            {type === 'leave' && (
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                  {isRtl ? 'إلى تاريخ' : 'End Date'}
                </label>
                <input
                  type="date"
                  value={endDate}
                  min={startDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  required
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-purple-500"
                />
              </div>
            )}
          </div>

          {type === 'leave' && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5" />
                {isRtl
                  ? `أيام العمل الفعلية في الفترة: ${requestedDays} (بدون عطلات الأسبوع والعطلات الرسمية)`
                  : `Effective workdays in range: ${requestedDays} (weekends and public holidays excluded)`}
              </p>
              <button
                type="submit"
                disabled={loading}
                className="gradient-btn px-4 py-2.5 rounded-xl font-bold text-sm text-white shadow-md flex items-center justify-center gap-2 transition-all disabled:opacity-50"
              >
                <Plus className="w-4 h-4" /> {t('logRequest')}
              </button>
            </div>
          )}

          {type === 'permission' && (
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-4">
              <h4 className="text-xs font-bold text-purple-300 uppercase tracking-wider">
                {t('permissionDetails')}
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">{t('timeframe')}</label>
                  <select
                    value={timeframe}
                    onChange={(e) => setTimeframe(e.target.value as 'morning' | 'evening')}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-purple-500"
                  >
                    <option value="morning">{t('morning')}</option>
                    <option value="evening">{t('evening')}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">{t('excuseTime')}</label>
                  <input
                    type="time"
                    value={excuseTime}
                    onChange={(e) => setExcuseTime(e.target.value)}
                    required
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-purple-500"
                  />
                </div>

                <div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full gradient-btn py-2.5 rounded-xl font-bold text-sm text-white shadow-md flex items-center justify-center gap-2 transition-all disabled:opacity-50"
                  >
                    <Plus className="w-4 h-4" /> {t('logRequest')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </form>

        <div className="mt-8">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3">{t('recentRequests')}</h4>
          {records.length === 0 ? (
            <div className="text-center py-6 text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700">
              {isRtl ? 'لا يوجد طلبات إجازة أو إذن مغادرة مسجلة.' : 'No leave or permission requests logged yet.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-start text-xs text-slate-700 dark:text-slate-300">
                <thead className="bg-slate-100 dark:bg-slate-800/80 text-slate-950 dark:text-slate-100 uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="px-4 py-2.5 rounded-s-lg dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{t('type')}</th>
                    <th className="px-4 py-2.5 dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{t('date')}</th>
                    <th className="px-4 py-2.5 dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{isRtl ? 'الأيام' : 'Days'}</th>
                    <th className="px-4 py-2.5 dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{t('permissionDetails')}</th>
                    <th className="px-4 py-2.5 rounded-e-lg dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{t('active')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {records.slice(0, 10).map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/30 dark:border-slate-800/60 border-b last:border-none">
                      <td className="px-4 py-3 font-medium">
                        {r.type === 'leave' ? (
                          <div className="flex flex-col">
                            <span className="text-purple-600 dark:text-purple-300 font-bold">
                              {r.leave_sub_type === 'casual'
                                ? (isRtl ? 'إجازة عارضة' : 'Casual Leave')
                                : r.leave_sub_type === 'sick'
                                ? (isRtl ? 'إجازة مرضية' : 'Sick Leave')
                                : r.leave_sub_type === 'unpaid'
                                ? (isRtl ? 'إجازة بدون مرتب' : 'Unpaid Leave')
                                : (isRtl ? 'إجازة اعتيادية' : 'Annual Leave')}
                            </span>
                          </div>
                        ) : (
                          <span className="text-blue-600 dark:text-blue-300 font-bold">{t('permission')}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-500 dark:text-slate-400">{formatRange(r)}</td>
                      <td className="px-4 py-3 text-slate-500 dark:text-slate-400">{r.days_count || 1}</td>
                      <td className="px-4 py-3 text-slate-500 dark:text-slate-400">
                        {r.type === 'permission' && r.timeframe ? (
                          <span>
                            {r.timeframe === 'morning' ? t('morning') : t('evening')}
                            {r.excuse_time ? ` (${r.excuse_time})` : ''}
                          </span>
                        ) : (
                          '--'
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${
                            r.status === 'active' || r.status === 'approved'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20'
                              : r.status === 'pending'
                              ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/20'
                              : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/20'
                          }`}
                        >
                          {r.status === 'active' || r.status === 'approved'
                            ? (isRtl ? 'معتمد' : 'Approved')
                            : r.status === 'pending'
                            ? (isRtl ? 'قيد المراجعة' : 'Pending')
                            : (isRtl ? 'مرفوض' : 'Rejected')}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
