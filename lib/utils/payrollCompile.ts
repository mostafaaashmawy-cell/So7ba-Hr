import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  ShiftAssignmentRecord,
  ShiftRecord,
  TenantSettings,
  UserProfile,
} from '../types/database';
import { indexAssignments } from './effectiveShift.ts';
import { assertNoPayrollQueryError, fetchApprovedLeaveDates } from './payrollLeaves.ts';
import {
  computeEmployeePayroll,
  previousPayrollMonth,
  resolvePayrollCycle,
  type PayrollEngineResult,
} from './payrollEngine.ts';
import { indexShifts } from './payrollShiftCalc.ts';

export async function compileEmployeePayrollFromDb(
  supabase: SupabaseClient,
  params: {
    emp: UserProfile;
    tenantId: string;
    selectedMonth: string;
    settings: TenantSettings | null;
    isRtl: boolean;
    todayCairoStr?: string;
    shiftsById?: Map<string, ShiftRecord>;
  }
): Promise<PayrollEngineResult> {
  const { emp, tenantId, selectedMonth, settings, isRtl } = params;
  const { startStr, endStr } = resolvePayrollCycle(selectedMonth, settings);
  const todayCairoStr =
    params.todayCairoStr || new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });

  let shiftsById = params.shiftsById;
  if (!shiftsById) {
    const { data: shiftRows, error: shiftsErr } = await supabase
      .from('shifts')
      .select('*')
      .eq('tenant_id', tenantId);
    assertNoPayrollQueryError(shiftsErr, 'shift schedules', 'جداول الورديات', isRtl);
    shiftsById = indexShifts((shiftRows || []) as ShiftRecord[]);
  }

  const { data: assignmentRows, error: assignmentErr } = await supabase
    .from('shift_assignments')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('user_id', emp.id)
    .gte('assignment_date', startStr)
    .lte('assignment_date', endStr);
  assertNoPayrollQueryError(assignmentErr, 'shift assignments', 'تعيينات الورديات اليومية', isRtl);
  const assignments = indexAssignments((assignmentRows || []) as ShiftAssignmentRecord[]);

  const { data: existingRecord, error: existingErr } = await supabase
    .from('payroll_records')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('user_id', emp.id)
    .eq('month', selectedMonth)
    .maybeSingle();
  assertNoPayrollQueryError(existingErr, 'saved payroll record', 'مسير الراتب المحفوظ', isRtl);

  const prevMonthStr = previousPayrollMonth(selectedMonth);
  const { data: prevRecord, error: prevErr } = await supabase
    .from('payroll_records')
    .select('commission_deferred')
    .eq('tenant_id', tenantId)
    .eq('user_id', emp.id)
    .eq('month', prevMonthStr)
    .maybeSingle();
  assertNoPayrollQueryError(prevErr, 'previous month commission', 'عمولات الشهر السابق المؤجلة', isRtl);

  let salesAmounts: number[] = [];
  if (settings?.enable_commissions !== false) {
    const { data: sales, error: salesErr } = await supabase
      .from('sales_logs')
      .select('amount')
      .eq('tenant_id', tenantId)
      .eq('user_id', emp.id)
      .eq('status', 'approved')
      .gte('date', startStr)
      .lte('date', endStr);
    assertNoPayrollQueryError(salesErr, 'sales commissions', 'سجل المبيعات والعمولات', isRtl);
    salesAmounts = (sales || []).map((row) => Number(row.amount ?? 0));
  }

  const { data: userAdj, error: adjErr } = await supabase
    .from('financial_adjustments')
    .select('amount, type, status')
    .eq('tenant_id', tenantId)
    .eq('user_id', emp.id)
    .eq('status', 'approved')
    .gte('month', startStr)
    .lte('month', endStr);
  assertNoPayrollQueryError(adjErr, 'financial adjustments', 'المكافآت والجزاءات المالية', isRtl);

  let advanceAmounts: number[] = [];
  if (settings?.enable_advances !== false) {
    const { data: userAdv, error: advErr } = await supabase
      .from('advances')
      .select('amount')
      .eq('tenant_id', tenantId)
      .eq('user_id', emp.id)
      .eq('month', startStr)
      .eq('status', 'approved');
    assertNoPayrollQueryError(advErr, 'salary advances', 'السلف المعتمدة', isRtl);
    advanceAmounts = (userAdv || []).map((row) => Number(row.amount ?? 0));
  }

  const { data: checkins, error: attErr } = await supabase
    .from('attendance')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('user_id', emp.id)
    .gte('date', startStr)
    .lte('date', endStr);
  assertNoPayrollQueryError(attErr, 'attendance records', 'سجلات الحضور والانصراف', isRtl);

  const { paidExcusedDates } = await fetchApprovedLeaveDates(supabase, {
    tenantId,
    userId: emp.id,
    startStr,
    endStr,
    isRtl,
  });

  return computeEmployeePayroll({
    emp,
    selectedMonth,
    settings,
    todayCairoStr,
    salesAmounts,
    adjustments: userAdj || [],
    advanceAmounts,
    checkins,
    paidExcusedDates,
    carriedDeferredCommission: Number(prevRecord?.commission_deferred || 0),
    existingRecord,
    assignments,
    shiftsById,
  });
}

export async function compileTenantPayrollFromDb(
  supabase: SupabaseClient,
  params: {
    employees: UserProfile[];
    tenantId: string;
    selectedMonth: string;
    settings: TenantSettings | null;
    isRtl: boolean;
  }
): Promise<PayrollEngineResult[]> {
  const { startStr, endStr } = resolvePayrollCycle(params.selectedMonth, params.settings);
  const { data: shiftRows, error: shiftsErr } = await supabase
    .from('shifts')
    .select('*')
    .eq('tenant_id', params.tenantId);
  assertNoPayrollQueryError(shiftsErr, 'shift schedules', 'جداول الورديات', params.isRtl);
  const shiftsById = indexShifts((shiftRows || []) as ShiftRecord[]);
  const todayCairoStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });

  const activeEmployees = params.employees.filter((emp) => {
    if (emp.hire_date && emp.hire_date > endStr) return false;
    if (emp.contract_end_date && emp.contract_end_date < startStr) return false;
    return true;
  });

  const results: PayrollEngineResult[] = [];
  for (const emp of activeEmployees) {
    const compiled = await compileEmployeePayrollFromDb(supabase, {
      emp,
      tenantId: params.tenantId,
      selectedMonth: params.selectedMonth,
      settings: params.settings,
      isRtl: params.isRtl,
      todayCairoStr,
      shiftsById,
    });
    results.push(compiled);
  }
  return results;
}
