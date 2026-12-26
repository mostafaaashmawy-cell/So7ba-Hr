import type { SupabaseClient } from '@supabase/supabase-js';
import { expandLeaveDatesInRange } from './leaveWorkdays.ts';

export class PayrollDataFetchError extends Error {
  readonly sourceKey: string;

  constructor(sourceKey: string, message: string) {
    super(message);
    this.name = 'PayrollDataFetchError';
    this.sourceKey = sourceKey;
  }
}

export function assertNoPayrollQueryError(
  error: { message?: string } | null | undefined,
  sourceEn: string,
  sourceAr: string,
  isRtl: boolean
): void {
  if (!error) return;
  const detail = error.message ? ` (${error.message})` : '';
  const msg = isRtl
    ? `تعذر تحميل بيانات ${sourceAr} لحساب الراتب بدقة${detail}. لم يتم إصدار أو حفظ أي أرقام جزئية.`
    : `Failed to load ${sourceEn} required for accurate payroll calculation${detail}. Calculation aborted to prevent partial numbers.`;
  throw new PayrollDataFetchError(sourceEn, msg);
}

export interface ApprovedLeaveDatesResult {
  /** Paid approved leave dates (`annual`, `casual`, `sick`, or unspecified `leave_sub_type`) that excuse absence without salary deduction. */
  paidExcusedDates: Set<string>;
  /** Approved unpaid leave dates (`leave_sub_type = 'unpaid'`). Tracked separately; continues deducting 1 daily rate per unpaid day unless owner decides otherwise. */
  unpaidLeaveDates: Set<string>;
}

interface LeavePermissionRow {
  date: string | null;
  start_date?: string | null;
  end_date?: string | null;
  type: string | null;
  status: string | null;
  leave_sub_type: string | null;
}

/**
 * Queries `public.leaves_permissions` for approved leave rows (`type = 'leave'`,
 * `status IN ('active', 'approved')`) that overlap `[startStr, endStr]`.
 * Multi-day ranges expand to every calendar date in the overlap so payroll
 * continues to excuse absences day by day. Legacy single-day rows keep using `date`.
 *
 * - `active` is the current approved status; `approved` is legacy — both count.
 * - `pending` and `rejected` never excuse an absence.
 * - `type = 'permission'` (hours-based) never excuses a full-day absence.
 */
export async function fetchApprovedLeaveDates(
  supabase: SupabaseClient,
  params: {
    tenantId: string;
    userId: string;
    startStr: string;
    endStr: string;
    isRtl: boolean;
  }
): Promise<ApprovedLeaveDatesResult> {
  const { tenantId, userId, startStr, endStr, isRtl } = params;

  const { data, error } = await supabase
    .from('leaves_permissions')
    .select('date, start_date, end_date, type, status, leave_sub_type')
    .eq('tenant_id', tenantId)
    .eq('user_id', userId)
    .eq('type', 'leave')
    .in('status', ['active', 'approved'])
    .lte('date', endStr);

  assertNoPayrollQueryError(error, 'approved leaves', 'الإجازات المعتمدة', isRtl);

  const paidExcusedDates = new Set<string>();
  const unpaidLeaveDates = new Set<string>();

  for (const row of (data ?? []) as LeavePermissionRow[]) {
    if (row.type !== 'leave') continue;
    if (row.status !== 'active' && row.status !== 'approved') continue;

    const expanded = expandLeaveDatesInRange(row, startStr, endStr);
    for (const normalizedDate of expanded) {
      if (row.leave_sub_type === 'unpaid') {
        unpaidLeaveDates.add(normalizedDate);
      } else {
        paidExcusedDates.add(normalizedDate);
      }
    }
  }

  return { paidExcusedDates, unpaidLeaveDates };
}

export interface PayrollAbsenceInput {
  startStr: string;
  endStr: string;
  todayCairoStr: string;
  scheduledWorkDays: string[];
  attendedDatesSet: Set<string>;
  paidExcusedDates: Set<string>;
  hireDate?: string | null;
  contractEndDate?: string | null;
  dailyRate: number;
  /** Optional per-date work-day resolver for rotational / date-roster schedules. */
  isScheduledWorkDay?: (dateIso: string, dayName: string) => boolean;
}

export interface PayrollAbsenceSummary {
  absentDatesList: string[];
  absentDaysCount: number;
  absenceDeductions: number;
}

const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

/**
 * Shared Set-based single-day payroll absence calculator used by both
 * `/dashboard/payroll` and `/dashboard/payslips`.
 */
export function computePayrollAbsence(input: PayrollAbsenceInput): PayrollAbsenceSummary {
  const {
    startStr,
    endStr,
    todayCairoStr,
    scheduledWorkDays,
    attendedDatesSet,
    paidExcusedDates,
    hireDate,
    contractEndDate,
    dailyRate,
    isScheduledWorkDay,
  } = input;

  const evalEndDate = endStr < todayCairoStr ? endStr : todayCairoStr;
  const absentDatesList: string[] = [];

  if (evalEndDate < startStr) {
    return { absentDatesList, absentDaysCount: 0, absenceDeductions: 0 };
  }

  const [startYear, startMonthNum, startDayNum] = startStr.split('-').map(Number);
  const [evalYear, evalMonthNum, evalDayNum] = evalEndDate.split('-').map(Number);
  const curDate = new Date(startYear, startMonthNum - 1, startDayNum);
  const stopDate = new Date(evalYear, evalMonthNum - 1, evalDayNum);

  while (curDate <= stopDate) {
    const y = curDate.getFullYear();
    const m = String(curDate.getMonth() + 1).padStart(2, '0');
    const d = String(curDate.getDate()).padStart(2, '0');
    const dateIsoStr = `${y}-${m}-${d}`;
    const dayName = DAY_NAMES[curDate.getDay()];

    const isEmployed =
      (!hireDate || hireDate <= dateIsoStr) &&
      (!contractEndDate || contractEndDate >= dateIsoStr);
    const isWorkDay = isScheduledWorkDay
      ? isScheduledWorkDay(dateIsoStr, dayName)
      : scheduledWorkDays.includes(dayName);

    if (isEmployed && isWorkDay) {
      const hasPaidLeave = paidExcusedDates.has(dateIsoStr);
      const hasAttended = attendedDatesSet.has(dateIsoStr);

      if (!hasPaidLeave && !hasAttended) {
        absentDatesList.push(dateIsoStr);
      }
    }

    curDate.setDate(curDate.getDate() + 1);
  }

  const absentDaysCount = absentDatesList.length;
  const absenceDeductions = Math.round(absentDaysCount * dailyRate);

  return {
    absentDatesList,
    absentDaysCount,
    absenceDeductions,
  };
}
