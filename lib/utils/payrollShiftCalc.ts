import type { ShiftRecord, TenantSettings, UserProfile } from '../types/database';
import { calculateWorkingMinutes } from './dateUtils.ts';
import {
  assignmentKey,
  calculateEffectiveLatenessMinutes,
  calculateOvertimeMinutes,
  resolveEffectiveShift,
  type EffectiveShiftSchedule,
  type ShiftAssignmentLike,
} from './effectiveShift.ts';

export interface AttendancePunch {
  date?: string | null;
  check_in_time?: string | null;
  check_out_time?: string | null;
  is_missing_checkout?: boolean | null;
}

export interface LatenessDayDetail {
  date: string;
  delayMins: number;
  deduction: number;
}

export interface LatenessComputation {
  latenessDeductions: number;
  totalLateMinutes: number;
  lateDetailsList: LatenessDayDetail[];
}

function punchDate(punch: AttendancePunch): string {
  if (punch.date) return punch.date.slice(0, 10);
  if (punch.check_in_time) return punch.check_in_time.slice(0, 10);
  return 'Day';
}

function groupPunchesByDate(
  checkins: AttendancePunch[]
): Map<string, AttendancePunch[]> {
  const grouped = new Map<string, AttendancePunch[]>();
  checkins.forEach((punch) => {
    const dateIso = punchDate(punch);
    const bucket = grouped.get(dateIso);
    if (bucket) bucket.push(punch);
    else grouped.set(dateIso, [punch]);
  });
  return grouped;
}

function earliestCheckInPunch(punches: AttendancePunch[]): AttendancePunch | null {
  let earliest: AttendancePunch | null = null;
  let earliestMs = Number.POSITIVE_INFINITY;
  punches.forEach((punch) => {
    if (!punch.check_in_time) return;
    const ms = Date.parse(punch.check_in_time);
    const comparable = Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
    if (!earliest || comparable < earliestMs) {
      earliest = punch;
      earliestMs = comparable;
    }
  });
  return earliest;
}

export function resolveScheduleForEmployeeDate(params: {
  emp: UserProfile;
  dateIso: string;
  assignments: Map<string, ShiftAssignmentLike>;
  shiftsById: Map<string, ShiftRecord>;
  settings: TenantSettings | null | undefined;
}): EffectiveShiftSchedule {
  const { emp, dateIso, assignments, shiftsById, settings } = params;
  return resolveEffectiveShift({
    dateIso,
    user: emp,
    assignment: assignments.get(assignmentKey(emp.id, dateIso)) ?? null,
    shiftsById,
    settings,
  });
}

export function computePayrollLateness(params: {
  emp: UserProfile;
  checkins: AttendancePunch[] | null | undefined;
  dailyRate: number;
  hourlyRate: number;
  requiredHours: number;
  settings: TenantSettings | null | undefined;
  assignments: Map<string, ShiftAssignmentLike>;
  shiftsById: Map<string, ShiftRecord>;
}): LatenessComputation {
  const { emp, checkins, dailyRate, hourlyRate, requiredHours, settings, assignments, shiftsById } =
    params;

  let latenessDeductions = 0;
  let totalLateMinutes = 0;
  const lateDetailsList: LatenessDayDetail[] = [];
  const gracePeriod = Number(settings?.grace_period_mins ?? 15);
  const latenessMode = settings?.lateness_mode || 'tiered';

  if (!checkins || checkins.length === 0 || dailyRate <= 0) {
    return { latenessDeductions: 0, totalLateMinutes: 0, lateDetailsList };
  }

  const punchesByDate = groupPunchesByDate(checkins);

  if (emp.is_flexible) {
    punchesByDate.forEach((dayPunches, dateIso) => {
      let workedMinutes = 0;
      let completeSessions = 0;
      dayPunches.forEach((c) => {
        if (c.check_in_time && c.check_out_time) {
          workedMinutes += calculateWorkingMinutes(c.check_in_time, c.check_out_time);
          completeSessions += 1;
        }
      });
      if (completeSessions === 0) return;

      const requiredMinutes = requiredHours * 60;
      if (workedMinutes < requiredMinutes) {
        const shortageMins = requiredMinutes - workedMinutes;
        if (shortageMins > gracePeriod) {
          const shortageHours = shortageMins / 60;
          const dayDeduction = shortageHours * hourlyRate;
          latenessDeductions += dayDeduction;
          totalLateMinutes += shortageMins;
          lateDetailsList.push({
            date: dateIso,
            delayMins: shortageMins,
            deduction: Math.round(dayDeduction),
          });
        }
      }
    });
    return {
      latenessDeductions: Math.round(latenessDeductions),
      totalLateMinutes,
      lateDetailsList,
    };
  }

  punchesByDate.forEach((dayPunches, dateIso) => {
    const earliest = earliestCheckInPunch(dayPunches);
    if (!earliest?.check_in_time) return;
    const schedule = resolveScheduleForEmployeeDate({
      emp,
      dateIso,
      assignments,
      shiftsById,
      settings,
    });
    const delayMins = calculateEffectiveLatenessMinutes(earliest.check_in_time, schedule);

    if (delayMins > gracePeriod) {
      totalLateMinutes += delayMins - gracePeriod;
      let dayDeduction = 0;
      if (latenessMode === 'percentage_per_minute') {
        const extraMins = delayMins - gracePeriod;
        const rate = Number(settings?.minute_deduction_rate ?? 0.005);
        const deductionPct = Math.min(1.0, extraMins * rate);
        dayDeduction = deductionPct * dailyRate;
      } else if (settings?.lateness_policy?.thresholds) {
        let maxDeductionPct = 0;
        settings.lateness_policy.thresholds.forEach((rule: { mins: number; deduction: number }) => {
          if (delayMins >= rule.mins) {
            maxDeductionPct = Math.max(maxDeductionPct, rule.deduction);
          }
        });
        dayDeduction = maxDeductionPct * dailyRate;
      } else {
        dayDeduction = (delayMins / 60) * hourlyRate;
      }
      latenessDeductions += dayDeduction;
      lateDetailsList.push({
        date: dateIso,
        delayMins,
        deduction: Math.round(dayDeduction),
      });
    }
  });

  return {
    latenessDeductions: Math.round(latenessDeductions),
    totalLateMinutes,
    lateDetailsList,
  };
}

export function computePayrollOvertimePay(params: {
  emp: UserProfile;
  checkins: AttendancePunch[] | null | undefined;
  hourlyRate: number;
  requiredHours: number;
  settings: TenantSettings | null | undefined;
  assignments: Map<string, ShiftAssignmentLike>;
  shiftsById: Map<string, ShiftRecord>;
}): number {
  const { emp, checkins, hourlyRate, requiredHours, settings, assignments, shiftsById } = params;
  if (settings?.enable_overtime === false || !checkins || hourlyRate <= 0) return 0;

  const workedByDate = new Map<string, number>();
  checkins.forEach((c) => {
    if (!c.check_in_time || !c.check_out_time || c.is_missing_checkout) return;
    const dateIso = punchDate(c);
    const mins = calculateWorkingMinutes(c.check_in_time, c.check_out_time);
    workedByDate.set(dateIso, (workedByDate.get(dateIso) || 0) + mins);
  });

  let overtimePay = 0;
  workedByDate.forEach((workedMinutes, dateIso) => {
    const schedule = resolveScheduleForEmployeeDate({
      emp,
      dateIso,
      assignments,
      shiftsById,
      settings,
    });
    const requiredMinutes = emp.is_flexible
      ? requiredHours * 60
      : schedule.netDurationMinutes || requiredHours * 60;
    const extraMinutes = Math.min(calculateOvertimeMinutes(workedMinutes, requiredMinutes), 6 * 60);
    if (extraMinutes <= 0) return;
    const extraHours = extraMinutes / 60;
    if (settings?.overtime_calculation_mode === 'fixed_rate') {
      overtimePay += extraHours * (Number(settings?.overtime_fixed_rate) || 50);
    } else {
      const multiplier = Number(settings?.overtime_rate_multiplier ?? 1.5);
      overtimePay += extraHours * hourlyRate * multiplier;
    }
  });

  return Math.round(overtimePay);
}

export function indexShifts(rows: ShiftRecord[] | null | undefined): Map<string, ShiftRecord> {
  return new Map((rows || []).map((shift) => [shift.id, shift]));
}
