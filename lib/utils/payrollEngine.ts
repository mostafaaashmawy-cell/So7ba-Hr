import type { ShiftRecord, TenantSettings, UserProfile } from '../types/database';
import { getPayrollCycleForMonth } from './dateUtils.ts';
import {
  computePayrollAbsence,
  type PayrollAbsenceSummary,
} from './payrollLeaves.ts';
import {
  computePayrollLateness,
  computePayrollOvertimePay,
  resolveScheduleForEmployeeDate,
  type AttendancePunch,
  type LatenessDayDetail,
} from './payrollShiftCalc.ts';
import type { ShiftAssignmentLike } from './effectiveShift.ts';

export interface PayrollAdjustmentInput {
  amount?: number | null;
  type?: string | null;
  status?: string | null;
}

export interface PayrollEngineInput {
  emp: UserProfile;
  selectedMonth: string;
  settings: TenantSettings | null;
  todayCairoStr: string;
  salesAmounts: number[];
  adjustments: PayrollAdjustmentInput[];
  advanceAmounts: number[];
  checkins: AttendancePunch[] | null | undefined;
  paidExcusedDates: Set<string>;
  carriedDeferredCommission: number;
  existingRecord?: {
    commission_paid?: number | null;
    commission_deferred?: number | null;
    payment_status?: string | null;
    payment_method?: string | null;
    paid_at?: string | null;
    paid_by?: string | null;
  } | null;
  assignments: Map<string, ShiftAssignmentLike>;
  shiftsById: Map<string, ShiftRecord>;
}

export interface PayrollEngineResult {
  employeeId: string;
  employeeName: string;
  departmentName: string;
  jobTitle: string;
  basicSalary: number;
  isProrated: boolean;
  proratedDays: number;
  cycleStartDate: string;
  cycleEndDate: string;
  cycleStartDay: number;
  commissionRate: number;
  commission: number;
  carriedDeferredCommission: number;
  commissionTotal: number;
  commissionPaid: number;
  commissionDeferred: number;
  totalSales: number;
  bonuses: number;
  overtime: number;
  nightShiftAllowance: number;
  attendedWorkdays: number;
  penalties: number;
  advances: number;
  latenessDeductions: number;
  lateDaysCount: number;
  totalLateMinutes: number;
  lateDetailsList: LatenessDayDetail[];
  absenceDeductions: number;
  absentDaysCount: number;
  absentDatesList: string[];
  incomeTax: number;
  socialInsurance: number;
  healthInsurance: number;
  grossEarnings: number;
  totalDeductions: number;
  netPay: number;
  month: string;
  paymentStatus: string;
  paymentMethod: string;
  paidAt: string | null;
  paidBy: string | null;
  employeeAccountInfo: string | null;
}

export function resolvePayrollCycle(selectedMonth: string, settings: TenantSettings | null) {
  const cycleStartDay = Number(settings?.payroll_cycle_start_day || 1);
  const cycle = getPayrollCycleForMonth(selectedMonth, cycleStartDay);
  const [yNum, mNum] = selectedMonth.split('-').map(Number);
  const lastDay = new Date(yNum, mNum, 0).getDate();
  return { ...cycle, cycleStartDay, lastDay };
}

export function previousPayrollMonth(selectedMonth: string): string {
  const [yNum, mNum] = selectedMonth.split('-').map(Number);
  const prevMonthIndex = mNum - 2;
  const prevYear = prevMonthIndex < 0 ? yNum - 1 : yNum;
  const prevMonthNum = prevMonthIndex < 0 ? 12 : prevMonthIndex + 1;
  return `${prevYear}-${String(prevMonthNum).padStart(2, '0')}`;
}

export function resolveEmployeeAccountInfo(emp: UserProfile): string | null {
  if (emp.iban) return `IBAN: ${emp.iban}`;
  if (emp.bank_account_number) return `${emp.bank_name || 'Bank'}: ${emp.bank_account_number}`;
  if (emp.instapay_handle) return `InstaPay: ${emp.instapay_handle}`;
  if (emp.wallet_phone_number) return `Wallet: ${emp.wallet_phone_number}`;
  if (emp.fawry_mobile_number) return `Fawry: ${emp.fawry_mobile_number}`;
  return null;
}

export function resolveBankExportDetails(emp: UserProfile): {
  payoutMethod: string;
  bankName: string;
  accountOrWallet: string;
} {
  const payoutMethod = String(emp.payout_method || emp.payment_method || 'cash');
  const accountOrWallet =
    emp.iban ||
    emp.bank_account_number ||
    emp.instapay_handle ||
    emp.wallet_phone_number ||
    emp.fawry_mobile_number ||
    '';
  return {
    payoutMethod,
    bankName: emp.bank_name || '',
    accountOrWallet,
  };
}

export function countAttendedWorkdays(
  checkins: AttendancePunch[] | null | undefined,
  startStr: string,
  endStr: string
): { attendedDatesSet: Set<string>; attendedWorkdays: number } {
  const attendedDatesSet = new Set<string>();
  (checkins || []).forEach((punch) => {
    const dateIso = punch.date
      ? punch.date.slice(0, 10)
      : punch.check_in_time
        ? punch.check_in_time.slice(0, 10)
        : '';
    if (dateIso && dateIso >= startStr && dateIso <= endStr) {
      attendedDatesSet.add(dateIso);
    }
  });
  return { attendedDatesSet, attendedWorkdays: attendedDatesSet.size };
}

export function computeNightShiftAllowance(params: {
  configuredAmount: number;
  attendedWorkdays: number;
}): number {
  const amount = Math.round(Number(params.configuredAmount) || 0);
  if (amount <= 0) return 0;
  if (params.attendedWorkdays <= 0) return 0;
  return amount;
}

export function computeEmployeePayroll(input: PayrollEngineInput): PayrollEngineResult {
  const { emp, selectedMonth, settings, todayCairoStr } = input;
  const { startStr, endStr, cycleStartDay, lastDay } = resolvePayrollCycle(selectedMonth, settings);

  let totalSales = 0;
  let empCommissionRate = 0;
  let commission = 0;
  if (settings?.enable_commissions !== false) {
    totalSales = input.salesAmounts.reduce((acc, amount) => acc + Number(amount ?? 0), 0);
    empCommissionRate = Number(emp.commission_rate ?? 5);
    commission = totalSales * (empCommissionRate / 100);
  }

  let bonuses = 0;
  let penalties = 0;
  input.adjustments.forEach((adjustment) => {
    if (adjustment.status && adjustment.status !== 'approved') return;
    if (adjustment.type === 'bonus' || adjustment.type === 'holiday_comp') {
      bonuses += Number(adjustment.amount ?? 0);
    }
    if (adjustment.type === 'deduction' || adjustment.type === 'penalty') {
      penalties += Number(adjustment.amount ?? 0);
    }
  });

  let totalAdvances = 0;
  if (settings?.enable_advances !== false) {
    totalAdvances = input.advanceAmounts.reduce((acc, amount) => acc + Number(amount ?? 0), 0);
  }

  const fullBasicSalary = Number(emp.basic_salary ?? 0);
  let empBasicSalary = fullBasicSalary;
  let isProrated = false;
  let proratedDays = lastDay;

  if (emp.hire_date && emp.hire_date > startStr) {
    const hireD = new Date(emp.hire_date);
    const activeDays = Math.max(1, lastDay - hireD.getDate() + 1);
    empBasicSalary = Math.round((activeDays / lastDay) * fullBasicSalary);
    isProrated = true;
    proratedDays = activeDays;
  } else if (emp.contract_end_date && emp.contract_end_date < endStr && emp.contract_end_date >= startStr) {
    const endD = new Date(emp.contract_end_date);
    const activeDays = Math.max(1, endD.getDate());
    empBasicSalary = Math.round((activeDays / lastDay) * fullBasicSalary);
    isProrated = true;
    proratedDays = activeDays;
  }

  const dailyRate = fullBasicSalary > 0 ? fullBasicSalary / 30 : 0;
  const requiredHours = Number(emp.required_daily_hours ?? 8);
  const hourlyRate = dailyRate > 0 && requiredHours > 0 ? dailyRate / requiredHours : 0;

  const latenessResult = computePayrollLateness({
    emp,
    checkins: input.checkins,
    dailyRate,
    hourlyRate,
    requiredHours,
    settings,
    assignments: input.assignments,
    shiftsById: input.shiftsById,
  });

  const scheduledWorkDays: string[] =
    emp.custom_schedule_enabled && emp.custom_work_days && emp.custom_work_days.length > 0
      ? emp.custom_work_days
      : emp.shift?.work_days && emp.shift.work_days.length > 0
        ? emp.shift.work_days
        : settings?.work_days && settings.work_days.length > 0
          ? settings.work_days
          : ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'];

  const { attendedDatesSet, attendedWorkdays } = countAttendedWorkdays(
    input.checkins,
    startStr,
    endStr
  );

  const absence: PayrollAbsenceSummary = computePayrollAbsence({
    startStr,
    endStr,
    todayCairoStr,
    scheduledWorkDays,
    attendedDatesSet,
    paidExcusedDates: input.paidExcusedDates,
    hireDate: emp.hire_date,
    contractEndDate: emp.contract_end_date,
    dailyRate,
    isScheduledWorkDay: (dateIso) =>
      resolveScheduleForEmployeeDate({
        emp,
        dateIso,
        assignments: input.assignments,
        shiftsById: input.shiftsById,
        settings,
      }).isWorkDay,
  });

  const overtimePay = computePayrollOvertimePay({
    emp,
    checkins: input.checkins,
    hourlyRate,
    requiredHours,
    settings,
    assignments: input.assignments,
    shiftsById: input.shiftsById,
  });

  const nightShiftAllowance = computeNightShiftAllowance({
    configuredAmount: Number(emp.shift?.night_shift_allowance || 0),
    attendedWorkdays,
  });

  let socialIns = 0;
  let healthIns = 0;
  if (settings?.enable_insurances !== false) {
    socialIns = Number(emp.social_insurance ?? 0);
    healthIns = Number(emp.health_insurance ?? 0);
  }

  const earnedCommission = Math.round(commission);
  const commissionTotal = earnedCommission + Number(input.carriedDeferredCommission || 0);
  let commissionPaid = commissionTotal;
  let commissionDeferred = 0;
  if (
    input.existingRecord &&
    input.existingRecord.commission_paid !== null &&
    input.existingRecord.commission_paid !== undefined
  ) {
    commissionPaid = Number(input.existingRecord.commission_paid);
    commissionDeferred = Number(
      input.existingRecord.commission_deferred ?? commissionTotal - commissionPaid
    );
  }

  const grossEarnings =
    empBasicSalary + commissionPaid + bonuses + overtimePay + nightShiftAllowance;

  let incomeTax = 0;
  if (settings?.enable_income_tax !== false && Number(emp.income_tax_rate ?? 0) > 0) {
    const taxableBase = Math.max(0, grossEarnings - socialIns);
    incomeTax = Math.round(taxableBase * (Number(emp.income_tax_rate) / 100));
  }

  const totalDeductions = Math.round(
    penalties +
      totalAdvances +
      latenessResult.latenessDeductions +
      absence.absenceDeductions +
      socialIns +
      healthIns +
      incomeTax
  );
  const netPay = Math.max(0, grossEarnings - totalDeductions);

  return {
    employeeId: emp.id,
    employeeName: emp.full_name,
    departmentName:
      ((emp as unknown) as { department?: { name?: string } }).department?.name || 'Operations',
    jobTitle: emp.job_title || 'Staff',
    basicSalary: empBasicSalary,
    isProrated,
    proratedDays,
    cycleStartDate: startStr,
    cycleEndDate: endStr,
    cycleStartDay,
    commissionRate: empCommissionRate,
    commission: earnedCommission,
    carriedDeferredCommission: Number(input.carriedDeferredCommission || 0),
    commissionTotal,
    commissionPaid,
    commissionDeferred,
    totalSales: Math.round(totalSales),
    bonuses: Math.round(bonuses),
    overtime: overtimePay,
    nightShiftAllowance,
    attendedWorkdays,
    penalties: Math.round(penalties),
    advances: Math.round(totalAdvances),
    latenessDeductions: latenessResult.latenessDeductions,
    lateDaysCount: latenessResult.lateDetailsList.length,
    totalLateMinutes: Math.round(latenessResult.totalLateMinutes),
    lateDetailsList: latenessResult.lateDetailsList,
    absenceDeductions: absence.absenceDeductions,
    absentDaysCount: absence.absentDaysCount,
    absentDatesList: absence.absentDatesList,
    incomeTax,
    socialInsurance: Math.round(socialIns),
    healthInsurance: Math.round(healthIns),
    grossEarnings: Math.round(grossEarnings),
    totalDeductions: Math.round(totalDeductions),
    netPay: Math.round(netPay),
    month: selectedMonth,
    paymentStatus: input.existingRecord?.payment_status || 'unpaid',
    paymentMethod:
      input.existingRecord?.payment_method || emp.payment_method || emp.payout_method || 'bank_transfer',
    paidAt: input.existingRecord?.paid_at || null,
    paidBy: input.existingRecord?.paid_by || null,
    employeeAccountInfo: resolveEmployeeAccountInfo(emp),
  };
}

export function payrollResultsAreEqual(a: PayrollEngineResult, b: PayrollEngineResult): boolean {
  return (
    a.employeeId === b.employeeId &&
    a.basicSalary === b.basicSalary &&
    a.grossEarnings === b.grossEarnings &&
    a.totalDeductions === b.totalDeductions &&
    a.netPay === b.netPay &&
    a.nightShiftAllowance === b.nightShiftAllowance &&
    a.absenceDeductions === b.absenceDeductions &&
    a.latenessDeductions === b.latenessDeductions
  );
}
