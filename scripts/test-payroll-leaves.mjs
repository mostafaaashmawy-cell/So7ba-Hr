/**
 * Zero-dependency unit & security regression tests for PR B:
 *   - B1: `lib/utils/payrollLeaves.ts` (single-day `leaves_permissions` excused dates & error guard)
 *   - B2: `lib/utils/advanceApprovalCheck.ts` (Super Admin override warning detector)
 *   - B3: `lib/utils/safeRedirect.ts` (open-redirect hardening incl. `/%09/evil.com` & backslashes)
 *
 * Run with: node scripts/test-payroll-leaves.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  PayrollDataFetchError,
  assertNoPayrollQueryError,
  computePayrollAbsence,
  fetchApprovedLeaveDates,
} from '../lib/utils/payrollLeaves.ts';
import { sanitizeRelativeRedirect } from '../lib/utils/safeRedirect.ts';
import { evaluateAdvanceOverrideWarnings } from '../lib/utils/advanceApprovalCheck.ts';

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

function makeMockSupabase(rows, error = null) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    gte: () => chain,
    lte: async () => ({ data: rows, error }),
  };
  return {
    from: (table) => {
      assert.equal(table, 'leaves_permissions');
      return chain;
    },
  };
}

// ---------------------------------------------------------------------------
// 1. B1 — Payroll Leaves & Error-Swallowing Prevention
// ---------------------------------------------------------------------------
await runCase('B1 active + legacy approved paid leaves excuse absence; unpaid/permission/pending do not', async () => {
  const { paidExcusedDates, unpaidLeaveDates } = await fetchApprovedLeaveDates(
    makeMockSupabase([
      { date: '2026-10-04', type: 'leave', status: 'active', leave_sub_type: 'annual' },
      { date: '2026-10-05', type: 'leave', status: 'approved', leave_sub_type: 'casual' },
      { date: '2026-10-06', type: 'leave', status: 'active', leave_sub_type: 'unpaid' },
      { date: '2026-10-07', type: 'permission', status: 'active', leave_sub_type: null },
      { date: '2026-10-08', type: 'leave', status: 'pending', leave_sub_type: 'annual' },
    ]),
    {
      tenantId: 'tenant-1',
      userId: 'user-1',
      startStr: '2026-10-04',
      endStr: '2026-10-08',
      isRtl: false,
    }
  );

  assert.deepEqual([...paidExcusedDates].sort(), ['2026-10-04', '2026-10-05']);
  assert.deepEqual([...unpaidLeaveDates], ['2026-10-06']);

  const summary = computePayrollAbsence({
    startStr: '2026-10-04',
    endStr: '2026-10-08',
    todayCairoStr: '2026-10-31',
    scheduledWorkDays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'],
    attendedDatesSet: new Set(),
    paidExcusedDates,
    hireDate: '2026-01-01',
    contractEndDate: null,
    dailyRate: 500, // 15,000 EGP / 30
  });

  assert.deepEqual(summary.absentDatesList, ['2026-10-06', '2026-10-07', '2026-10-08']);
  assert.equal(summary.absentDaysCount, 3);
  assert.equal(summary.absenceDeductions, 1500);
});

await runCase('B1 database error on leaves_permissions aborts payroll compilation', async () => {
  await assert.rejects(
    () =>
      fetchApprovedLeaveDates(makeMockSupabase(null, { message: 'RLS denied' }), {
        tenantId: 'tenant-1',
        userId: 'user-1',
        startStr: '2026-10-04',
        endStr: '2026-10-08',
        isRtl: true,
      }),
    (err) => err instanceof PayrollDataFetchError
  );
  assert.doesNotThrow(() => assertNoPayrollQueryError(null, 'attendance', 'الحضور', false));
});

// ---------------------------------------------------------------------------
// 2. B3 — Open-Redirect Hardening (`sanitizeRelativeRedirect`)
// ---------------------------------------------------------------------------
const ORIGIN = 'https://system.humai-hr.com';

for (const malicious of [
  '/%09/evil.com',
  '/\t/evil.com',
  '/%0a/evil.com',
  '/%0d/evil.com',
  '/\n/evil.com',
  '/%5cevil.com',
  '/\\evil.com',
  '//evil.com',
  '///evil.com',
  'https://evil.com/reset-password',
  'http://evil.com',
  'javascript:alert(1)',
  '/platform-admin',
  '/platform-admin/clients',
]) {
  await runCase(`B3 reject malicious redirect: ${JSON.stringify(malicious)}`, async () => {
    const out = sanitizeRelativeRedirect(malicious, ORIGIN, '/reset-password');
    assert.equal(out, '/reset-password');
  });
}

for (const valid of [
  '/reset-password',
  '/dashboard/employee',
  '/dashboard/leaves?tab=pending#top',
]) {
  await runCase(`B3 allow safe relative redirect: ${valid}`, async () => {
    const out = sanitizeRelativeRedirect(valid, ORIGIN, '/fallback');
    assert.equal(out, valid);
  });
}

// ---------------------------------------------------------------------------
// 3. B2 — Super Admin Advance Cap Override Warning Detector
// ---------------------------------------------------------------------------
await runCase('B2 flags basic_salary = 0, over 50% cap, and over company budget for Super Admin confirmation', async () => {
  const warnings = evaluateAdvanceOverrideWarnings({
    advanceId: 'adv-new',
    userId: 'emp-zero',
    amount: 2000,
    month: '2020-01-01', // past month so eligibility-day depends only on past-month rule
    employeeBasicSalary: 0,
    settings: {
      max_advance_percentage: 50,
      advance_eligibility_day: 1,
      max_monthly_tenant_advance_budget: 5000,
    },
    allTenantAdvances: [
      { id: 'adv-existing', user_id: 'emp-other', amount: 4000, month: '2020-01-01', status: 'approved' },
    ],
    isRtl: false,
  });

  // Expect: zero basic salary + exceeds 50% salary cap (0 EGP) + exceeds 5,000 EGP company budget (4,000 + 2,000 = 6,000)
  assert.equal(warnings.length, 3);
});

// ---------------------------------------------------------------------------
// 4. Hotfix regression check — `sales_logs` selects must not reference missing columns
// ---------------------------------------------------------------------------
await runCase('sales_logs queries never select non-existent commission_rate or commission_earned columns', async () => {
  const roots = ['app', 'components', 'lib'];
  const violations = [];

  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && /\.(ts|tsx|js|mjs)$/.test(entry.name)) {
        const content = fs.readFileSync(fullPath, 'utf8');
        const regex = /\.from\(\s*['"]sales_logs['"]\s*\)[\s\S]{0,160}?\.select\(\s*(['"`])([\s\S]*?)\1\s*\)/g;
        let match;
        while ((match = regex.exec(content)) !== null) {
          const selectClause = match[2];
          if (/\bcommission_rate\b|\bcommission_earned\b/.test(selectClause)) {
            violations.push(`${fullPath}: .select(${JSON.stringify(selectClause)})`);
          }
        }
      }
    }
  }

  for (const root of roots) {
    walk(path.resolve(process.cwd(), root));
  }

  assert.deepEqual(
    violations,
    [],
    `Found sales_logs select referencing missing columns:\n${violations.join('\n')}`
  );
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
