'use client';

import React, { useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import type { TenantSettings, UserProfile } from '@/lib/types/database';
import { compileTenantPayrollFromDb } from '@/lib/utils/payrollCompile';
import {
  resolveBankExportDetails,
  type PayrollEngineResult,
} from '@/lib/utils/payrollEngine';
import { exportToCSV } from '@/lib/utils/csvExport';
import { logAuditAction } from '@/lib/utils/auditLogger';
import { AlertCircle, CheckCircle2, Download, RefreshCw } from 'lucide-react';
import { formatUiNumber } from '@/lib/utils/dateUtils';

interface BulkPayrollRunProps {
  tenantId: string;
  actorId: string;
  employees: UserProfile[];
  selectedMonth: string;
  onMonthChange: (month: string) => void;
  settings: TenantSettings | null;
  isRtl: boolean;
}

type RowStatus = 'draft' | 'unpaid' | 'paid';

interface BulkRow extends PayrollEngineResult {
  rowStatus: RowStatus;
  existingPaid: boolean;
}

function statusLabel(status: RowStatus, isRtl: boolean): string {
  if (status === 'paid') return isRtl ? 'مدفوع' : 'Paid';
  if (status === 'unpaid') return isRtl ? 'غير مدفوع' : 'Unpaid';
  return isRtl ? 'مسودة' : 'Draft';
}

export default function BulkPayrollRun({
  tenantId,
  actorId,
  employees,
  selectedMonth,
  onMonthChange,
  settings,
  isRtl,
}: BulkPayrollRunProps) {
  const supabase = createClient();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rows, setRows] = useState<BulkRow[]>([]);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [confirmAction, setConfirmAction] = useState<'unpaid' | 'paid' | null>(null);

  const totals = useMemo(() => {
    return rows.reduce(
      (acc, row) => {
        acc.basic += row.basicSalary;
        acc.allowances += row.bonuses + row.overtime + row.nightShiftAllowance + row.commissionPaid;
        acc.adjustments += row.bonuses - row.penalties;
        acc.deductions += row.latenessDeductions + row.absenceDeductions;
        acc.advances += row.advances;
        acc.net += row.netPay;
        return acc;
      },
      { basic: 0, allowances: 0, adjustments: 0, deductions: 0, advances: 0, net: 0 }
    );
  }, [rows]);

  const runBulk = async () => {
    setLoading(true);
    setMsg(null);
    try {
      const compiled = await compileTenantPayrollFromDb(supabase, {
        employees,
        tenantId,
        selectedMonth,
        settings,
        isRtl,
      });

      const { data: saved, error } = await supabase
        .from('payroll_records')
        .select('user_id, payment_status')
        .eq('tenant_id', tenantId)
        .eq('month', selectedMonth);
      if (error) throw error;

      const savedMap = new Map((saved || []).map((row) => [row.user_id, row.payment_status]));
      setRows(
        compiled.map((row) => {
          const savedStatus = savedMap.get(row.employeeId);
          const rowStatus: RowStatus =
            savedStatus === 'paid' ? 'paid' : savedStatus === 'unpaid' ? 'unpaid' : 'draft';
          return {
            ...row,
            rowStatus,
            existingPaid: savedStatus === 'paid',
          };
        })
      );
    } catch (err: unknown) {
      setRows([]);
      setMsg({
        text: err instanceof Error ? err.message : isRtl ? 'تعذر تشغيل مسير الرواتب.' : 'Bulk payroll run failed.',
        error: true,
      });
    } finally {
      setLoading(false);
    }
  };

  const exportBankFile = () => {
    if (rows.length === 0) return;
    const empMap = new Map(employees.map((emp) => [emp.id, emp]));
    exportToCSV(
      rows.map((row) => {
        const emp = empMap.get(row.employeeId);
        const bank = emp ? resolveBankExportDetails(emp) : { payoutMethod: '', bankName: '', accountOrWallet: '' };
        return {
          employee_name: row.employeeName,
          payout_method: bank.payoutMethod,
          bank_name: bank.bankName,
          account_or_wallet: bank.accountOrWallet,
          net_pay: row.netPay,
          month: selectedMonth,
          reference: `PAY-${selectedMonth.replace('-', '')}-${row.employeeId.substring(0, 6).toUpperCase()}`,
        };
      }),
      `payroll-bank-export-${selectedMonth}`
    );
  };

  const persistRows = async (paymentStatus: 'unpaid' | 'paid') => {
    setSaving(true);
    setMsg(null);
    try {
      const writable = rows.filter((row) => !row.existingPaid);
      const skipped = rows.filter((row) => row.existingPaid);
      const nowIso = new Date().toISOString();

      for (const row of writable) {
        const payload = {
          tenant_id: tenantId,
          user_id: row.employeeId,
          month: selectedMonth,
          cycle_start_date: row.cycleStartDate,
          cycle_end_date: row.cycleEndDate,
          basic_salary: row.basicSalary,
          gross_earnings: row.grossEarnings,
          total_deductions: row.totalDeductions,
          net_salary: row.netPay,
          payment_status: paymentStatus,
          payment_method: row.paymentMethod,
          paid_at: paymentStatus === 'paid' ? nowIso : null,
          paid_by: paymentStatus === 'paid' ? actorId : null,
          commission_total: row.commissionTotal,
          commission_paid: row.commissionPaid,
          commission_deferred: row.commissionDeferred,
          details: row,
          updated_at: nowIso,
        };
        const { error } = await supabase
          .from('payroll_records')
          .upsert(payload, { onConflict: 'tenant_id,user_id,month' });
        if (error) throw error;
      }

      await logAuditAction(supabase, {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: paymentStatus === 'paid' ? 'BULK_MARK_PAYROLL_PAID' : 'BULK_SAVE_PAYROLL_UNPAID',
        entity_name: 'payroll_records',
        details: {
          month: selectedMonth,
          saved: writable.length,
          skipped_paid: skipped.length,
        },
      });

      setRows((prev) =>
        prev.map((row) =>
          row.existingPaid
            ? row
            : {
                ...row,
                rowStatus: paymentStatus,
                paymentStatus,
                existingPaid: paymentStatus === 'paid',
              }
        )
      );

      setMsg({
        text: isRtl
          ? `تم حفظ ${writable.length} مسير. تم تخطي ${skipped.length} سجل مدفوع مسبقاً حتى لا يتم استبداله.`
          : `Saved ${writable.length} payroll records. Skipped ${skipped.length} already-paid records to avoid accidental overwrite.`,
        error: false,
      });
    } catch (err: unknown) {
      setMsg({
        text: err instanceof Error ? err.message : isRtl ? 'تعذر حفظ مسير الرواتب.' : 'Failed to save bulk payroll.',
        error: true,
      });
    } finally {
      setSaving(false);
      setConfirmAction(null);
    }
  };

  return (
    <div className="cleariq-card p-6 cleariq-card-hover space-y-4 overflow-x-hidden">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div>
          <h2 className="text-base sm:text-lg font-extrabold text-slate-950 dark:text-white">
            {isRtl ? 'تشغيل رواتب الشهر للجميع' : 'Bulk Monthly Payroll Run'}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {isRtl
              ? 'نفس محرك الاحتساب المستخدم في مفردات الموظف الواحد وقسيمة الراتب.'
              : 'Uses the same shared payroll engine as the single-employee calculator and payslip generator.'}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">
              {isRtl ? 'شهر الاستحقاق' : 'Payroll Month'}
            </label>
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => onMonthChange(e.target.value)}
              className="bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold"
            />
          </div>
          <button
            type="button"
            onClick={runBulk}
            disabled={loading}
            className="gradient-btn px-4 py-2 rounded-xl text-xs font-bold text-white flex items-center gap-2 disabled:opacity-50"
          >
            {loading ? <RefreshCw className="w-4 h-4 animate-spin" /> : null}
            {isRtl ? 'تشغيل الاحتساب' : 'Run Calculation'}
          </button>
        </div>
      </div>

      {msg && (
        <div
          className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
            msg.error
              ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/30 dark:text-rose-300'
              : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-300'
          }`}
        >
          {msg.error ? <AlertCircle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
          <span>{msg.text}</span>
        </div>
      )}

      {rows.length > 0 && (
        <>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={exportBankFile}
              className="px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              {isRtl ? 'تصدير البنك / إنستاباي / فودافون كاش' : 'Bank / InstaPay / Vodafone Cash Export'}
            </button>
            <button
              type="button"
              onClick={() => setConfirmAction('unpaid')}
              className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-800 text-white"
            >
              {isRtl ? 'حفظ الكل كمسودة / غير مدفوع' : 'Save All (Unpaid)'}
            </button>
            <button
              type="button"
              onClick={() => setConfirmAction('paid')}
              className="px-3 py-2 rounded-xl text-xs font-bold bg-emerald-600 text-white"
            >
              {isRtl ? 'اعتماد وصرف للجميع' : 'Approve & Mark All Paid'}
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs min-w-[720px]">
              <thead className="bg-slate-100 dark:bg-slate-800/80 text-[10px] uppercase tracking-wider">
                <tr>
                  <th className="py-2.5 px-3">{isRtl ? 'الموظف' : 'Employee'}</th>
                  <th className="py-2.5 px-3">{isRtl ? 'الأساسي' : 'Basic'}</th>
                  <th className="py-2.5 px-3">{isRtl ? 'البدلات' : 'Allowances'}</th>
                  <th className="py-2.5 px-3">{isRtl ? 'التعديلات' : 'Adjustments'}</th>
                  <th className="py-2.5 px-3">{isRtl ? 'تأخير / غياب' : 'Lateness / Absence'}</th>
                  <th className="py-2.5 px-3">{isRtl ? 'السلف' : 'Advances'}</th>
                  <th className="py-2.5 px-3">{isRtl ? 'الصافي' : 'Net Pay'}</th>
                  <th className="py-2.5 px-3">{isRtl ? 'الحالة' : 'Status'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rows.map((row) => (
                  <tr key={row.employeeId}>
                    <td className="py-2.5 px-3 font-bold">{row.employeeName}</td>
                    <td className="py-2.5 px-3 font-sans">{formatUiNumber(row.basicSalary, isRtl)}</td>
                    <td className="py-2.5 px-3 font-sans">
                      {formatUiNumber(row.bonuses + row.overtime + row.nightShiftAllowance + row.commissionPaid, isRtl)}
                    </td>
                    <td className="py-2.5 px-3 font-sans">{formatUiNumber(row.bonuses - row.penalties, isRtl)}</td>
                    <td className="py-2.5 px-3 font-sans">
                      {formatUiNumber(row.latenessDeductions + row.absenceDeductions, isRtl)}
                    </td>
                    <td className="py-2.5 px-3 font-sans">{formatUiNumber(row.advances, isRtl)}</td>
                    <td className="py-2.5 px-3 font-sans font-extrabold">{formatUiNumber(row.netPay, isRtl)}</td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          row.rowStatus === 'paid'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : row.rowStatus === 'unpaid'
                              ? 'bg-amber-50 text-amber-700 border-amber-200'
                              : 'bg-slate-50 text-slate-600 border-slate-200'
                        }`}
                      >
                        {statusLabel(row.rowStatus, isRtl)}
                        {row.existingPaid ? (isRtl ? ' — لن يُستبدل' : ' — locked') : ''}
                      </span>
                    </td>
                  </tr>
                ))}
                <tr className="bg-slate-50 dark:bg-slate-800/50 font-extrabold">
                  <td className="py-2.5 px-3">{isRtl ? 'الإجمالي' : 'Totals'}</td>
                  <td className="py-2.5 px-3 font-sans">{formatUiNumber(totals.basic, isRtl)}</td>
                  <td className="py-2.5 px-3 font-sans">{formatUiNumber(totals.allowances, isRtl)}</td>
                  <td className="py-2.5 px-3 font-sans">{formatUiNumber(totals.adjustments, isRtl)}</td>
                  <td className="py-2.5 px-3 font-sans">{formatUiNumber(totals.deductions, isRtl)}</td>
                  <td className="py-2.5 px-3 font-sans">{formatUiNumber(totals.advances, isRtl)}</td>
                  <td className="py-2.5 px-3 font-sans">{formatUiNumber(totals.net, isRtl)}</td>
                  <td className="py-2.5 px-3">{rows.length}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}

      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl p-6 space-y-4 border border-slate-200 dark:border-slate-700">
            <h3 className="text-sm font-extrabold">
              {confirmAction === 'paid'
                ? isRtl
                  ? 'تأكيد اعتماد وصرف رواتب الشهر للجميع'
                  : 'Confirm approve and mark all as paid'
                : isRtl
                  ? 'تأكيد حفظ جميع المسيرات كغير مدفوعة'
                  : 'Confirm save all as unpaid'}
            </h3>
            <p className="text-xs text-slate-500">
              {isRtl
                ? 'السجلات المدفوعة مسبقاً لن يتم استبدالها. راجع الجدول قبل المتابعة.'
                : 'Already-paid records will be skipped and will not be overwritten. Review the table before continuing.'}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800"
              >
                {isRtl ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => persistRows(confirmAction)}
                className="px-3 py-2 rounded-xl text-xs font-bold bg-emerald-600 text-white disabled:opacity-50"
              >
                {saving ? (isRtl ? 'جاري الحفظ...' : 'Saving...') : isRtl ? 'تأكيد' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
