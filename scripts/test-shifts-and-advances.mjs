/**
 * Unit tests for the shifts upgrade and advances UI error mapping.
 * Run with: node scripts/test-shifts-and-advances.mjs
 */
import assert from 'node:assert/strict';
import {
  calculateEffectiveLatenessMinutes,
  calculateOvertimeMinutes,
  resolveEffectiveShift,
  resolvePeriodForCheckIn,
  rotationalWeekForDate,
  workDaysForShiftOnDate,
} from '../lib/utils/effectiveShift.ts';
import { calculateShiftDurationMinutes } from '../lib/utils/dateUtils.ts';
import {
  canAdminReview,
  canPeerRespond,
  isAdminReviewableSwapStatus,
  nextPeerSwapStatus,
} from '../lib/utils/shiftSwapWorkflow.ts';
import {
  canEditWeeklyRosterAssignment,
  canManageShiftTemplates,
  canReviewShiftSwap,
  isDirectReportOf,
  isInTeamShiftSwap,
  swapInvolvesDirectReport,
  swapRequiresSuperAdminApproval,
} from '../lib/utils/shiftPermissions.ts';
import {
  employeeAdvanceCapMessage,
  extractRpcErrorMessage,
  formatAdvanceReviewError,
  localizeBilingualRpcError,
} from '../lib/utils/rpcError.ts';
import { computePayrollLateness, computePayrollOvertimePay, indexShifts } from '../lib/utils/payrollShiftCalc.ts';
import { indexAssignments } from '../lib/utils/effectiveShift.ts';

let passed = 0;
let failed = 0;

async function runCase(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL  ${name}:`, err instanceof Error ? err.message : err);
  }
}

const morning = {
  id: 'shift-morning',
  tenant_id: 't1',
  name: 'Morning',
  start_time: '08:00',
  end_time: '16:00',
  break_minutes: 60,
  work_days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'],
  roster_type: 'fixed',
};

const night = {
  id: 'shift-night',
  tenant_id: 't1',
  name: 'Night',
  start_time: '22:00',
  end_time: '06:00',
  break_minutes: 30,
  work_days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'],
  roster_type: 'fixed',
};

const split = {
  id: 'shift-split',
  tenant_id: 't1',
  name: 'Split Retail',
  start_time: '09:00',
  end_time: '13:00',
  is_split: true,
  split_start_time_2: '17:00',
  split_end_time_2: '21:00',
  break_minutes: 0,
  work_days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'],
  roster_type: 'fixed',
};

const rotational = {
  id: 'shift-rot',
  tenant_id: 't1',
  name: 'Rotating',
  start_time: '10:00',
  end_time: '18:00',
  roster_type: 'rotational_2week',
  work_days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'],
  roster_week_b_days: ['Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};

const shiftsById = indexShifts([morning, night, split, rotational]);

await runCase('date override wins over custom hours and baseline shift', () => {
  const schedule = resolveEffectiveShift({
    dateIso: '2026-10-06',
    user: {
      id: 'u1',
      shift_id: morning.id,
      shift: morning,
      custom_schedule_enabled: true,
      custom_start_time: '11:00',
      custom_end_time: '19:00',
    },
    assignment: { user_id: 'u1', shift_id: night.id, assignment_date: '2026-10-06' },
    shiftsById,
  });
  assert.equal(schedule.source, 'assignment');
  assert.equal(schedule.shiftId, night.id);
  assert.equal(schedule.startTime, '22:00');
});

await runCase('custom hours win over baseline when no date override exists', () => {
  const schedule = resolveEffectiveShift({
    dateIso: '2026-10-06',
    user: {
      id: 'u1',
      shift_id: morning.id,
      shift: morning,
      custom_schedule_enabled: true,
      custom_start_time: '11:00',
      custom_end_time: '19:00',
      custom_work_days: ['Monday', 'Tuesday'],
    },
    shiftsById,
  });
  assert.equal(schedule.source, 'custom_hours');
  assert.equal(schedule.startTime, '11:00');
  assert.deepEqual(schedule.workDays, ['Monday', 'Tuesday']);
});

await runCase('baseline shift is used when custom hours are off', () => {
  const schedule = resolveEffectiveShift({
    dateIso: '2026-10-06',
    user: { id: 'u1', shift_id: morning.id, shift: morning },
    shiftsById,
    settings: { work_start_time: '09:00', work_end_time: '17:00' },
  });
  assert.equal(schedule.source, 'baseline_shift');
  assert.equal(schedule.netDurationMinutes, 7 * 60);
});

await runCase('tenant defaults apply when the employee has no shift', () => {
  const schedule = resolveEffectiveShift({
    dateIso: '2026-10-06',
    user: { id: 'u1', shift_id: null },
    settings: { work_start_time: '09:30', work_end_time: '17:30', work_days: ['Monday'] },
  });
  assert.equal(schedule.source, 'tenant_default');
  assert.equal(schedule.startTime, '09:30');
  assert.deepEqual(schedule.workDays, ['Monday']);
});

await runCase('rotational_2week uses week A on even ISO weeks and week B on odd ISO weeks', () => {
  // 2026-01-11 is ISO week 2 (even) => Week A; 2026-01-04 is ISO week 1 (odd) => Week B
  assert.equal(rotationalWeekForDate('2026-01-11'), 'A');
  assert.equal(rotationalWeekForDate('2026-01-04'), 'B');
  assert.deepEqual(workDaysForShiftOnDate(rotational, '2026-01-11'), rotational.work_days);
  assert.deepEqual(workDaysForShiftOnDate(rotational, '2026-01-04'), rotational.roster_week_b_days);

  const weekB = resolveEffectiveShift({
    dateIso: '2026-01-04',
    user: { id: 'u1', shift_id: rotational.id, shift: rotational },
    shiftsById,
  });
  assert.equal(weekB.rosterWeek, 'B');
  assert.equal(weekB.isWorkDay, false); // 2026-01-04 is Sunday; Week B starts Tuesday
  const weekBTuesday = resolveEffectiveShift({
    dateIso: '2026-01-06',
    user: { id: 'u1', shift_id: rotational.id, shift: rotational },
    shiftsById,
  });
  assert.equal(weekBTuesday.isWorkDay, true);
});

await runCase('overnight duration subtracts break minutes', () => {
  assert.equal(calculateShiftDurationMinutes('22:00', '06:00', false, null, null, 30), 450);
  const schedule = resolveEffectiveShift({
    dateIso: '2026-10-06',
    user: { id: 'u1', shift_id: night.id, shift: night },
    shiftsById,
  });
  assert.equal(schedule.netDurationMinutes, 450);
});

await runCase('split-shift duration sums both periods', () => {
  assert.equal(
    calculateShiftDurationMinutes('09:00', '13:00', true, '17:00', '21:00', 0),
    8 * 60
  );
});

await runCase('overnight lateness uses previous evening anchor after midnight', () => {
  const schedule = resolveEffectiveShift({
    dateIso: '2026-10-06',
    user: { id: 'u1', shift_id: night.id, shift: night },
    shiftsById,
  });
  // 01:10 Cairo on a night shift that started at 22:00 is 190 minutes late.
  const late = calculateEffectiveLatenessMinutes('2026-10-07T01:10:00+03:00', schedule);
  assert.ok(late >= 180, `expected overnight lateness, got ${late}`);
});

await runCase('second split-shift check-in is not marked late against period 1', () => {
  const schedule = resolveEffectiveShift({
    dateIso: '2026-10-06',
    user: { id: 'u1', shift_id: split.id, shift: split },
    shiftsById,
  });
  const period = resolvePeriodForCheckIn('2026-10-06T17:05:00+03:00', schedule.periods);
  assert.equal(period.start, '17:00');
  const late = calculateEffectiveLatenessMinutes('2026-10-06T17:05:00+03:00', schedule);
  assert.equal(late, 5);
});

await runCase('overtime uses net shift duration rather than a hardcoded 8 hours', () => {
  const schedule = resolveEffectiveShift({
    dateIso: '2026-10-06',
    user: { id: 'u1', shift_id: morning.id, shift: morning },
    shiftsById,
  });
  // Morning is 08:00-16:00 minus 60m break = 7h. Working 8h is 60m overtime.
  assert.equal(schedule.netDurationMinutes, 420);
  assert.equal(calculateOvertimeMinutes(8 * 60, schedule.netDurationMinutes), 60);
});

await runCase('payroll overtime aggregates split-shift sessions against net duration', () => {
  const pay = computePayrollOvertimePay({
    emp: {
      id: 'u1',
      full_name: 'Emp',
      role: 'employee',
      basic_salary: 9000,
      kpi_unit: 'tasks',
      manager_id: null,
      shift_id: split.id,
      shift: split,
    },
    checkins: [
      {
        date: '2026-10-06',
        check_in_time: '2026-10-06T09:00:00+03:00',
        check_out_time: '2026-10-06T13:00:00+03:00',
      },
      {
        date: '2026-10-06',
        check_in_time: '2026-10-06T17:00:00+03:00',
        check_out_time: '2026-10-06T22:00:00+03:00',
      },
    ],
    hourlyRate: 50,
    requiredHours: 8,
    settings: { enable_overtime: true, overtime_rate_multiplier: 1.5 },
    assignments: indexAssignments([]),
    shiftsById,
  });
  // 4h + 5h = 9h vs 8h net => 1h * 50 * 1.5 = 75
  assert.equal(pay, 75);
});

await runCase('fixed-shift same-day check-ins deduct lateness once from the earliest punch', () => {
  const emp = {
    id: 'u1',
    full_name: 'Emp',
    role: 'employee',
    basic_salary: 10000,
    kpi_unit: 'tasks',
    manager_id: null,
    shift_id: morning.id,
    shift: morning,
    is_flexible: false,
  };
  const settings = {
    grace_period_mins: 15,
    lateness_mode: 'tiered',
    lateness_policy: { thresholds: [{ mins: 15, deduction: 1 }] },
  };
  const dailyRate = 10000 / 30;
  const hourlyRate = dailyRate / 8;
  const singleLate = computePayrollLateness({
    emp,
    checkins: [
      {
        date: '2026-12-13',
        check_in_time: '2026-12-13T10:00:00+02:00',
        check_out_time: '2026-12-13T13:00:00+02:00',
      },
    ],
    dailyRate,
    hourlyRate,
    requiredHours: 8,
    settings,
    assignments: indexAssignments([]),
    shiftsById,
  });
  const doublePunch = computePayrollLateness({
    emp,
    checkins: [
      {
        date: '2026-12-13',
        check_in_time: '2026-12-13T10:00:00+02:00',
        check_out_time: '2026-12-13T13:00:00+02:00',
      },
      {
        date: '2026-12-13',
        check_in_time: '2026-12-13T14:00:00+02:00',
        check_out_time: '2026-12-13T18:00:00+02:00',
      },
    ],
    dailyRate,
    hourlyRate,
    requiredHours: 8,
    settings,
    assignments: indexAssignments([]),
    shiftsById,
  });
  assert.equal(singleLate.lateDetailsList.length, 1);
  assert.equal(doublePunch.lateDetailsList.length, 1);
  assert.equal(doublePunch.lateDetailsList[0].date, '2026-12-13');
  assert.equal(doublePunch.latenessDeductions, singleLate.latenessDeductions);
  assert.ok(doublePunch.latenessDeductions > 0);
  assert.ok(
    doublePunch.latenessDeductions < Math.round(dailyRate * 2),
    'same-day punches must not double the daily lateness deduction'
  );
});

await runCase('flexible same-day sessions sum worked minutes before comparing required hours', () => {
  const emp = {
    id: 'u-flex',
    full_name: 'Flex Emp',
    role: 'employee',
    basic_salary: 9000,
    kpi_unit: 'tasks',
    manager_id: null,
    shift_id: morning.id,
    shift: morning,
    is_flexible: true,
  };
  const settings = { grace_period_mins: 15 };
  const dailyRate = 9000 / 30;
  const hourlyRate = dailyRate / 8;
  const splitSessions = computePayrollLateness({
    emp,
    checkins: [
      {
        date: '2026-12-13',
        check_in_time: '2026-12-13T09:00:00+02:00',
        check_out_time: '2026-12-13T13:00:00+02:00',
      },
      {
        date: '2026-12-13',
        check_in_time: '2026-12-13T14:00:00+02:00',
        check_out_time: '2026-12-13T18:00:00+02:00',
      },
    ],
    dailyRate,
    hourlyRate,
    requiredHours: 8,
    settings,
    assignments: indexAssignments([]),
    shiftsById,
  });
  assert.equal(splitSessions.lateDetailsList.length, 0);
  assert.equal(splitSessions.latenessDeductions, 0);

  const shortDay = computePayrollLateness({
    emp,
    checkins: [
      {
        date: '2026-12-13',
        check_in_time: '2026-12-13T09:00:00+02:00',
        check_out_time: '2026-12-13T12:00:00+02:00',
      },
      {
        date: '2026-12-13',
        check_in_time: '2026-12-13T13:00:00+02:00',
        check_out_time: '2026-12-13T15:00:00+02:00',
      },
    ],
    dailyRate,
    hourlyRate,
    requiredHours: 8,
    settings,
    assignments: indexAssignments([]),
    shiftsById,
  });
  // 3h + 2h = 5h vs 8h required => 180 shortage minutes, one day only.
  assert.equal(shortDay.lateDetailsList.length, 1);
  assert.equal(shortDay.lateDetailsList[0].date, '2026-12-13');
  assert.equal(shortDay.lateDetailsList[0].delayMins, 180);
  assert.equal(shortDay.latenessDeductions, Math.round((180 / 60) * hourlyRate));
});

await runCase('payroll lateness uses the matching split period', () => {
  const result = computePayrollLateness({
    emp: {
      id: 'u1',
      full_name: 'Emp',
      role: 'employee',
      basic_salary: 9000,
      kpi_unit: 'tasks',
      manager_id: null,
      shift_id: split.id,
      shift: split,
    },
    checkins: [
      {
        date: '2026-10-06',
        check_in_time: '2026-10-06T17:20:00+03:00',
        check_out_time: '2026-10-06T21:00:00+03:00',
      },
    ],
    dailyRate: 300,
    hourlyRate: 37.5,
    requiredHours: 8,
    settings: { grace_period_mins: 15, lateness_mode: 'tiered', lateness_policy: { thresholds: [{ mins: 15, deduction: 0.25 }] } },
    assignments: indexAssignments([]),
    shiftsById,
  });
  assert.equal(result.lateDetailsList[0].delayMins, 20);
});

await runCase('swap peer accept/decline transitions and admin review gates', () => {
  assert.equal(nextPeerSwapStatus(true), 'pending_admin');
  assert.equal(nextPeerSwapStatus(false), 'declined_by_peer');
  assert.equal(canPeerRespond({ actorId: 'u2', targetUserId: 'u2', status: 'pending_peer' }), true);
  assert.equal(canPeerRespond({ actorId: 'u1', targetUserId: 'u2', status: 'pending_peer' }), false);
  assert.equal(isAdminReviewableSwapStatus('pending_admin'), true);
  assert.equal(isAdminReviewableSwapStatus('pending'), true);
  assert.equal(isAdminReviewableSwapStatus('pending_peer'), false);
  assert.equal(canAdminReview({ role: 'super_admin', status: 'pending_admin' }), true);
  assert.equal(canAdminReview({ role: 'manager', status: 'pending_admin' }), true);
  assert.equal(canAdminReview({ role: 'manager', status: 'pending_peer' }), false);
  assert.equal(canAdminReview({ role: 'employee', status: 'pending_admin' }), false);
});

await runCase('shift templates stay super_admin-only while managers edit direct-report roster rows', () => {
  assert.equal(canManageShiftTemplates('super_admin'), true);
  assert.equal(canManageShiftTemplates('manager'), false);
  assert.equal(canManageShiftTemplates('employee'), false);

  assert.equal(
    isDirectReportOf({ managerId: 'mgr-1', employeeId: 'emp-1', employeeManagerId: 'mgr-1' }),
    true
  );
  assert.equal(
    isDirectReportOf({ managerId: 'mgr-1', employeeId: 'mgr-1', employeeManagerId: 'mgr-1' }),
    false
  );
  assert.equal(
    canEditWeeklyRosterAssignment({
      role: 'manager',
      actorId: 'mgr-1',
      targetUserId: 'emp-1',
      targetManagerId: 'mgr-1',
    }),
    true
  );
  assert.equal(
    canEditWeeklyRosterAssignment({
      role: 'manager',
      actorId: 'mgr-1',
      targetUserId: 'emp-2',
      targetManagerId: 'mgr-2',
    }),
    false
  );
  assert.equal(
    canEditWeeklyRosterAssignment({
      role: 'manager',
      actorId: 'mgr-1',
      targetUserId: 'mgr-1',
      targetManagerId: null,
    }),
    false
  );
  assert.equal(
    canEditWeeklyRosterAssignment({
      role: 'super_admin',
      actorId: 'admin-1',
      targetUserId: 'emp-2',
      targetManagerId: 'mgr-2',
    }),
    true
  );
});

await runCase('in-team swaps are manager-reviewable and cross-team swaps require super_admin', () => {
  assert.equal(
    isInTeamShiftSwap({
      managerId: 'mgr-1',
      requesterId: 'emp-1',
      requesterManagerId: 'mgr-1',
      targetUserId: 'emp-2',
      targetManagerId: 'mgr-1',
    }),
    true
  );
  assert.equal(
    isInTeamShiftSwap({
      managerId: 'mgr-1',
      requesterId: 'mgr-1',
      requesterManagerId: null,
      targetUserId: 'emp-1',
      targetManagerId: 'mgr-1',
    }),
    true
  );
  assert.equal(
    isInTeamShiftSwap({
      managerId: 'mgr-1',
      requesterId: 'emp-1',
      requesterManagerId: 'mgr-1',
      targetUserId: 'emp-9',
      targetManagerId: 'mgr-2',
    }),
    false
  );

  assert.equal(
    canReviewShiftSwap({
      role: 'manager',
      status: 'pending_admin',
      actorId: 'mgr-1',
      requesterId: 'emp-1',
      requesterManagerId: 'mgr-1',
      targetUserId: 'emp-2',
      targetManagerId: 'mgr-1',
    }),
    true
  );
  assert.equal(
    canReviewShiftSwap({
      role: 'manager',
      status: 'pending',
      actorId: 'mgr-1',
      requesterId: 'emp-1',
      requesterManagerId: 'mgr-1',
      targetUserId: 'mgr-1',
      targetManagerId: null,
    }),
    true
  );
  assert.equal(
    canReviewShiftSwap({
      role: 'manager',
      status: 'pending_admin',
      actorId: 'mgr-1',
      requesterId: 'emp-1',
      requesterManagerId: 'mgr-1',
      targetUserId: 'emp-9',
      targetManagerId: 'mgr-2',
    }),
    false
  );
  assert.equal(
    swapRequiresSuperAdminApproval({
      role: 'manager',
      status: 'pending_admin',
      actorId: 'mgr-1',
      requesterId: 'emp-1',
      requesterManagerId: 'mgr-1',
      targetUserId: 'emp-9',
      targetManagerId: 'mgr-2',
    }),
    true
  );
  assert.equal(
    canReviewShiftSwap({
      role: 'super_admin',
      status: 'pending_admin',
      actorId: 'admin-1',
      requesterId: 'emp-1',
      requesterManagerId: 'mgr-1',
      targetUserId: 'emp-9',
      targetManagerId: 'mgr-2',
    }),
    true
  );
  assert.equal(
    swapInvolvesDirectReport({
      managerId: 'mgr-1',
      requesterId: 'emp-1',
      requesterManagerId: 'mgr-1',
      targetUserId: 'emp-9',
      targetManagerId: 'mgr-2',
    }),
    true
  );
  assert.equal(
    canReviewShiftSwap({
      role: 'manager',
      status: 'pending_peer',
      actorId: 'mgr-1',
      requesterId: 'emp-1',
      requesterManagerId: 'mgr-1',
      targetUserId: 'emp-2',
      targetManagerId: 'mgr-1',
    }),
    false
  );
});

await runCase('advance cap message is localized and HTML5 max is not required', () => {
  const ar = employeeAdvanceCapMessage({
    isRtl: true,
    amount: 6000,
    remainingAllowed: 5000,
    maxAllowed: 5000,
  });
  const en = employeeAdvanceCapMessage({
    isRtl: false,
    amount: 6000,
    remainingAllowed: 5000,
    maxAllowed: 5000,
  });
  assert.ok(ar && ar.includes('يتجاوز'));
  assert.ok(en && en.includes('exceeds remaining available advance'));
  assert.equal(
    employeeAdvanceCapMessage({ isRtl: false, amount: 1000, remainingAllowed: 5000, maxAllowed: 5000 }),
    null
  );
});

await runCase('manager over-cap RPC errors surface the localized reason instead of Action failed', () => {
  const postgrestError = {
    message:
      'Amount exceeds employee monthly advance limit (5000 EGP) / المبلغ يتجاوز الحد الأقصى الشهري للسلف (5000 ج.م).',
  };
  assert.equal(extractRpcErrorMessage(postgrestError, 'Action failed').includes('5000'), true);
  assert.equal(
    formatAdvanceReviewError(postgrestError, false),
    'Amount exceeds employee monthly advance limit (5000 EGP)'
  );
  assert.equal(
    formatAdvanceReviewError(postgrestError, true),
    'المبلغ يتجاوز الحد الأقصى الشهري للسلف (5000 ج.م).'
  );
  assert.equal(formatAdvanceReviewError({}, false), 'Action failed');
  assert.equal(
    localizeBilingualRpcError('Company monthly advance budget limit (10 EGP) reached / تم الاستهلاك.', true),
    'تم الاستهلاك.'
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
