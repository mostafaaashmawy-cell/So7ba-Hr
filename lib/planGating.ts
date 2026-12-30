/**
 * Single source of truth for plan-tier feature access.
 *
 * Owner decision (31 Dec 2026): every HumAi HR plan includes ALL features.
 * Plans differ only by employee seat limit (`tenants.max_employees`) and the
 * WhatsApp AI assistant monthly request quota.
 *
 * Explicit tiers (`starter` | `growth` | `scale` | `business`) and legacy
 * `plan_tier = NULL` / unknown tenants all receive every feature.
 * Existing `tenant_settings.enable_*` flags still apply and remain the
 * company admin's module on/off switches.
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

const ALL_FEATURES_ENABLED: Record<PlanFeature, boolean> = {
  shifts_roster: true,
  bulk_payroll: true,
  expiry_alerts: true,
  advances: true,
  kpis: true,
};

/**
 * Every explicit tier includes the full HR feature set.
 * Seat caps and WhatsApp AI quotas live in `lib/plans.ts`.
 */
export const PLAN_FEATURE_MATRIX: Record<PlanTierName, Record<PlanFeature, boolean>> = {
  starter: { ...ALL_FEATURES_ENABLED },
  growth: { ...ALL_FEATURES_ENABLED },
  scale: { ...ALL_FEATURES_ENABLED },
  business: { ...ALL_FEATURES_ENABLED },
};

export function isLegacyPlanTier(planTier: string | null | undefined): boolean {
  return planTier == null || planTier === '' || !isExplicitPlanTier(planTier);
}

export function isPlanFeatureAllowed(
  planTier: string | null | undefined,
  feature: PlanFeature
): boolean {
  void planTier;
  void feature;
  return true;
}

/**
 * Combined gate: plan features are always included; the tenant's own
 * `enable_*` toggle remains the module on/off switch.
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
