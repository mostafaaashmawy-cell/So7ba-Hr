/**
 * Phase 2 unit tests:
 *   - Cairo calendar expiry status / days remaining (no timezone off-by-one)
 *   - plan-tier feature access: every plan includes all features; tenant toggles still apply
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
  PLAN_FEATURE_MATRIX,
  PLAN_FEATURES,
  isLegacyPlanTier,
  isPlanFeatureAllowed,
  isTenantFeatureAvailable,
} from '../lib/planGating.ts';
import { computeOnboardingChecklist } from '../lib/utils/onboardingChecklist.ts';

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

runCase('every explicit plan includes every HR feature', () => {
  for (const tier of ['starter', 'growth', 'scale', 'business']) {
    for (const feature of PLAN_FEATURES) {
      assert.equal(isPlanFeatureAllowed(tier, feature), true, `${tier} should include ${feature}`);
      assert.equal(PLAN_FEATURE_MATRIX[tier][feature], true, `${tier} matrix should enable ${feature}`);
    }
  }
});

runCase('tenant enable_* toggles still hide modules independently of plan tier', () => {
  assert.equal(
    isTenantFeatureAvailable({
      planTier: 'starter',
      feature: 'shifts_roster',
      tenantToggleEnabled: true,
    }),
    true
  );
  assert.equal(
    isTenantFeatureAvailable({
      planTier: 'starter',
      feature: 'shifts_roster',
      tenantToggleEnabled: false,
    }),
    false
  );
  assert.equal(
    isTenantFeatureAvailable({
      planTier: 'growth',
      feature: 'advances',
      tenantToggleEnabled: false,
    }),
    false
  );
  assert.equal(
    isTenantFeatureAvailable({
      planTier: 'scale',
      feature: 'kpis',
      tenantToggleEnabled: true,
    }),
    true
  );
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

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
