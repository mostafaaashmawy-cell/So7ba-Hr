/**
 * Single source of truth for plan-tier feature access.
 *
 * CRITICAL LEGACY RULE: when `plan_tier` is NULL / unknown (legacy or custom
 * tenants such as production client صحبة وعيلة and test tenant Ashmawy Org),
 * no feature is restricted. Existing `tenant_settings.enable_*` flags still apply.
 *
 * Explicit tiers match `tenants.plan_tier`: starter | growth | scale | business.
 */

export type PlanTierName = 'starter' | 'growth' | 'scale' | 'business';

function isExplicitPlanTier(value: unknown): value is PlanTierName {
  return value === 'starter' || value === 'growth' || value === 'scale' || value === 'business';
}

export type PlanFeature =
  | 'shifts_roster'
  | 'bulk_payroll'
  | 'expiry_alerts'
  | 'advances'
  | 'kpis';

export const PLAN_FEATURES: PlanFeature[] = [
  'shifts_roster',
  'bulk_payroll',
  'expiry_alerts',
  'advances',
  'kpis',
];

/**
 * Advanced modules unlocked per explicit tier.
 * Starter keeps core HR (attendance, leaves, single payroll, directory) plus
 * compliance expiry alerts. Growth adds workforce operations. Scale/Business
 * add bulk payroll and bank CSV.
 */
export const PLAN_FEATURE_MATRIX: Record<PlanTierName, Record<PlanFeature, boolean>> = {
  starter: {
    shifts_roster: false,
    bulk_payroll: false,
    expiry_alerts: true,
    advances: false,
    kpis: false,
  },
  growth: {
    shifts_roster: true,
    bulk_payroll: false,
    expiry_alerts: true,
    advances: true,
    kpis: true,
  },
  scale: {
    shifts_roster: true,
    bulk_payroll: true,
    expiry_alerts: true,
    advances: true,
    kpis: true,
  },
  business: {
    shifts_roster: true,
    bulk_payroll: true,
    expiry_alerts: true,
    advances: true,
    kpis: true,
  },
};

export function isLegacyPlanTier(planTier: string | null | undefined): boolean {
  return planTier == null || planTier === '' || !isExplicitPlanTier(planTier);
}

export function isPlanFeatureAllowed(
  planTier: string | null | undefined,
  feature: PlanFeature
): boolean {
  if (isLegacyPlanTier(planTier)) return true;
  return PLAN_FEATURE_MATRIX[planTier as PlanTierName][feature] === true;
}

export function requiredPlanForFeature(feature: PlanFeature): PlanTierName {
  if (PLAN_FEATURE_MATRIX.starter[feature]) return 'starter';
  if (PLAN_FEATURE_MATRIX.growth[feature]) return 'growth';
  if (PLAN_FEATURE_MATRIX.scale[feature]) return 'scale';
  return 'business';
}

export function planFeatureLabel(feature: PlanFeature, isRtl: boolean): string {
  switch (feature) {
    case 'shifts_roster':
      return isRtl ? 'الورديات وجداول الدوام' : 'Shifts & Roster';
    case 'bulk_payroll':
      return isRtl ? 'مسير الرواتب الجماعي وملف البنك' : 'Bulk Payroll & Bank CSV';
    case 'expiry_alerts':
      return isRtl ? 'تنبيهات انتهاء المستندات والعقود' : 'Expiry Alerts';
    case 'advances':
      return isRtl ? 'السلف' : 'Salary Advances';
    case 'kpis':
      return isRtl ? 'الأهداف ومؤشرات الأداء' : 'KPIs & Targets';
    default:
      return feature;
  }
}

export function upgradePromptCopy(
  feature: PlanFeature,
  planTier: string | null | undefined,
  isRtl: boolean
): { title: string; body: string; badge: string } {
  const featureLabel = planFeatureLabel(feature, isRtl);
  const needed = requiredPlanForFeature(feature);
  const neededLabel = needed.charAt(0).toUpperCase() + needed.slice(1);
  const current = isLegacyPlanTier(planTier)
    ? isRtl
      ? 'باقة قديمة / مخصصة'
      : 'Legacy / Custom'
    : String(planTier);

  if (isRtl) {
    return {
      badge: `يتطلب ${neededLabel}`,
      title: `${featureLabel} غير متاحة في باقة ${current}`,
      body: `هذه الوحدة متاحة بدءاً من باقة ${neededLabel}. تواصل مع إدارة المنصة لترقية الاشتراك. لن يتم إخفاء بياناتك الحالية.`,
    };
  }

  return {
    badge: `Requires ${neededLabel}`,
    title: `${featureLabel} is not included in the ${current} plan`,
    body: `This module is available from the ${neededLabel} plan. Contact the platform owner to upgrade. Your existing records stay intact.`,
  };
}

/**
 * Combined gate: plan tier first, then the tenant's own enable_* toggle.
 * Legacy NULL tiers skip plan restrictions and only honor tenant settings.
 */
export function isTenantFeatureAvailable(params: {
  planTier: string | null | undefined;
  feature: PlanFeature;
  tenantToggleEnabled?: boolean;
}): boolean {
  if (!isPlanFeatureAllowed(params.planTier, params.feature)) return false;
  if (params.tenantToggleEnabled === false) return false;
  return true;
}
