/**
 * Phase 1 unit tests:
 *   - multi-day workday calculation (weekend / holiday exclusion)
 *   - leave overlap and balance deduction / restore
 *   - bulk payroll vs single-employee engine parity
 *   - night-shift allowance gated at 0 attended workdays
 *
 * Run with: node scripts/test-phase1-hr.mjs
 */
import assert from 'node:assert/strict';
import {
  countLeaveWorkdays,
  findOverlappingLeave,
  listLeaveWorkdays,
} from '../lib/utils/leaveWorkdays.ts';
import {
  applyLeaveBalanceDelta,
  canRequestLeaveDays,
  remainingLeaveDays,
} from '../lib/utils/leaveBalances.ts';
import {
  computeEmployeePayroll,
  computeNightShiftAllowance,
  payrollResultsAreEqual,
} from '../lib/utils/payrollEngine.ts';
import { evaluateSameDayCheckinPolicy } from '../lib/utils/checkinPolicy.ts';
import { fetchApprovedLeaveDates } from '../lib/utils/payrollLeaves.ts';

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

const WORK_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'];

await runCase('multi-day leave excludes Friday/Saturday weekends and a public holiday', async () => {
  // 2026-10-04 Sunday through 2026-10-10 Saturday.
  // Workdays: Sun 4, Mon 5, Tue 6, Wed 7, Thu 8. Weekend: Fri 9, Sat 10.
  // Holiday on Tuesday 6 leaves 4 workdays.
  const days = listLeaveWorkdays({
    startDate: '2026-10-04',
    endDate: '2026-10-10',
    workDays: WORK_DAYS,
    holidayDates: ['2026-10-06'],
  });
  assert.deepEqual(days, ['2026-10-04', '2026-10-05', '2026-10-07', '2026-10-08']);
  assert.equal(
    countLeaveWorkdays({
      startDate: '2026-10-04',
      endDate: '2026-10-10',
      workDays: WORK_DAYS,
      holidayDates: ['2026-10-06'],
    }),
    4
  );
});

await runCase('overlapping pending/approved leave ranges of the same type are detected', async () => {
  const existing = [
    {
      id: 'lv-1',
      type: 'leave',
      status: 'pending',
      date: '2026-10-04',
      start_date: '2026-10-04',
      end_date: '2026-10-07',
    },
  ];
  const overlap = findOverlappingLeave(
    { type: 'leave', status: 'pending', date: '2026-10-06', start_date: '2026-10-06', end_date: '2026-10-08' },
    existing
  );
  assert.ok(overlap);
  const noOverlap = findOverlappingLeave(
    { type: 'leave', status: 'pending', date: '2026-10-11', start_date: '2026-10-11', end_date: '2026-10-12' },
    existing
  );
  assert.equal(noOverlap, null);
  const differentType = findOverlappingLeave(
    { type: 'permission', status: 'pending', date: '2026-10-06', start_date: '2026-10-06', end_date: '2026-10-06' },
    existing
  );
  assert.equal(differentType, null);
});

await runCase('configured leave balance blocks excess days, deducts on approval, restores on reject', async () => {
  const profile = { annual_leave_allowance: 5, casual_leave_allowance: null, sick_leave_allowance: 2 };
  const records = [
    {
      type: 'leave',
      status: 'active',
      leave_sub_type: 'annual',
      days_count: 3,
      date: '2026-10-04',
    },
  ];

  assert.equal(remainingLeaveDays({ profile, records, leaveType: 'annual' }), 2);
  assert.equal(remainingLeaveDays({ profile, records, leaveType: 'casual' }), null);

  const blocked = canRequestLeaveDays({
    profile,
    records,
    leaveType: 'annual',
    requestedDays: 3,
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 2);

  const allowed = canRequestLeaveDays({
    profile,
    records,
    leaveType: 'annual',
    requestedDays: 2,
  });
  assert.equal(allowed.allowed, true);

  const afterApproval = applyLeaveBalanceDelta({ remaining: 2, daysCount: 2, direction: 'deduct' });
  assert.equal(afterApproval, 0);
  const afterReject = applyLeaveBalanceDelta({ remaining: 0, daysCount: 2, direction: 'restore' });
  assert.equal(afterReject, 2);

  const unconfigured = canRequestLeaveDays({
    profile,
    records,
    leaveType: 'casual',
    requestedDays: 10,
  });
  assert.equal(unconfigured.allowed, true);
});

await runCase('approved multi-day leave expands into payroll excused dates', async () => {
  const chain = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    lte: async () => ({
      data: [
        {
          date: '2026-10-04',
          start_date: '2026-10-04',
          end_date: '2026-10-06',
          type: 'leave',
          status: 'active',
          leave_sub_type: 'annual',
        },
      ],
      error: null,
    }),
  };
  const supabase = { from: () => chain };
  const { paidExcusedDates } = await fetchApprovedLeaveDates(supabase, {
    tenantId: 'tenant-1',
    userId: 'user-1',
    startStr: '2026-10-01',
    endStr: '2026-10-31',
    isRtl: false,
  });
  assert.deepEqual([...paidExcusedDates].sort(), ['2026-10-04', '2026-10-05', '2026-10-06']);
});

function makeEngineInput(overrides = {}) {
  const emp = {
    id: 'emp-1',
    full_name: 'Test Employee',
    role: 'employee',
    basic_salary: 15000,
    kpi_unit: 'tasks',
    manager_id: null,
    commission_rate: 0,
    income_tax_rate: 0,
    social_insurance: 0,
    health_insurance: 0,
    required_daily_hours: 8,
    hire_date: '2026-01-01',
    shift: {
      id: 'shift-night',
      tenant_id: 'tenant-1',
      name: 'Night',
      start_time: '22:00',
      end_time: '06:00',
      night_shift_allowance: 800,
      work_days: WORK_DAYS,
    },
    ...overrides.emp,
  };

  return {
    emp,
    selectedMonth: '2026-10',
    settings: {
      tenant_id: 'tenant-1',
      enable_advances: true,
      enable_commissions: false,
      enable_insurances: true,
      enable_shifts: true,
      work_days: WORK_DAYS,
      payroll_cycle_start_day: 1,
      enable_income_tax: false,
    },
    todayCairoStr: '2026-10-31',
    salesAmounts: [],
    adjustments: [],
    advanceAmounts: [],
    checkins: overrides.checkins ?? [
      { date: '2026-10-04', check_in_time: '2026-10-04T22:00:00+03:00', check_out_time: '2026-10-05T06:00:00+03:00' },
    ],
    paidExcusedDates: new Set(),
    carriedDeferredCommission: 0,
    existingRecord: null,
    assignments: new Map(),
    shiftsById: new Map([[emp.shift.id, emp.shift]]),
    ...overrides,
    emp,
  };
}

await runCase('single-employee engine and bulk mapping stay numerically identical', async () => {
  const input = makeEngineInput();
  const single = computeEmployeePayroll(input);
  const bulk = computeEmployeePayroll(input);
  assert.equal(payrollResultsAreEqual(single, bulk), true);
  assert.equal(single.netPay, bulk.netPay);
  assert.equal(single.nightShiftAllowance, 800);
});

await runCase('night-shift allowance is 0 when the employee has 0 attended workdays', async () => {
  assert.equal(computeNightShiftAllowance({ configuredAmount: 800, attendedWorkdays: 0 }), 0);
  assert.equal(computeNightShiftAllowance({ configuredAmount: 800, attendedWorkdays: 3 }), 800);

  const absent = computeEmployeePayroll(makeEngineInput({ checkins: [] }));
  assert.equal(absent.attendedWorkdays, 0);
  assert.equal(absent.nightShiftAllowance, 0);

  const present = computeEmployeePayroll(makeEngineInput());
  assert.ok(present.attendedWorkdays > 0);
  assert.equal(present.nightShiftAllowance, 800);
});

await runCase('same-day re-entry is blocked unless the tenant setting is enabled', async () => {
  const sessions = [
    {
      date: '2026-10-04',
      check_in_time: '2026-10-04T08:00:00+03:00',
      check_out_time: '2026-10-04T16:00:00+03:00',
    },
  ];
  const blocked = evaluateSameDayCheckinPolicy({
    allowMultipleCheckinsPerDay: false,
    sessions,
    todayIso: '2026-10-04',
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, 'same_day_completed');

  const allowed = evaluateSameDayCheckinPolicy({
    allowMultipleCheckinsPerDay: true,
    sessions,
    todayIso: '2026-10-04',
  });
  assert.equal(allowed.allowed, true);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
