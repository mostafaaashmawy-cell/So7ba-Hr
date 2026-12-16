/**
 * Zero-dependency unit test suite for lib/plans.ts (PR C — Plans, Extra Seats, Add-ons, MRR & Standing).
 * Run with: node scripts/test-plans.mjs
 */
import assert from 'node:assert/strict';
import {
  EXTRA_SEAT_PRICE_ANNUAL_EGP,
  EXTRA_SEAT_PRICE_MONTHLY_EGP,
  GRACE_PERIOD_DAYS,
  PLAN_TIERS,
  calculateSeatAddonTotal,
  calculateSubscriptionOrderTotal,
  cairoEndOfDayIso,
  computeEffectiveMaxEmployeesForRenewal,
  computeInitialClientExtraSeats,
  computeMaxEmployeesAfterAddon,
  computeOrderPeriodMonths,
  computePlatformMrr,
  evaluateSubscriptionStanding,
  extraSeatPrice,
  findPendingPlanApplications,
  getActiveSeatAddonSeats,
  getCairoDateOnly,
  getExpiredSeatAddons,
  isFeatureAllowed,
  isSeatAddonExpired,
  normalizeOrderMrr,
  priceFor,
  seatCap,
} from '../lib/plans.ts';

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

// 1. priceFor / seatCap / extraSeatPrice / isFeatureAllowed
runCase('priceFor returns published EGP prices for starter/growth/scale and null for business/semi_annual', () => {
  assert.equal(priceFor('starter', 'monthly'), 600);
  assert.equal(priceFor('starter', 'annual'), 6000);
  assert.equal(priceFor('growth', 'monthly'), 1200);
  assert.equal(priceFor('growth', 'annual'), 12000);
  assert.equal(priceFor('scale', 'monthly'), 2000);
  assert.equal(priceFor('scale', 'annual'), 20000);
  assert.equal(priceFor('business', 'monthly'), null);
  assert.equal(priceFor('business', 'annual'), null);
  assert.equal(priceFor('starter', 'semi_annual'), null);
});

runCase('seatCap returns 15 / 50 / 100 / null for starter / growth / scale / business', () => {
  assert.equal(seatCap('starter'), 15);
  assert.equal(seatCap('growth'), 50);
  assert.equal(seatCap('scale'), 100);
  assert.equal(seatCap('business'), null);
  assert.equal(PLAN_TIERS.starter.blueprintsCount, 10);
  assert.equal(PLAN_TIERS.growth.prioritySupport, true);
  assert.equal(PLAN_TIERS.starter.prioritySupport, false);
});

runCase('extraSeatPrice returns 50 monthly, 500 annual, 300 legacy semi_annual', () => {
  assert.equal(extraSeatPrice('monthly'), EXTRA_SEAT_PRICE_MONTHLY_EGP);
  assert.equal(extraSeatPrice('annual'), EXTRA_SEAT_PRICE_ANNUAL_EGP);
  assert.equal(extraSeatPrice('monthly'), 50);
  assert.equal(extraSeatPrice('annual'), 500);
  assert.equal(extraSeatPrice('semi_annual'), 300);
});

runCase('isFeatureAllowed returns true for all tiers including legacy null', () => {
  assert.equal(isFeatureAllowed('starter', 'payroll'), true);
  assert.equal(isFeatureAllowed('growth', 'attendance'), true);
  assert.equal(isFeatureAllowed('business', 'analytics'), true);
  assert.equal(isFeatureAllowed(null, 'leaves'), true);
});

// 2. Subscription order totals (default + custom promotional unit prices + max_employees)
runCase('subscription order total = tier price + (extra seats × default price) and updates max_employees', () => {
  const resAnnual = calculateSubscriptionOrderTotal({
    tier: 'starter',
    cycle: 'annual',
    extraSeats: 5,
  });
  assert.equal(resAnnual.basePrice, 6000);
  assert.equal(resAnnual.extraSeatUnitPrice, 500);
  assert.equal(resAnnual.extraSeatsTotal, 2500);
  assert.equal(resAnnual.total, 8500);
  assert.equal(resAnnual.maxEmployees, 20); // 15 + 5

  const resMonthly = calculateSubscriptionOrderTotal({
    tier: 'growth',
    cycle: 'monthly',
    extraSeats: 10,
  });
  assert.equal(resMonthly.basePrice, 1200);
  assert.equal(resMonthly.extraSeatUnitPrice, 50);
  assert.equal(resMonthly.extraSeatsTotal, 500);
  assert.equal(resMonthly.total, 1700);
  assert.equal(resMonthly.maxEmployees, 60); // 50 + 10
});

runCase('subscription order total supports manual promotional extra-seat unit price on any tier', () => {
  const promoMonthly = calculateSubscriptionOrderTotal({
    tier: 'scale',
    cycle: 'monthly',
    extraSeats: 12,
    extraSeatUnitPrice: 30,
  });
  assert.equal(promoMonthly.basePrice, 2000);
  assert.equal(promoMonthly.extraSeatUnitPrice, 30);
  assert.equal(promoMonthly.extraSeatsTotal, 360);
  assert.equal(promoMonthly.total, 2360);
  assert.equal(promoMonthly.maxEmployees, 112); // 100 + 12

  const promoAnnual = calculateSubscriptionOrderTotal({
    tier: 'growth',
    cycle: 'annual',
    extraSeats: 4,
    extraSeatUnitPrice: 400,
  });
  assert.equal(promoAnnual.total, 13600); // 12000 + 4 * 400
  assert.equal(promoAnnual.maxEmployees, 54);

  const businessCustom = calculateSubscriptionOrderTotal({
    tier: 'business',
    cycle: 'annual',
    customBasePrice: 30000,
    extraSeats: 20,
    extraSeatUnitPrice: 350,
  });
  assert.equal(businessCustom.total, 37000); // 30000 + 20 * 350
  assert.equal(businessCustom.maxEmployees, null); // Business quota set manually
});

// 3. Add-on order total & max_employees after add-on
runCase('add-on total = seats × manual price per seat, and computeMaxEmployeesAfterAddon adds seats', () => {
  assert.equal(calculateSeatAddonTotal(5, 40), 200);
  assert.equal(calculateSeatAddonTotal(10, 500), 5000);
  assert.equal(calculateSeatAddonTotal(3, 0), 0);
  assert.equal(calculateSeatAddonTotal(-2, 50), 0);

  // Client on Starter (15 seats) buys 5-seat add-on -> 20 seats
  assert.equal(computeMaxEmployeesAfterAddon(15, 5), 20);
  // Client on legacy Ashmawy Org (10 seats) buys 4-seat add-on -> 14 seats
  assert.equal(computeMaxEmployeesAfterAddon(10, 4), 14);
  // Unlimited tenant (max_employees = null) stays unlimited (null)
  assert.equal(computeMaxEmployeesAfterAddon(null, 10), null);
  assert.equal(computeMaxEmployeesAfterAddon(undefined, 5), null);
});

runCase('renewal & tier change preserve active paid add-on seats, manual extra seats, and legacy quotas', () => {
  const now = new Date('2026-06-15T10:00:00Z');
  const orders = [
    {
      id: 'addon-active',
      tenant_id: 't-1',
      company_name: 'Acme Co',
      order_kind: 'seat_addon',
      payment_status: 'paid',
      extra_seats: 8,
      starts_at: '2026-03-01',
      expires_at: '2026-12-31',
      amount: 3200,
    },
    {
      id: 'addon-expired',
      tenant_id: 't-1',
      company_name: 'Acme Co',
      order_kind: 'seat_addon',
      payment_status: 'paid',
      extra_seats: 4,
      starts_at: '2026-01-01',
      expires_at: '2026-04-01',
      amount: 1000,
    },
    {
      id: 'addon-pending',
      tenant_id: 't-1',
      company_name: 'Acme Co',
      order_kind: 'seat_addon',
      payment_status: 'pending',
      extra_seats: 6,
      starts_at: '2026-06-01',
      expires_at: '2026-12-31',
      amount: 2000,
    },
  ];

  // Active paid add-on seats = 8 (expired 4 and pending 6 excluded from active auto-sum)
  const activeAddonSeats = getActiveSeatAddonSeats('t-1', 'Acme Co', orders, now);
  assert.equal(activeAddonSeats, 8);

  // Renewal on Growth (50) + 5 extra on main order + 8 active add-on = 63
  assert.equal(
    computeEffectiveMaxEmployeesForRenewal({
      tier: 'growth',
      orderExtraSeats: 5,
      activeAddonSeats,
      currentMaxEmployees: 28,
    }),
    63
  );

  // Renewal when all add-ons are expired (activeAddonSeats = 0): Growth (50) + 3 extra = 53
  assert.equal(
    computeEffectiveMaxEmployeesForRenewal({
      tier: 'growth',
      orderExtraSeats: 3,
      activeAddonSeats: 0,
      currentMaxEmployees: 50,
    }),
    53
  );

  // ClientDetailsModal: tenant on Starter (15) with max=28 and 8 active add-on seats => 5 manual extra seats
  const initialExtra = computeInitialClientExtraSeats(28, 'starter', activeAddonSeats);
  assert.equal(initialExtra, 5);
  // Changing tier Starter -> Scale (100) keeps both 5 manual extra + 8 active add-on = 113
  assert.equal(
    computeEffectiveMaxEmployeesForRenewal({
      tier: 'scale',
      orderExtraSeats: initialExtra,
      activeAddonSeats,
      currentMaxEmployees: 28,
    }),
    113
  );

  // Legacy tenant (plan_tier = null, max_employees = 200) keeps 200 unless explicitly changed
  assert.equal(
    computeEffectiveMaxEmployeesForRenewal({
      tier: null,
      orderExtraSeats: 0,
      activeAddonSeats: 0,
      currentMaxEmployees: 200,
    }),
    200
  );
});

runCase('cairoEndOfDayIso computes end-of-day in Africa/Cairo across winter (UTC+2) and DST (UTC+3)', () => {
  // Winter in Cairo (December = UTC+2): 2026-12-31 23:59:59+02:00 === 2026-12-31T21:59:59.000Z
  assert.equal(cairoEndOfDayIso('2026-12-31'), '2026-12-31T21:59:59.000Z');
  // Summer DST in Cairo (July = UTC+3): 2026-07-15 23:59:59+03:00 === 2026-07-15T20:59:59.000Z
  assert.equal(cairoEndOfDayIso('2026-07-15'), '2026-07-15T20:59:59.000Z');
});

runCase('findPendingPlanApplications identifies claimed invitations awaiting plan & mirror-order linking', () => {
  const tenants = [
    {
      id: 'tenant-new',
      name: 'New Client Co',
      plan_tier: null,
      max_employees: 50,
      super_admin: { id: 'user-founder' },
    },
    {
      id: 'tenant-applied',
      name: 'Already Applied Co',
      plan_tier: 'starter',
      max_employees: 20,
      super_admin: { id: 'user-applied' },
    },
  ];
  const invitations = [
    {
      id: 'inv-1',
      company_name: 'New Client Co',
      is_used: true,
      used_by: 'user-founder',
      used_at: '2026-12-10T10:00:00Z',
      plan_type: 'annual',
      plan_tier: 'growth',
      extra_seats: 10,
    },
    {
      id: 'inv-2',
      company_name: 'Already Applied Co',
      is_used: true,
      used_by: 'user-applied',
      used_at: '2026-12-01T10:00:00Z',
      plan_type: 'annual',
      plan_tier: 'starter',
      extra_seats: 5,
    },
  ];
  const orders = [
    {
      id: 'ord-mirror-1',
      order_number: 'ORD-MIRROR1',
      invitation_id: 'inv-1',
      tenant_id: null,
      company_name: 'New Client Co',
      amount: 17000,
    },
    {
      id: 'ord-mirror-2',
      order_number: 'ORD-MIRROR2',
      invitation_id: 'inv-2',
      tenant_id: 'tenant-applied',
      company_name: 'Already Applied Co',
      amount: 8500,
    },
  ];

  const pending = findPendingPlanApplications(tenants, invitations, orders);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].tenant.id, 'tenant-new');
  assert.equal(pending[0].targetPlanTier, 'growth');
  assert.equal(pending[0].targetMaxEmployees, 60); // 50 + 10
  assert.equal(pending[0].mirrorOrder?.id, 'ord-mirror-1');
  assert.equal(pending[0].startsAt, '2026-12-10');
  assert.equal(pending[0].expiresAt, '2027-12-10');
});

// 4. Expired add-on detection (Africa/Cairo calendar date edge)
runCase('expired add-on detection respects Africa/Cairo midnight boundary and payment_status', () => {
  // 2026-12-16 21:30 UTC == 2026-12-16 23:30 Africa/Cairo (still Dec 16 in Cairo)
  const beforeCairoMidnight = new Date('2026-12-16T21:30:00Z');
  // 2026-12-16 22:30 UTC == 2026-12-17 00:30 Africa/Cairo (now Dec 17 in Cairo)
  const afterCairoMidnight = new Date('2026-12-16T22:30:00Z');

  assert.equal(getCairoDateOnly(beforeCairoMidnight), '2026-12-16');
  assert.equal(getCairoDateOnly(afterCairoMidnight), '2026-12-17');

  const addonExpiringDec16 = {
    id: 'addon-1',
    order_kind: 'seat_addon',
    payment_status: 'paid',
    expires_at: '2026-12-16',
    amount: 2000,
    extra_seats: 5,
  };
  const pendingAddon = {
    id: 'addon-2',
    order_kind: 'seat_addon',
    payment_status: 'pending',
    expires_at: '2026-12-01',
    amount: 1000,
    extra_seats: 2,
  };
  const mainOrder = {
    id: 'main-1',
    order_kind: 'subscription',
    payment_status: 'paid',
    expires_at: '2026-12-01',
    amount: 6000,
  };

  // Still active on Dec 16 23:30 Cairo time
  assert.equal(isSeatAddonExpired(addonExpiringDec16, beforeCairoMidnight), false);
  // Expired on Dec 17 00:30 Cairo time
  assert.equal(isSeatAddonExpired(addonExpiringDec16, afterCairoMidnight), true);
  // Pending add-ons and main subscriptions are NOT flagged as expired seat add-ons
  assert.equal(isSeatAddonExpired(pendingAddon, afterCairoMidnight), false);
  assert.equal(isSeatAddonExpired(mainOrder, afterCairoMidnight), false);

  const expiredList = getExpiredSeatAddons([addonExpiringDec16, pendingAddon, mainOrder], afterCairoMidnight);
  assert.equal(expiredList.length, 1);
  assert.equal(expiredList[0].id, 'addon-1');
});

// 5. MRR normalization: legacy semi_annual, legacy NULL order_kind, and active/expired seat_addon
runCase('MRR math preserves legacy semi_annual (/6) and NULL order_kind, and normalizes active seat_addon by its period', () => {
  const now = new Date('2026-06-15T10:00:00Z');

  // Period calculation checks
  assert.equal(computeOrderPeriodMonths('2026-01-15', '2026-04-15'), 3);
  assert.equal(computeOrderPeriodMonths('2026-01-01', '2027-01-01'), 12);
  assert.equal(computeOrderPeriodMonths('2026-01-01', '2026-07-01'), 6);

  const legacySemiAnnual = normalizeOrderMrr({
    order_kind: null,
    billing_cycle: 'semi_annual',
    amount: 6000,
    payment_status: 'paid',
  });
  assert.equal(legacySemiAnnual.divisorMonths, 6);
  assert.equal(legacySemiAnnual.monthlyAmount, 1000);

  const addon3Months = normalizeOrderMrr({
    order_kind: 'seat_addon',
    starts_at: '2026-05-01',
    expires_at: '2026-08-01',
    amount: 900,
    payment_status: 'paid',
    extra_seats: 6,
  });
  assert.equal(addon3Months.divisorMonths, 3);
  assert.equal(addon3Months.monthlyAmount, 300);

  const tenants = [
    { id: 't-legacy', name: 'Legacy SemiAnnual Co', subscription_status: 'active', subscription_plan: 'semi_annual', plan_tier: null },
    { id: 't-growth', name: 'Growth + Addon Co', subscription_status: 'active', subscription_plan: 'annual', plan_tier: 'growth' },
  ];

  const orders = [
    // Legacy order with order_kind undefined + semi_annual -> 6,000 / 6 = 1,000 EGP/mo
    {
      id: 'o-1',
      tenant_id: 't-legacy',
      company_name: 'Legacy SemiAnnual Co',
      plan_type: 'semi_annual',
      billing_cycle: 'semi_annual',
      amount: 6000,
      payment_status: 'paid',
    },
    // Growth annual main order -> 12,000 / 12 = 1,000 EGP/mo
    {
      id: 'o-2',
      tenant_id: 't-growth',
      company_name: 'Growth + Addon Co',
      order_kind: 'subscription',
      plan_type: 'annual',
      billing_cycle: 'annual',
      amount: 12000,
      payment_status: 'paid',
    },
    // Active 4-month seat add-on -> 1,200 / 4 = 300 EGP/mo
    {
      id: 'o-3',
      tenant_id: 't-growth',
      company_name: 'Growth + Addon Co',
      order_kind: 'seat_addon',
      parent_order_id: 'o-2',
      starts_at: '2026-04-15',
      expires_at: '2026-08-15',
      amount: 1200,
      extra_seats: 6,
      extra_seat_unit_price: 200,
      payment_status: 'paid',
    },
    // Expired seat add-on -> MUST NOT contribute to active MRR
    {
      id: 'o-4',
      tenant_id: 't-growth',
      company_name: 'Growth + Addon Co',
      order_kind: 'seat_addon',
      parent_order_id: 'o-2',
      starts_at: '2026-01-01',
      expires_at: '2026-03-01',
      amount: 1000,
      extra_seats: 5,
      extra_seat_unit_price: 200,
      payment_status: 'paid',
    },
  ];

  const mrr = computePlatformMrr(tenants, orders, now);
  assert.equal(mrr.totalMrr, 2300); // 1000 + (1000 + 300)
  assert.equal(mrr.totalArr, 27600);
  const growthRow = mrr.breakdowns.find((b) => b.tenantId === 't-growth');
  assert.equal(growthRow?.mainOrderMrr, 1000);
  assert.equal(growthRow?.addonMrr, 300);
  assert.equal(growthRow?.activeAddonOrdersCount, 1);
  assert.equal(growthRow?.activeAddonSeats, 6);
});

// 6. Standing & 7-day grace logic (including Africa/Cairo date edge)
runCase('evaluateSubscriptionStanding handles healthy, expiring_soon, 7-day grace, expired, and suspended', () => {
  assert.equal(GRACE_PERIOD_DAYS, 7);
  const now = new Date('2026-12-20T10:00:00Z'); // Cairo: 2026-12-20 12:00

  const healthy = evaluateSubscriptionStanding({
    subscriptionStatus: 'active',
    subscriptionExpiresAt: '2027-03-01',
    now,
  });
  assert.equal(healthy.goodStanding, true);
  assert.equal(healthy.inGrace, false);
  assert.equal(healthy.bannerState, 'healthy');

  const expiringSoon = evaluateSubscriptionStanding({
    subscriptionStatus: 'active',
    subscriptionExpiresAt: '2026-12-30',
    now,
  });
  assert.equal(expiringSoon.goodStanding, true);
  assert.equal(expiringSoon.inGrace, false);
  assert.equal(expiringSoon.bannerState, 'expiring_soon');
  assert.equal(expiringSoon.daysUntilExpiry, 10);

  // Expired 3 days ago -> in_grace, still goodStanding
  const graceDay3 = evaluateSubscriptionStanding({
    subscriptionStatus: 'active',
    subscriptionExpiresAt: '2026-12-17',
    now,
  });
  assert.equal(graceDay3.inGrace, true);
  assert.equal(graceDay3.goodStanding, true);
  assert.equal(graceDay3.bannerState, 'in_grace');
  assert.equal(graceDay3.graceDaysRemaining, 4);

  // Expired 7 days ago -> still within 7-day grace
  const graceDay7 = evaluateSubscriptionStanding({
    subscriptionStatus: 'active',
    subscriptionExpiresAt: '2026-12-13',
    now,
  });
  assert.equal(graceDay7.inGrace, true);
  assert.equal(graceDay7.goodStanding, true);
  assert.equal(graceDay7.bannerState, 'in_grace');

  // Expired 8 days ago -> past 7-day grace -> expired, NOT goodStanding
  const expiredDay8 = evaluateSubscriptionStanding({
    subscriptionStatus: 'active',
    subscriptionExpiresAt: '2026-12-12',
    now,
  });
  assert.equal(expiredDay8.inGrace, false);
  assert.equal(expiredDay8.goodStanding, false);
  assert.equal(expiredDay8.bannerState, 'expired');

  // Suspended -> never in good standing regardless of future expiry
  const suspended = evaluateSubscriptionStanding({
    subscriptionStatus: 'suspended',
    subscriptionExpiresAt: '2027-12-31',
    now,
  });
  assert.equal(suspended.inGrace, false);
  assert.equal(suspended.goodStanding, false);
  assert.equal(suspended.bannerState, 'suspended');
});

runCase('evaluateSubscriptionStanding Africa/Cairo date edge: 21:30Z vs 22:30Z on expiry day + day 7 grace edge', () => {
  // Expiry = 2026-12-16
  // At 2026-12-16T21:30:00Z -> Cairo is 2026-12-16 23:30 -> still on expiry day (expiring_soon, NOT in_grace)
  const cairoEndOfExpiryDay = evaluateSubscriptionStanding({
    subscriptionStatus: 'active',
    subscriptionExpiresAt: '2026-12-16',
    now: new Date('2026-12-16T21:30:00Z'),
  });
  assert.equal(cairoEndOfExpiryDay.bannerState, 'expiring_soon');
  assert.equal(cairoEndOfExpiryDay.inGrace, false);
  assert.equal(cairoEndOfExpiryDay.goodStanding, true);
  assert.equal(cairoEndOfExpiryDay.daysUntilExpiry, 0);

  // At 2026-12-16T22:30:00Z -> Cairo is 2026-12-17 00:30 -> day 1 past expiry (in_grace!)
  const cairoFirstHourAfterExpiry = evaluateSubscriptionStanding({
    subscriptionStatus: 'active',
    subscriptionExpiresAt: '2026-12-16',
    now: new Date('2026-12-16T22:30:00Z'),
  });
  assert.equal(cairoFirstHourAfterExpiry.bannerState, 'in_grace');
  assert.equal(cairoFirstHourAfterExpiry.inGrace, true);
  assert.equal(cairoFirstHourAfterExpiry.goodStanding, true);
  assert.equal(cairoFirstHourAfterExpiry.daysUntilExpiry, -1);

  // Grace end edge: expiry 2026-12-16 + 7 days = 2026-12-23
  // At 2026-12-23T21:30:00Z -> Cairo is 2026-12-23 23:30 -> day 7 (still in_grace)
  const cairoEndOfGraceDay7 = evaluateSubscriptionStanding({
    subscriptionStatus: 'active',
    subscriptionExpiresAt: '2026-12-16',
    now: new Date('2026-12-23T21:30:00Z'),
  });
  assert.equal(cairoEndOfGraceDay7.inGrace, true);
  assert.equal(cairoEndOfGraceDay7.goodStanding, true);

  // At 2026-12-23T22:30:00Z -> Cairo is 2026-12-24 00:30 -> day 8 (expired, blocked)
  const cairoAfterGraceDay7 = evaluateSubscriptionStanding({
    subscriptionStatus: 'active',
    subscriptionExpiresAt: '2026-12-16',
    now: new Date('2026-12-23T22:30:00Z'),
  });
  assert.equal(cairoAfterGraceDay7.inGrace, false);
  assert.equal(cairoAfterGraceDay7.goodStanding, false);
  assert.equal(cairoAfterGraceDay7.bannerState, 'expired');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
