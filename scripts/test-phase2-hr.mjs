/**
 * Phase 2 unit tests:
 *   - Cairo calendar expiry status / days remaining (no timezone off-by-one)
 *   - plan-tier feature gating with NULL legacy compatibility
 *   - guided onboarding checklist completion from real tenant signals
 *
 * Run with: node scripts/test-phase2-hr.mjs
 */
import assert from 'node:assert/strict';
import {
  classifyExpiryStatus,
  collectEmployeeExpiries,
  daysRemainingUntil,
  filterActionableExpiries,
  getCairoCalendarDate,
  shouldNotifyThreshold,
  summarizeExpiryItems,
} from '../lib/utils/expiryAlerts.ts';
import {
  isLegacyPlanTier,
  isPlanFeatureAllowed,
  isTenantFeatureAvailable,
  requiredPlanForFeature,
} from '../lib/planGating.ts';
import { computeOnboardingChecklist } from '../lib/utils/onboardingChecklist.ts';
import {
  formatCairoClockTime,
  formatUiDate,
  formatUiNumber,
  formatUiTime,
  getCairoDateParts,
  getCairoDateString,
  getCairoTimeString,
} from '../lib/utils/dateUtils.ts';

let passed = 0;
let failed = 0;

function runCase(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL  ${name}:`, err instanceof Error ? err.message : err);
  }
}

runCase('Cairo calendar date uses Africa/Cairo, not UTC midnight', () => {
  // 2026-12-25 22:30 UTC is already 2026-12-26 in Cairo (UTC+2 in winter).
  const cairo = getCairoCalendarDate(new Date('2026-12-25T22:30:00.000Z'));
  assert.equal(cairo, '2026-12-26');
});

runCase('days remaining is a calendar-day difference without off-by-one', () => {
  assert.equal(daysRemainingUntil('2026-12-26', '2026-12-26'), 0);
  assert.equal(daysRemainingUntil('2026-12-27', '2026-12-26'), 1);
  assert.equal(daysRemainingUntil('2026-12-25', '2026-12-26'), -1);
  assert.equal(daysRemainingUntil('2027-01-25', '2026-12-26'), 30);
  assert.equal(daysRemainingUntil(null, '2026-12-26'), null);
});

runCase('expiry status buckets: expired / 14d / 30d / ok', () => {
  assert.equal(classifyExpiryStatus(-1), 'expired');
  assert.equal(classifyExpiryStatus(0), 'critical_14d');
  assert.equal(classifyExpiryStatus(14), 'critical_14d');
  assert.equal(classifyExpiryStatus(15), 'warning_30d');
  assert.equal(classifyExpiryStatus(30), 'warning_30d');
  assert.equal(classifyExpiryStatus(31), 'ok');
  assert.equal(classifyExpiryStatus(null), null);
});

runCase('collects only configured expiry dates and ignores blanks', () => {
  const items = collectEmployeeExpiries(
    {
      id: 'emp-1',
      full_name: 'Nour',
      manager_id: 'mgr-1',
      contract_end_date: '2026-12-20',
      probation_end_date: '2027-06-01',
      id_expiry_date: '2027-01-10',
      residence_expiry: null,
      passport_expiry: '',
    },
    '2026-12-26'
  );
  assert.equal(items.length, 3);
  const byType = Object.fromEntries(items.map((item) => [item.alertType, item]));
  assert.equal(byType.contract.status, 'expired');
  assert.equal(byType.national_id.status, 'warning_30d');
  assert.equal(byType.probation.status, 'ok');
  assert.equal(filterActionableExpiries(items).length, 2);
  assert.deepEqual(summarizeExpiryItems(items), {
    expired: 1,
    critical_14d: 0,
    warning_30d: 1,
    ok: 1,
  });
});

runCase('30-day and 14-day notification windows exclude already expired dates', () => {
  assert.equal(shouldNotifyThreshold(30, 30), true);
  assert.equal(shouldNotifyThreshold(15, 30), true);
  assert.equal(shouldNotifyThreshold(14, 14), true);
  assert.equal(shouldNotifyThreshold(15, 14), false);
  assert.equal(shouldNotifyThreshold(-1, 30), false);
});

runCase('NULL / unknown plan_tier never restricts features (legacy tenants)', () => {
  assert.equal(isLegacyPlanTier(null), true);
  assert.equal(isLegacyPlanTier(undefined), true);
  assert.equal(isLegacyPlanTier(''), true);
  assert.equal(isPlanFeatureAllowed(null, 'shifts_roster'), true);
  assert.equal(isPlanFeatureAllowed(null, 'bulk_payroll'), true);
  assert.equal(isPlanFeatureAllowed(null, 'advances'), true);
  assert.equal(isPlanFeatureAllowed('legacy-custom', 'kpis'), true);
  assert.equal(
    isTenantFeatureAvailable({ planTier: null, feature: 'shifts_roster', tenantToggleEnabled: true }),
    true
  );
  assert.equal(
    isTenantFeatureAvailable({ planTier: null, feature: 'advances', tenantToggleEnabled: false }),
    false
  );
});

runCase('explicit starter/growth/scale/business matrix matches published tier names', () => {
  assert.equal(isPlanFeatureAllowed('starter', 'expiry_alerts'), true);
  assert.equal(isPlanFeatureAllowed('starter', 'shifts_roster'), false);
  assert.equal(isPlanFeatureAllowed('starter', 'bulk_payroll'), false);
  assert.equal(isPlanFeatureAllowed('starter', 'advances'), false);
  assert.equal(isPlanFeatureAllowed('growth', 'shifts_roster'), true);
  assert.equal(isPlanFeatureAllowed('growth', 'kpis'), true);
  assert.equal(isPlanFeatureAllowed('growth', 'bulk_payroll'), false);
  assert.equal(isPlanFeatureAllowed('scale', 'bulk_payroll'), true);
  assert.equal(isPlanFeatureAllowed('business', 'bulk_payroll'), true);
  assert.equal(requiredPlanForFeature('bulk_payroll'), 'scale');
  assert.equal(requiredPlanForFeature('shifts_roster'), 'growth');
});

runCase('onboarding checklist reads real tenant signals and stays practical', () => {
  const incomplete = computeOnboardingChecklist({
    companyName: 'صحبة وعيلة',
    workStartTime: '09:00',
    workEndTime: '17:00',
    workDays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'],
    departmentCount: 1,
    employeeCount: 1,
    adminUserId: 'admin-1',
    employeeIds: ['admin-1'],
    enableShifts: false,
    shiftCount: 0,
    configuredLeaveBalanceCount: 0,
    holidayCount: 0,
    attendanceCount: 0,
    payrollCount: 0,
  });
  assert.equal(incomplete.completedCount, 2);
  assert.equal(incomplete.allComplete, false);

  const complete = computeOnboardingChecklist({
    companyName: 'صحبة وعيلة',
    workStartTime: '09:00',
    workEndTime: '17:00',
    workDays: ['Sunday'],
    geofencingLat: 30.04,
    geofencingLng: 31.23,
    departmentCount: 2,
    employeeCount: 4,
    adminUserId: 'admin-1',
    employeeIds: ['admin-1', 'emp-2'],
    enableShifts: true,
    shiftCount: 1,
    configuredLeaveBalanceCount: 0,
    holidayCount: 0,
    attendanceCount: 3,
    payrollCount: 0,
  });
  assert.equal(complete.completedCount, 5);
  assert.equal(complete.allComplete, true);
});

runCase('Cairo helpers stay stable across the UTC/Cairo midnight boundary', () => {
  const instant = new Date('2026-12-30T22:30:00.000Z'); // 00:30 Cairo on 31 Dec
  assert.equal(getCairoDateString(instant), '2026-12-31');
  assert.equal(getCairoTimeString(instant), '00:30');
  assert.deepEqual(getCairoDateParts(instant), {
    year: 2026,
    month: 12,
    day: 31,
    hour: 0,
    minute: 30,
    second: 0,
  });
});

runCase('UI formatters pin locale and Africa/Cairo timezone', () => {
  const instant = new Date('2026-12-15T22:30:00.000Z');
  assert.equal(formatUiNumber(12500, false), '12,500');
  assert.equal(formatUiDate(instant, false), '12/16/2026');
  assert.match(formatUiTime(instant, false), /12:30/);
});

runCase('Cairo navbar clock shows hours and minutes without seconds', () => {
  const instant = new Date('2026-12-30T23:24:00.000Z');
  assert.equal(formatCairoClockTime(instant, true), '٠١:٢٤ ص');
  assert.equal(formatCairoClockTime(instant, false), '01:24 AM');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
