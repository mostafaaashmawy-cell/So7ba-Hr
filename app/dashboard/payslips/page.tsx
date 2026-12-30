'use client';

import React, { useState, useEffect } from 'react';
import Navbar from '@/components/Navbar';
import AppLayout from '@/components/layout/AppLayout';
import { createClient } from '@/lib/supabase/client';
import { UserProfile, TenantSettings } from '@/lib/types/database';
import {
  Receipt,
  Printer,
  Download,
  Calendar,
  User,
  Building,
  CreditCard,
  CheckCircle2,
  ShieldCheck,
  DollarSign,
  TrendingUp,
  Clock,
  AlertTriangle,
  FileSpreadsheet,
  ArrowRight,
  ArrowLeft,
  ChevronDown,
} from 'lucide-react';
import { useLanguage } from '@/lib/context/LanguageContext';
import { useTenantSettings } from '@/lib/context/SettingsContext';
import HumAiLogo from '@/components/common/HumAiLogo';
import {
  formatDate,
  formatUiDate,
  formatUiDateTime,
  formatUiNumber,
  getCairoDateParts,
  getCairoDateString,
  getPayrollCycleForMonth,
} from '@/lib/utils/dateUtils';
import { assertNoPayrollQueryError } from '@/lib/utils/payrollLeaves';
import { compileEmployeePayrollFromDb } from '@/lib/utils/payrollCompile';

interface PayslipSummary {
  employee: UserProfile;
  month: string;
  cyclePeriod: string;
  referenceNumber: string;
  issueDate: string;
  basicSalary: number;
  isProrated?: boolean;
  proratedDays?: number;
  commissions: number;
  bonuses: number;
  overtime: number;
  nightShiftAllowance: number;
  grossEarnings: number;
  advances: number;
  penalties: number;
  latenessDeductions: number;
  lateDaysCount?: number;
  totalLateMinutes?: number;
  lateDetailsList?: Array<{ date: string; delayMins: number; deduction: number }>;
  absenceDeductions?: number;
  absentDaysCount?: number;
  absentDatesList?: string[];
  incomeTax: number;
  socialInsurance: number;
  healthInsurance: number;
  totalDeductions: number;
  netPay: number;
  releaseStatus: 'draft' | 'unpaid' | 'paid';
  payrollRecordId?: string | null;
  acknowledgedAt?: string | null;
}

export default function PayslipsPage() {
  const { isRtl } = useLanguage();
  const supabase = createClient();
  const { settings: globalSettings, isFeatureEnabled } = useTenantSettings();

  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [employees, setEmployees] = useState<UserProfile[]>([]);
  const [selectedEmpId, setSelectedEmpId] = useState<string>('');
  const [selectedMonth, setSelectedMonth] = useState<string>(
    getCairoDateString().substring(0, 7) // 'YYYY-MM'
  );
  const [payslip, setPayslip] = useState<PayslipSummary | null>(null);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [payslipPending, setPayslipPending] = useState(false);
  const [acknowledging, setAcknowledging] = useState(false);

  // Load User & Tenant Employees
  useEffect(() => {
    async function init() {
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
      setCurrentUser(profile as UserProfile);

      if (profile.role === 'super_admin') {
        const { data: emps } = await supabase
          .from('users')
          .select('*, department:departments(*), shift:shifts(*)')
          .eq('tenant_id', profile.tenant_id)
          .order('full_name');

        if (emps) {
          setEmployees(emps as UserProfile[]);
          setSelectedEmpId(authUser.id); // Default to current user
        }
      } else if (profile.role === 'manager') {
        // Managers can only view their own payslip and their direct reports
        // (`users.manager_id = auth.uid()`), matching `sales_logs` RLS visibility.
        const { data: emps } = await supabase
          .from('users')
          .select('*, department:departments(*), shift:shifts(*)')
          .eq('tenant_id', profile.tenant_id)
          .or(`id.eq.${authUser.id},manager_id.eq.${authUser.id}`)
          .order('full_name');

        if (emps && emps.length > 0) {
          setEmployees(emps as UserProfile[]);
          setSelectedEmpId(authUser.id);
        } else {
          setEmployees([profile as UserProfile]);
          setSelectedEmpId(authUser.id);
        }
      } else {
        // Regular employee is locked to their own ID
        setSelectedEmpId(authUser.id);
        setEmployees([profile as UserProfile]);
      }
      setLoading(false);
    }
    init();
  }, [supabase]);

  // Re-compile payslip whenever selectedEmpId or selectedMonth changes
  useEffect(() => {
    if (!selectedEmpId || !selectedMonth || !currentUser?.tenant_id) return;

    async function compile() {
      setLoading(true);
      setPayslipPending(false);
      try {
        const emp =
          employees.find((e) => e.id === selectedEmpId) ||
          (selectedEmpId === currentUser?.id ? currentUser : null);
        if (!emp) return;

        setCompileError(null);
        setPayslipPending(false);
        const tenantId = currentUser!.tenant_id;
        if (!tenantId) {
          throw new Error(
            isRtl ? 'لم يتم العثور على معرّف الشركة للحساب الحالي.' : 'No company assigned to current user.'
          );
        }

        const { data: tenantSettings, error: settingsErr } = await supabase
          .from('tenant_settings')
          .select('*')
          .eq('tenant_id', tenantId)
          .maybeSingle();
        assertNoPayrollQueryError(settingsErr, 'company settings', 'إعدادات الشركة', isRtl);

        const settings: TenantSettings | null =
          (tenantSettings as TenantSettings) || globalSettings;

        const cycleCutoff = Number(settings?.payroll_cycle_start_day ?? 1);
        const cycleInfo = getPayrollCycleForMonth(selectedMonth, cycleCutoff);
        const cyclePeriod = `${formatDate(cycleInfo.startStr)} - ${formatDate(cycleInfo.endStr)}`;

        const { data: savedRecord, error: savedErr } = await supabase
          .from('payroll_records')
          .select('*')
          .eq('tenant_id', tenantId)
          .eq('user_id', emp.id)
          .eq('month', selectedMonth)
          .maybeSingle();
        assertNoPayrollQueryError(savedErr, 'saved payroll voucher', 'قسيمة الراتب المحفوظة', isRtl);

        const releaseStatus: PayslipSummary['releaseStatus'] = !savedRecord
          ? 'draft'
          : savedRecord.payment_status === 'paid'
            ? 'paid'
            : 'unpaid';
        const isPaid = releaseStatus === 'paid';
        const canPreviewUnreleased = currentUser?.role === 'super_admin';

        if (!isPaid && !canPreviewUnreleased) {
          setPayslip(null);
          setPayslipPending(true);
          setLoading(false);
          return;
        }
        setPayslipPending(false);

        if (savedRecord?.details && typeof savedRecord.details === 'object') {
          const d = savedRecord.details as Partial<PayslipSummary> & {
            commissionPaid?: number;
            commission?: number;
          };
          setPayslip({
            employee: emp,
            month: selectedMonth,
            cyclePeriod,
            referenceNumber: `PAY-${selectedMonth.replace('-', '')}-${emp.id.substring(0, 6).toUpperCase()}`,
            issueDate: savedRecord.paid_at
              ? formatUiDate(savedRecord.paid_at, isRtl, {
                  year: 'numeric',
                  month: 'long',
                  day: 'numeric',
                })
              : formatUiDate(new Date(), isRtl, {
                  year: 'numeric',
                  month: 'long',
                  day: 'numeric',
                }),
            basicSalary: d.basicSalary ?? Number(savedRecord.basic_salary),
            isProrated: d.isProrated,
            proratedDays: d.proratedDays,
            commissions: d.commissionPaid ?? d.commission ?? Number(savedRecord.commission_paid || 0),
            bonuses: d.bonuses ?? 0,
            overtime: d.overtime ?? 0,
            nightShiftAllowance: d.nightShiftAllowance ?? 0,
            grossEarnings: d.grossEarnings ?? Number(savedRecord.gross_earnings),
            advances: d.advances ?? 0,
            penalties: d.penalties ?? 0,
            latenessDeductions: d.latenessDeductions ?? 0,
            lateDaysCount: d.lateDaysCount ?? 0,
            totalLateMinutes: d.totalLateMinutes ?? 0,
            lateDetailsList: d.lateDetailsList ?? [],
            absenceDeductions: d.absenceDeductions ?? 0,
            absentDaysCount: d.absentDaysCount ?? 0,
            absentDatesList: d.absentDatesList ?? [],
            incomeTax: d.incomeTax ?? 0,
            socialInsurance: d.socialInsurance ?? 0,
            healthInsurance: d.healthInsurance ?? 0,
            totalDeductions: d.totalDeductions ?? Number(savedRecord.total_deductions),
            netPay: d.netPay ?? Number(savedRecord.net_salary),
            releaseStatus,
            payrollRecordId: savedRecord.id,
            acknowledgedAt: savedRecord.acknowledged_at || null,
          });
          setLoading(false);
          return;
        }

        const compiled = await compileEmployeePayrollFromDb(supabase, {
          emp,
          tenantId,
          selectedMonth,
          settings,
          isRtl,
        });

        const refNum = `PAY-${selectedMonth.replace('-', '')}-${emp.id.substring(0, 6).toUpperCase()}`;

        setPayslip({
          employee: emp,
          month: selectedMonth,
          cyclePeriod,
          referenceNumber: refNum,
          issueDate: formatUiDate(new Date(), isRtl, {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
          }),
          basicSalary: compiled.basicSalary,
          isProrated: compiled.isProrated,
          proratedDays: compiled.proratedDays,
          commissions: compiled.commissionPaid,
          bonuses: compiled.bonuses,
          overtime: compiled.overtime,
          nightShiftAllowance: compiled.nightShiftAllowance,
          grossEarnings: compiled.grossEarnings,
          advances: compiled.advances,
          penalties: compiled.penalties,
          latenessDeductions: compiled.latenessDeductions,
          lateDaysCount: compiled.lateDaysCount,
          totalLateMinutes: compiled.totalLateMinutes,
          lateDetailsList: compiled.lateDetailsList,
          absenceDeductions: compiled.absenceDeductions,
          absentDaysCount: compiled.absentDaysCount,
          absentDatesList: compiled.absentDatesList,
          incomeTax: compiled.incomeTax,
          socialInsurance: compiled.socialInsurance,
          healthInsurance: compiled.healthInsurance,
          totalDeductions: compiled.totalDeductions,
          netPay: compiled.netPay,
          releaseStatus,
          payrollRecordId: savedRecord?.id || null,
          acknowledgedAt: savedRecord?.acknowledged_at || null,
        });
      } catch (err) {
        console.error('Payslip compile error:', err);
        setPayslip(null);
        setPayslipPending(false);
        setCompileError(
          err instanceof Error
            ? err.message
            : isRtl
              ? 'حدث خطأ أثناء تجميع بيانات قسيمة الراتب. يرجى إعادة المحاولة.'
              : 'Failed to load payroll inputs for this payslip. Please try again.'
        );
      } finally {
        setLoading(false);
      }
    }

    compile();
  }, [selectedEmpId, selectedMonth, currentUser, employees, globalSettings, isRtl, supabase]);

  const handlePrint = () => {
    window.print();
  };

  const handleAcknowledgePayslip = async () => {
    if (!payslip?.payrollRecordId) return;
    setAcknowledging(true);
    setCompileError(null);
    try {
      const { data, error } = await supabase.rpc('acknowledge_my_payslip', {
        p_payroll_record_id: payslip.payrollRecordId,
      });
      if (error) throw error;
      setPayslip({
        ...payslip,
        acknowledgedAt: typeof data === 'string' ? data : new Date().toISOString(),
      });
    } catch (err: unknown) {
      setCompileError(
        err instanceof Error
          ? err.message
          : isRtl
            ? 'تعذر تأكيد استلام الراتب.'
            : 'Could not acknowledge this payslip.'
      );
    } finally {
      setAcknowledging(false);
    }
  };

  const isPrivileged = currentUser?.role === 'super_admin' || currentUser?.role === 'manager';

  // Month selector options for last 12 months
  const monthOptions = Array.from({ length: 12 }, (_, i) => {
    const cairo = getCairoDateParts();
    const monthIndex = cairo.month - 1 - i;
    const year = cairo.year + Math.floor(monthIndex / 12);
    const month = ((monthIndex % 12) + 12) % 12;
    const val = `${year}-${String(month + 1).padStart(2, '0')}`;
    const label = formatUiDate(new Date(Date.UTC(year, month, 15)), isRtl, {
      month: 'long',
      year: 'numeric',
    });
    return { val, label };
  });

  return (
    <AppLayout user={currentUser}>
      <div className="min-h-screen bg-(--bg) text-slate-900 dark:text-slate-100 flex flex-col font-sans">
        <div className="print:hidden">
          <Navbar user={currentUser} />
        </div>

        <main className="flex-1 max-w-5xl w-full mx-auto px-4 lg:px-8 py-6 space-y-6">
          {/* Header & Controls Toolbar */}
          <div className="print:hidden flex flex-col md:flex-row md:items-center justify-between gap-4 cleariq-card p-5">
            <div>
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center">
                  <Receipt className="w-5 h-5" />
                </div>
                <div>
                  <h1 className="text-lg font-extrabold text-slate-950 dark:text-white leading-tight">
                    {isRtl ? 'قسيمة الراتب الرسمية المعتمدة' : 'Official Generated Payslip'}
                  </h1>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {isRtl
                      ? 'مفردات ومسيرات الرواتب الشهرية الرسمية مع الحساب التلقائي للبدلات والاستقطاعات'
                      : 'Certified digital payroll voucher and itemized earnings/deductions summary'}
                  </p>
                </div>
              </div>
            </div>

            {/* Filter Dropdowns & Print Actions */}
            <div className="flex flex-wrap items-center gap-2.5">
              {/* Employee Picker for Admin / Manager */}
              {isPrivileged && employees.length > 1 && (
                <div className="relative min-w-[200px]">
                  <select
                    value={selectedEmpId}
                    onChange={(e) => setSelectedEmpId(e.target.value)}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs rounded-xl px-3 py-2 font-bold focus:outline-none focus:border-emerald-500 cursor-pointer shadow-2xs"
                  >
                    {employees.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.full_name} ({emp.job_title || emp.role})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Month Picker */}
              <div className="relative min-w-[160px]">
                <select
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs rounded-xl px-3 py-2 font-bold focus:outline-none focus:border-emerald-500 cursor-pointer shadow-2xs"
                >
                  {monthOptions.map((m) => (
                    <option key={m.val} value={m.val}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Print / Download Button */}
              {payslip && !payslipPending && (
                <button
                  type="button"
                  onClick={handlePrint}
                  className="gradient-btn px-4 py-2 rounded-xl text-xs font-bold text-white shadow-xs flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all"
                >
                  <Printer className="w-4 h-4" />
                  <span>{isRtl ? 'طباعة / حفظ PDF' : 'Print / Save PDF'}</span>
                </button>
              )}
            </div>
          </div>

          {/* ═══════════════════════════════════════════════════════════════ */}
          {/* DIGITAL OFFICIAL PAYSLIP VOUCHER CARD (PRINT READY)             */}
          {/* ═══════════════════════════════════════════════════════════════ */}
          {compileError && (
            <div className="print:hidden p-4 rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-300 text-xs font-bold flex items-center gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400" />
              <span>{compileError}</span>
            </div>
          )}

          {loading ? (
            <div className="cleariq-card p-12 text-center text-slate-400 font-bold animate-pulse">
              {isRtl ? 'جاري تجميع وتدقيق قسيمة الراتب...' : 'Compiling official payslip data...'}
            </div>
          ) : payslipPending ? (
            <div className="cleariq-card p-12 text-center space-y-3">
              <Clock className="w-8 h-8 mx-auto text-amber-500" />
              <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                {isRtl
                  ? 'كشف الراتب لهذا الشهر قيد الإعداد ولم يتم اعتماده وصرفه بعد'
                  : 'Payslip for this month is still being prepared and has not been finalized and paid yet'}
              </p>
            </div>
          ) : payslip ? (
            <div
              id="printable-payslip"
              className="cleariq-card p-6 sm:p-10 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-lg space-y-8 bg-white dark:bg-slate-900 print:shadow-none print:border-none print:p-0 print:m-0 relative overflow-hidden"
            >
              {payslip.releaseStatus !== 'paid' && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-10">
                  <span className="rotate-[-18deg] text-4xl sm:text-6xl font-black tracking-widest text-amber-500/20 dark:text-amber-400/20 uppercase">
                    {payslip.releaseStatus === 'draft'
                      ? isRtl
                        ? 'مسودة — غير معتمد'
                        : 'DRAFT — NOT APPROVED'
                      : isRtl
                        ? 'محفوظ — غير مدفوع'
                        : 'SAVED — UNPAID'}
                  </span>
                </div>
              )}
              {/* 1. Header Banner */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-6 border-b border-slate-200 dark:border-slate-800 gap-4">
                <div className="flex items-center gap-3">
                  <HumAiLogo variant="horizontal" size="md" />
                  <div>
                    <h2 className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">
                      {isRtl ? 'مسير الرواتب المعتمد' : 'Certified Payroll Voucher'}
                    </h2>
                    <span className="text-[10px] text-slate-400 font-mono">
                      Ref: {payslip.referenceNumber}
                    </span>
                  </div>
                </div>

                <div className="text-start sm:text-end space-y-0.5">
                  <span
                    className={`inline-block px-3 py-1 rounded-full text-xs font-extrabold border ${
                      payslip.releaseStatus === 'paid'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-400 dark:border-emerald-800'
                        : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800'
                    }`}
                  >
                    {payslip.releaseStatus === 'paid'
                      ? isRtl
                        ? 'تم الاعتماد المالي'
                        : 'FINANCIALLY APPROVED'
                      : payslip.releaseStatus === 'draft'
                        ? isRtl
                          ? 'مسودة — غير معتمد'
                          : 'Draft — not approved'
                        : isRtl
                          ? 'محفوظ — غير مدفوع'
                          : 'Saved — unpaid'}
                  </span>
                  <p className="text-xs font-bold text-slate-900 dark:text-slate-100">
                    {isRtl ? 'تاريخ الإصدار: ' : 'Issue Date: '}
                    <span className="font-sans font-medium">{payslip.issueDate}</span>
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {isRtl ? 'دورة الراتب: ' : 'Cycle Period: '}
                    <span className="font-sans">{payslip.cyclePeriod}</span>
                  </p>
                </div>
              </div>

              {/* 2. Employee Profile Matrix */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs">
                <div className="space-y-0.5">
                  <span className="text-[10px] uppercase font-bold text-slate-400">
                    {isRtl ? 'اسم الموظف' : 'Employee Name'}
                  </span>
                  <p className="font-extrabold text-slate-950 dark:text-white text-sm">
                    {payslip.employee.full_name_ar || payslip.employee.full_name}
                  </p>
                  {payslip.employee.full_name_en && (
                    <p className="text-[10px] text-slate-500 font-sans">
                      {payslip.employee.full_name_en}
                    </p>
                  )}
                </div>

                <div className="space-y-0.5">
                  <span className="text-[10px] uppercase font-bold text-slate-400">
                    {isRtl ? 'المسمى والقسم' : 'Job Title & Dept'}
                  </span>
                  <p className="font-bold text-slate-900 dark:text-slate-100">
                    {payslip.employee.job_title || 'Employee'}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {payslip.employee.department?.name || 'Operations'}
                  </p>
                </div>

                <div className="space-y-0.5">
                  <span className="text-[10px] uppercase font-bold text-slate-400">
                    {isRtl ? 'الرقم القومي / الهوية' : 'National ID / Tax #'}
                  </span>
                  <p className="font-mono font-bold text-slate-900 dark:text-slate-100">
                    {payslip.employee.national_id || payslip.employee.id_number || 'N/A'}
                  </p>
                  <p className="text-[10px] text-slate-400">
                    {payslip.employee.mobile || 'No Phone Registered'}
                  </p>
                </div>

                <div className="space-y-0.5">
                  <span className="text-[10px] uppercase font-bold text-slate-400">
                    {isRtl ? 'طريقة تحويل الراتب' : 'Disbursement Channel'}
                  </span>
                  <p className="font-bold text-emerald-700 dark:text-emerald-400 uppercase">
                    {payslip.employee.payout_method || payslip.employee.payment_method || 'Cash / خزينة'}
                  </p>
                  {payslip.employee.payout_method === 'instapay' && payslip.employee.instapay_handle && (
                    <p className="text-[10px] font-mono text-slate-500">
                      {payslip.employee.instapay_handle}
                    </p>
                  )}
                  {payslip.employee.payout_method === 'bank_transfer' && payslip.employee.bank_account_number && (
                    <p className="text-[10px] font-mono text-slate-500 truncate">
                      {payslip.employee.bank_name || 'Bank'} - {payslip.employee.bank_account_number}
                    </p>
                  )}
                  {(payslip.employee.payout_method === 'e_wallet' || payslip.employee.payout_method === 'vodafone_cash') && payslip.employee.wallet_phone_number && (
                    <p className="text-[10px] font-mono text-slate-500">
                      {payslip.employee.wallet_phone_number}
                    </p>
                  )}
                </div>
              </div>

              {/* 3. Itemized Earnings vs Deductions Table */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* ── EARNINGS (الاستحقاقات) ── */}
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <div className="p-3.5 bg-emerald-50/80 dark:bg-emerald-950/40 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <span className="text-xs font-extrabold text-emerald-800 dark:text-emerald-300 uppercase tracking-wide flex items-center gap-1.5">
                      <TrendingUp className="w-4 h-4" />
                      {isRtl ? 'الاستحقاقات والبدلات' : 'Earnings & Allowances'}
                    </span>
                    <span className="text-[10px] text-emerald-700 font-bold">(+) EGP</span>
                  </div>

                  <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    <div className="flex justify-between p-3">
                      <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
                        <span>{isRtl ? 'الراتب الأساسي الثابت' : 'Basic Fixed Salary'}</span>
                        {payslip.isProrated && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                            {isRtl ? `معدل (${payslip.proratedDays} يوم)` : `Prorated (${payslip.proratedDays}d)`}
                          </span>
                        )}
                      </span>
                      <span className="font-extrabold font-sans text-slate-900 dark:text-white">
                        {formatUiNumber(payslip.basicSalary, isRtl)} EGP
                      </span>
                    </div>

                    <div className="flex justify-between p-3">
                      <span className="text-slate-600 dark:text-slate-400">
                        {isRtl ? 'عمولات المبيعات المعتمدة' : 'Approved Sales Commission'}
                      </span>
                      <span className="font-extrabold font-sans text-slate-900 dark:text-white">
                        {formatUiNumber(payslip.commissions, isRtl)} EGP
                      </span>
                    </div>

                    <div className="flex justify-between p-3">
                      <span className="text-slate-600 dark:text-slate-400">
                        {isRtl ? 'المكافآت والبدلات الإضافية' : 'Bonuses & Incentives'}
                      </span>
                      <span className="font-extrabold font-sans text-slate-900 dark:text-white">
                        {formatUiNumber(payslip.bonuses, isRtl)} EGP
                      </span>
                    </div>

                    {payslip.overtime > 0 && (
                      <div className="flex justify-between p-3">
                        <span className="text-slate-600 dark:text-slate-400">
                          {isRtl ? 'بدل ساعات العمل الإضافي' : 'Approved Overtime Pay'}
                        </span>
                        <span className="font-extrabold font-sans text-slate-900 dark:text-white">
                          {formatUiNumber(payslip.overtime, isRtl)} EGP
                        </span>
                      </div>
                    )}

                    {payslip.nightShiftAllowance > 0 && (
                      <div className="flex justify-between p-3">
                        <span className="text-slate-600 dark:text-slate-400">
                          {isRtl ? 'بدل الوردية الليلية' : 'Night Shift Allowance'}
                        </span>
                        <span className="font-extrabold font-sans text-purple-600 dark:text-purple-400">
                          +{formatUiNumber(payslip.nightShiftAllowance, isRtl)} EGP
                        </span>
                      </div>
                    )}

                    <div className="flex justify-between p-3 bg-emerald-50/40 dark:bg-emerald-950/20 font-extrabold">
                      <span className="text-emerald-900 dark:text-emerald-200">
                        {isRtl ? 'إجمالي الاستحقاقات (Gross)' : 'Total Gross Earnings'}
                      </span>
                      <span className="text-emerald-700 dark:text-emerald-300 font-sans text-sm">
                        {formatUiNumber(payslip.grossEarnings, isRtl)} EGP
                      </span>
                    </div>
                  </div>
                </div>

                {/* ── DEDUCTIONS (الاستقطاعات) ── */}
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <div className="p-3.5 bg-rose-50/80 dark:bg-rose-950/40 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <span className="text-xs font-extrabold text-rose-800 dark:text-rose-300 uppercase tracking-wide flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4" />
                      {isRtl ? 'الاستقطاعات والخصومات' : 'Deductions & Advances'}
                    </span>
                    <span className="text-[10px] text-rose-700 font-bold">(-) EGP</span>
                  </div>

                  <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    <div className="flex justify-between p-3">
                      <span className="text-slate-600 dark:text-slate-400">
                        {isRtl ? 'سلف الراتب المسحوبة' : 'Salary Advances Deducted'}
                      </span>
                      <span className="font-extrabold font-sans text-slate-900 dark:text-white">
                        {formatUiNumber(payslip.advances, isRtl)} EGP
                      </span>
                    </div>

                    <div className="flex justify-between p-3">
                      <span className="text-slate-600 dark:text-slate-400">
                        {isRtl ? 'الجزاءات والخصومات الإدارية' : 'Penalties & Disciplinary'}
                      </span>
                      <span className="font-extrabold font-sans text-slate-900 dark:text-white">
                        {formatUiNumber(payslip.penalties, isRtl)} EGP
                      </span>
                    </div>

                    {/* Absence Deductions */}
                    <div className="p-3 space-y-1">
                      <div className="flex justify-between">
                        <span className="text-slate-600 dark:text-slate-400">
                          {isRtl
                            ? `خصم أيام الغياب بدون إذن (${payslip.absentDaysCount || 0} يوم)`
                            : `Unexcused Absence (${payslip.absentDaysCount || 0} days)`}
                        </span>
                        <span className={`font-extrabold font-sans ${(payslip.absenceDeductions || 0) > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white'}`}>
                          {formatUiNumber(Math.round(payslip.absenceDeductions || 0), isRtl)} EGP
                        </span>
                      </div>
                      {payslip.absentDatesList && payslip.absentDatesList.length > 0 && (
                        <div className="p-1.5 rounded-lg bg-rose-50/80 dark:bg-rose-950/20 text-[10px] text-rose-700 dark:text-rose-300">
                          <span className="font-bold">{isRtl ? 'تواريخ الغياب: ' : 'Dates: '}</span>
                          <span className="font-mono">{payslip.absentDatesList.join(', ')}</span>
                        </div>
                      )}
                    </div>

                    {/* Lateness Deductions */}
                    <div className="p-3 space-y-1">
                      <div className="flex justify-between">
                        <span className="text-slate-600 dark:text-slate-400">
                          {isRtl
                            ? `خصومات التأخير وعجز الساعات (${payslip.lateDaysCount || 0} يوم / ${payslip.totalLateMinutes || 0} دقيقة)`
                            : `Lateness & Work Shortage (${payslip.lateDaysCount || 0} days / ${payslip.totalLateMinutes || 0}m)`}
                        </span>
                        <span className={`font-extrabold font-sans ${(payslip.latenessDeductions || 0) > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white'}`}>
                          {formatUiNumber(Math.round(payslip.latenessDeductions), isRtl)} EGP
                        </span>
                      </div>
                      {payslip.lateDetailsList && payslip.lateDetailsList.length > 0 && (
                        <div className="p-1.5 rounded-lg bg-amber-50/80 dark:bg-amber-950/20 text-[10px] text-amber-800 dark:text-amber-300 space-y-0.5">
                          {payslip.lateDetailsList.map((item, idx) => (
                            <div key={idx} className="flex justify-between font-mono">
                              <span>{item.date} ({item.delayMins} min)</span>
                              <span>-{item.deduction} EGP</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {payslip.incomeTax > 0 && (
                      <div className="flex justify-between p-3">
                        <span className="text-slate-600 dark:text-slate-400">
                          {isRtl ? 'ضريبة كسب العمل' : 'Income Tax'}
                        </span>
                        <span className="font-extrabold font-sans text-rose-600 dark:text-rose-400">
                          {formatUiNumber(payslip.incomeTax, isRtl)} EGP
                        </span>
                      </div>
                    )}

                    {payslip.socialInsurance > 0 && (
                      <div className="flex justify-between p-3">
                        <span className="text-slate-600 dark:text-slate-400">
                          {isRtl ? 'حصة التأمينات الاجتماعية' : 'Social Insurance'}
                        </span>
                        <span className="font-extrabold font-sans text-slate-900 dark:text-white">
                          {formatUiNumber(payslip.socialInsurance, isRtl)} EGP
                        </span>
                      </div>
                    )}

                    {payslip.healthInsurance > 0 && (
                      <div className="flex justify-between p-3">
                        <span className="text-slate-600 dark:text-slate-400">
                          {isRtl ? 'التأمين الطبي الخاص' : 'Health Insurance'}
                        </span>
                        <span className="font-extrabold font-sans text-slate-900 dark:text-white">
                          {formatUiNumber(payslip.healthInsurance, isRtl)} EGP
                        </span>
                      </div>
                    )}

                    <div className="flex justify-between p-3 bg-rose-50/40 dark:bg-rose-950/20 font-extrabold">
                      <span className="text-rose-900 dark:text-rose-200">
                        {isRtl ? 'إجمالي الاستقطاعات' : 'Total Deductions'}
                      </span>
                      <span className="text-rose-700 dark:text-rose-300 font-sans text-sm">
                        {formatUiNumber(payslip.totalDeductions, isRtl)} EGP
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* 4. Grand Net Payable Banner */}
              <div className="p-6 rounded-3xl bg-emerald-500/10 dark:bg-emerald-500/15 border-2 border-emerald-500/30 flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="space-y-1 text-center sm:text-start">
                  <span className="text-xs uppercase font-extrabold tracking-widest text-emerald-800 dark:text-emerald-300">
                    {payslip.releaseStatus === 'paid'
                      ? isRtl
                        ? 'صافي الراتب المستحق للصرف'
                        : 'TOTAL NET SALARY PAYABLE'
                      : isRtl
                        ? 'صافي الراتب المحسوب (معاينة)'
                        : 'CALCULATED NET SALARY (PREVIEW)'}
                  </span>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {payslip.releaseStatus === 'paid'
                      ? isRtl
                        ? 'تم تحويل الصافي إلى قناة الصرف المحددة بعد مطابقة ساعات العمل وسجلات المبيعات'
                        : 'Calculated and audited against verified biometric logs, sales logs, and policies.'
                      : isRtl
                        ? 'هذه معاينة داخلية ولم يتم اعتماد الصرف بعد.'
                        : 'Internal preview only. This voucher has not been finalized and paid yet.'}
                  </p>
                </div>

                <div className="text-center sm:text-end">
                  <div className="text-3xl sm:text-4xl font-black text-emerald-600 dark:text-emerald-400 font-sans tracking-tight">
                    {formatUiNumber(Math.round(payslip.netPay), isRtl)}{' '}
                    <span className="text-base font-bold">EGP</span>
                  </div>
                </div>
              </div>

              {/* 5. Authorization & Verification Signatures */}
              <div className="pt-8 border-t border-slate-200 dark:border-slate-800 grid grid-cols-3 gap-6 text-center text-xs">
                <div className="space-y-8">
                  <span className="font-bold text-slate-500 block">
                    {isRtl ? 'إعداد الموارد البشرية' : 'Prepared By HR'}
                  </span>
                  <div className="border-b border-dashed border-slate-300 dark:border-slate-700 w-32 mx-auto" />
                  <span className="text-[10px] text-slate-400 block">HumAi HR System</span>
                </div>

                <div className="space-y-8">
                  <span className="font-bold text-slate-500 block">
                    {isRtl ? 'اعتماد الإدارة المالية' : 'Financial Approval'}
                  </span>
                  <div className="border-b border-dashed border-slate-300 dark:border-slate-700 w-32 mx-auto" />
                  {payslip.releaseStatus === 'paid' ? (
                    <>
                      <span className="text-[10px] text-emerald-600 font-bold block">
                        ✓ Verified & Closed
                      </span>
                      <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-bold block">
                        {isRtl ? 'تم الاعتماد والصرف' : 'Approved and paid'}
                      </span>
                    </>
                  ) : (
                    <span className="text-[10px] text-amber-700 dark:text-amber-400 font-bold block">
                      {payslip.releaseStatus === 'draft'
                        ? isRtl
                          ? 'مسودة — غير معتمد'
                          : 'Draft — not approved'
                        : isRtl
                          ? 'محفوظ — غير مدفوع'
                          : 'Saved — unpaid'}
                    </span>
                  )}
                </div>

                <div className="space-y-3">
                  <span className="font-bold text-slate-500 block">
                    {isRtl ? 'توقيع واستلام الموظف' : 'Employee Acknowledgment'}
                  </span>
                  <div className="border-b border-dashed border-slate-300 dark:border-slate-700 w-32 mx-auto" />
                  {payslip.acknowledgedAt ? (
                    <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-bold block">
                      {isRtl
                        ? `تم الإقرار بالاستلام ${formatUiDateTime(payslip.acknowledgedAt, true)}`
                        : `Acknowledged on ${formatUiDateTime(payslip.acknowledgedAt, false)}`}
                    </span>
                  ) : payslip.releaseStatus === 'paid' &&
                    currentUser?.id === payslip.employee.id &&
                    payslip.payrollRecordId ? (
                    <button
                      type="button"
                      onClick={handleAcknowledgePayslip}
                      disabled={acknowledging}
                      className="print:hidden mt-2 px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-bold disabled:opacity-50"
                    >
                      {acknowledging
                        ? isRtl
                          ? 'جاري التأكيد...'
                          : 'Confirming...'
                        : isRtl
                          ? 'تأكيد استلام الراتب'
                          : 'Confirm Receipt'}
                    </button>
                  ) : (
                    <span className="text-[10px] text-slate-400 block">
                      {payslip.releaseStatus === 'paid'
                        ? isRtl
                          ? 'بانتظار إقرار الموظف'
                          : 'Awaiting employee acknowledgment'
                        : ''}
                    </span>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="cleariq-card p-12 text-center text-slate-400">
              {isRtl ? 'لا توجد بيانات قسيمة لهذا الشهر' : 'No payslip records available for this cycle.'}
            </div>
          )}
        </main>
      </div>
    </AppLayout>
  );
}
