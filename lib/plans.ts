/**
 * Single source of truth for HumAi HR subscription plan tiers, extra-seat pricing,
 * seat add-on order totals, MRR normalization, and subscription standing / grace rules.
 *
 * Published pricing (aligned with humai-hr.com):
 *   - Starter:  up to 15 seats   —  600 EGP/month or  6,000 EGP/year — 30 WhatsApp AI requests/mo
 *   - Growth:   up to 50 seats   — 1,200 EGP/month or 12,000 EGP/year — 100 WhatsApp AI requests/mo
 *   - Scale:    up to 100 seats  — 2,000 EGP/month or 20,000 EGP/year — 200 WhatsApp AI requests/mo
 *   - Business: 100+ seats       — custom price (null)                — 200+ WhatsApp AI requests/mo
 *   - Annual = pay 10 months, get 12.
 *   - Extra employee above tier cap: 50 EGP/month or 500 EGP/year (editable per order).
 *   - All 10 Blueprints (PDF guides) included on every plan; Priority support from Growth+.
 *   - Every plan includes ALL HR features. Plans differ only by employee seat
 *     limit and WhatsApp AI assistant monthly requests.
 */

export type PlanTier = 'starter' | 'growth' | 'scale' | 'business';
export type BillingCycle = 'monthly' | 'annual' | 'semi_annual'; // semi_annual = legacy only
export type NewOrderBillingCycle = 'monthly' | 'annual';
export type OrderKind = 'subscription' | 'seat_addon';

export const GRACE_PERIOD_DAYS = 7;
export const EXPIRING_SOON_WINDOW_DAYS = 14;
export const AI_ADDON_PACK_MESSAGES = 1000;
export const AI_ADDON_PACK_PRICE_EGP = 200;

export const EXTRA_SEAT_PRICE_MONTHLY_EGP = 50;
export const EXTRA_SEAT_PRICE_ANNUAL_EGP = 500;

export interface PlanTierDefinition {
  id: PlanTier;
  name: string;
  labelEn: string;
  labelAr: string;
  /** Maximum included employee seats; null for Business (100+ custom). */
  seatCap: number | null;
  seatCapLabelEn: string;
  seatCapLabelAr: string;
  monthlyPriceEgp: number | null;
  annualPriceEgp: number | null;
  aiMonthlyRequests: number;
  aiRequestsLabelEn: string;
  aiRequestsLabelAr: string;
  blueprintsCount: number;
  prioritySupport: boolean;
}

export const PLAN_TIERS: Record<PlanTier, PlanTierDefinition> = {
  starter: {
    id: 'starter',
    name: 'Starter',
    labelEn: 'Starter',
    labelAr: 'Starter',
    seatCap: 15,
    seatCapLabelEn: 'Up to 15 employees',
    seatCapLabelAr: 'حتى 15 موظفاً',
    monthlyPriceEgp: 600,
    annualPriceEgp: 6000,
    aiMonthlyRequests: 30,
    aiRequestsLabelEn: '30 WhatsApp AI assistant requests / month',
    aiRequestsLabelAr: '30 طلب لمساعد واتساب الذكي / شهرياً',
    blueprintsCount: 10,
    prioritySupport: false,
  },
  growth: {
    id: 'growth',
    name: 'Growth',
    labelEn: 'Growth',
    labelAr: 'Growth',
    seatCap: 50,
    seatCapLabelEn: 'Up to 50 employees',
    seatCapLabelAr: 'حتى 50 موظفاً',
    monthlyPriceEgp: 1200,
    annualPriceEgp: 12000,
    aiMonthlyRequests: 100,
    aiRequestsLabelEn: '100 WhatsApp AI assistant requests / month',
    aiRequestsLabelAr: '100 طلب لمساعد واتساب الذكي / شهرياً',
    blueprintsCount: 10,
    prioritySupport: true,
  },
  scale: {
    id: 'scale',
    name: 'Scale',
    labelEn: 'Scale',
    labelAr: 'Scale',
    seatCap: 100,
    seatCapLabelEn: 'Up to 100 employees',
    seatCapLabelAr: 'حتى 100 موظف',
    monthlyPriceEgp: 2000,
    annualPriceEgp: 20000,
    aiMonthlyRequests: 200,
    aiRequestsLabelEn: '200 WhatsApp AI assistant requests / month',
    aiRequestsLabelAr: '200 طلب لمساعد واتساب الذكي / شهرياً',
    blueprintsCount: 10,
    prioritySupport: true,
  },
  business: {
    id: 'business',
    name: 'Business',
    labelEn: 'Business',
    labelAr: 'Business',
    seatCap: null,
    seatCapLabelEn: '100+ employees (custom)',
    seatCapLabelAr: '+100 موظف (مخصص)',
    monthlyPriceEgp: null,
    annualPriceEgp: null,
    aiMonthlyRequests: 200,
    aiRequestsLabelEn: '200+ WhatsApp AI assistant requests / month',
    aiRequestsLabelAr: '+200 طلب لمساعد واتساب الذكي / شهرياً',
    blueprintsCount: 10,
    prioritySupport: true,
  },
};

export const PLAN_TIER_LIST: PlanTierDefinition[] = [
  PLAN_TIERS.starter,
  PLAN_TIERS.growth,
  PLAN_TIERS.scale,
  PLAN_TIERS.business,
];

export const NEW_ORDER_BILLING_CYCLES: ReadonlyArray<{
  value: NewOrderBillingCycle;
  labelEn: string;
  labelAr: string;
}> = [
  { value: 'annual', labelEn: 'Annual (12 Mo — pay 10, get 12)', labelAr: 'سنوي (12 شهراً — ادفع 10 واحصل على 12)' },
  { value: 'monthly', labelEn: 'Monthly (1 Mo)', labelAr: 'شهري (شهر واحد)' },
];

export function isPlanTier(value: unknown): value is PlanTier {
  return value === 'starter' || value === 'growth' || value === 'scale' || value === 'business';
}

export function getPlanTierLabel(tier: PlanTier | string | null | undefined, isRtl: boolean): string {
  if (isPlanTier(tier)) {
    return isRtl ? PLAN_TIERS[tier].labelAr : PLAN_TIERS[tier].labelEn;
  }
  return isRtl ? 'باقة قديمة / مخصصة' : 'Legacy / Custom';
}

/** Shared copy: every plan includes the full HR feature set. */
export function getAllFeaturesIncludedLabel(isRtl: boolean): string {
  return isRtl ? 'جميع الميزات مشمولة' : 'All features included';
}

/**
 * Owner model: plans differ only by employee seats and WhatsApp AI assistant quota.
 */
export function getPlanDifferentiatorsCopy(isRtl: boolean): string {
  return isRtl
    ? 'كل الباقات تشمل جميع الميزات. الفرق بينها هو عدد الموظفين وعدد طلبات مساعد واتساب الذكي شهرياً.'
    : 'Every plan includes all features. Plans differ only by employee count and monthly WhatsApp AI assistant requests.';
}

/**
 * Compact bilingual plan summary used in platform-admin selectors and tenant seat cards.
 * Example: "Starter — All features included · Up to 15 employees · 30 WhatsApp AI assistant requests / month"
 */
export function getPlanTierOptionLabel(tier: PlanTier, isRtl: boolean): string {
  const def = PLAN_TIERS[tier];
  const name = isRtl ? def.labelAr : def.labelEn;
  const seats = isRtl ? def.seatCapLabelAr : def.seatCapLabelEn;
  const ai = isRtl ? def.aiRequestsLabelAr : def.aiRequestsLabelEn;
  return `${name} — ${getAllFeaturesIncludedLabel(isRtl)} · ${seats} · ${ai}`;
}

export function getPlanInclusionSummary(
  tier: PlanTier | string | null | undefined,
  isRtl: boolean
): string {
  if (!isPlanTier(tier)) {
    return isRtl
      ? `${getAllFeaturesIncludedLabel(true)}. حدود المقاعد وطلبات مساعد واتساب الذكي تتبع الباقة المخصصة.`
      : `${getAllFeaturesIncludedLabel(false)}. Seat and WhatsApp AI assistant quotas follow the assigned custom plan.`;
  }
  const def = PLAN_TIERS[tier];
  const seats = isRtl ? def.seatCapLabelAr : def.seatCapLabelEn;
  const ai = isRtl ? def.aiRequestsLabelAr : def.aiRequestsLabelEn;
  return `${getAllFeaturesIncludedLabel(isRtl)} · ${seats} · ${ai}`;
}

export function getBillingCycleLabel(cycle: string | null | undefined, isRtl: boolean): string {
  switch (cycle) {
    case 'monthly':
      return isRtl ? 'شهري' : 'Monthly';
    case 'annual':
      return isRtl ? 'سنوي' : 'Annual';
    case 'semi_annual':
      return isRtl ? 'نصف سنوي (سابق)' : 'Semi-Annual (Legacy)';
    case 'enterprise':
      return isRtl ? 'مؤسسي (سابق)' : 'Enterprise (Legacy)';
    case 'custom':
      return isRtl ? 'مخصص' : 'Custom';
    default:
      return isRtl ? 'سنوي' : 'Annual';
  }
}

/**
 * Returns the published base price in EGP for a given plan tier and billing cycle.
 * Returns null for Business (custom quote) or legacy semi_annual (no new published price).
 */
export function priceFor(tier: PlanTier, cycle: BillingCycle): number | null {
  const def = PLAN_TIERS[tier];
  if (!def) return null;
  if (cycle === 'monthly') return def.monthlyPriceEgp;
  if (cycle === 'annual') return def.annualPriceEgp;
  return null;
}

/**
 * Returns the included employee seat cap for a tier, or null for Business (100+ custom).
 */
export function seatCap(tier: PlanTier): number | null {
  return PLAN_TIERS[tier]?.seatCap ?? null;
}

/**
 * Returns the default extra-seat unit price in EGP for a billing cycle.
 * Note: The platform owner may override this unit price manually on any order.
 */
export function extraSeatPrice(cycle: BillingCycle): number {
  if (cycle === 'monthly') return EXTRA_SEAT_PRICE_MONTHLY_EGP;
  if (cycle === 'semi_annual') return EXTRA_SEAT_PRICE_MONTHLY_EGP * 6;
  return EXTRA_SEAT_PRICE_ANNUAL_EGP;
}

export function getExtraSeatPriceSummary(isRtl: boolean): string {
  return isRtl
    ? `${EXTRA_SEAT_PRICE_MONTHLY_EGP} ج.م/شهرياً أو ${EXTRA_SEAT_PRICE_ANNUAL_EGP} ج.م/سنوياً لكل موظف إضافي`
    : `${EXTRA_SEAT_PRICE_MONTHLY_EGP} EGP/month or ${EXTRA_SEAT_PRICE_ANNUAL_EGP} EGP/year per extra employee`;
}

/**
 * Documented feature-gating extension point.
 * Every published plan includes the full HR software system.
 * Plans differ only by seat cap and WhatsApp AI assistant request allowance.
 * Per-tenant module toggles remain controlled by `tenant_settings.enable_*`.
 */
export function isFeatureAllowed(
  _tier: PlanTier | null | undefined,
  _feature: string
): boolean {
  void _tier;
  void _feature;
  return true;
}

export interface SubscriptionOrderCalculationInput {
  tier: PlanTier;
  cycle: BillingCycle;
  extraSeats?: number | null;
  extraSeatUnitPrice?: number | null;
  customBasePrice?: number | null;
}

export interface SubscriptionOrderCalculationResult {
  basePrice: number | null;
  extraSeats: number;
  extraSeatUnitPrice: number;
  extraSeatsTotal: number;
  /** Auto-calculated total (base + extra seats). Null only when Business has no customBasePrice and 0 extra seats. */
  total: number;
  /** Included tier seat cap + extra seats, or null for Business (manual quota). */
  maxEmployees: number | null;
}

export function calculateSubscriptionOrderTotal(
  input: SubscriptionOrderCalculationInput
): SubscriptionOrderCalculationResult {
  const basePrice =
    input.customBasePrice !== undefined && input.customBasePrice !== null
      ? Math.max(0, Number(input.customBasePrice) || 0)
      : priceFor(input.tier, input.cycle);

  const extraSeats = Math.max(0, Math.floor(Number(input.extraSeats) || 0));
  const unitPrice =
    input.extraSeatUnitPrice !== undefined && input.extraSeatUnitPrice !== null
      ? Math.max(0, Number(input.extraSeatUnitPrice) || 0)
      : extraSeatPrice(input.cycle);

  const extraSeatsTotal = Math.round(extraSeats * unitPrice * 100) / 100;
  const total = Math.round(((basePrice ?? 0) + extraSeatsTotal) * 100) / 100;
  const includedCap = seatCap(input.tier);
  const maxEmployees = includedCap !== null ? includedCap + extraSeats : null;

  return {
    basePrice,
    extraSeats,
    extraSeatUnitPrice: unitPrice,
    extraSeatsTotal,
    total,
    maxEmployees,
  };
}

export function calculateSeatAddonTotal(
  extraSeats: number | null | undefined,
  unitPrice: number | null | undefined
): number {
  const seats = Math.max(0, Math.floor(Number(extraSeats) || 0));
  const price = Math.max(0, Number(unitPrice) || 0);
  return Math.round(seats * price * 100) / 100;
}

/**
 * Computes a tenant's new max_employees when a paid seat add-on order is applied.
 * - Preserves `null` (unlimited) — never turns an unlimited tenant into a finite cap.
 * - When a seat add-on expires, max_employees is NEVER lowered automatically.
 */
export function computeMaxEmployeesAfterAddon(
  currentMaxEmployees: number | null | undefined,
  addonSeats: number | null | undefined
): number | null {
  if (currentMaxEmployees === null || currentMaxEmployees === undefined) {
    return null;
  }
  const current = Math.max(0, Math.floor(Number(currentMaxEmployees) || 0));
  const delta = Math.max(0, Math.floor(Number(addonSeats) || 0));
  return current + delta;
}

/**
 * Returns the total extra seats from paid, non-expired `seat_addon` orders for a tenant.
 * Used when renewing or changing a tenant's tier so paid add-on seats are never dropped.
 */
export function getActiveSeatAddonSeats(
  tenantId: string | null | undefined,
  tenantName: string | null | undefined,
  orders: OrderLikeForMrr[],
  now: Date = new Date()
): number {
  const normalizedName = tenantName?.toLowerCase().trim() || '';
  return orders
    .filter((o) => {
      if (o.order_kind !== 'seat_addon') return false;
      if (o.payment_status !== 'paid') return false;
      if (isSeatAddonExpired(o, now)) return false;
      if (tenantId && o.tenant_id) return o.tenant_id === tenantId;
      if (!o.tenant_id && normalizedName) {
        return (o.company_name?.toLowerCase().trim() || '') === normalizedName;
      }
      return false;
    })
    .reduce((sum, o) => sum + Math.max(0, Math.floor(Number(o.extra_seats) || 0)), 0);
}

/**
 * Computes the raw tier seat target (`seatCap(tier) + orderExtraSeats + activeAddonSeats`)
 * for manual tier editing in ClientDetailsModal, where saving a lower quota requires an
 * explicit bilingual confirmation from the platform owner.
 * Returns `currentMaxEmployees ?? null` when `tier` is null/legacy or Business (custom).
 */
export function computeTierSeatTarget(params: {
  tier: PlanTier | null | undefined;
  orderExtraSeats?: number | null;
  activeAddonSeats?: number | null;
  currentMaxEmployees?: number | null;
}): number | null {
  const { tier, orderExtraSeats, activeAddonSeats, currentMaxEmployees } = params;
  if (!tier || !isPlanTier(tier)) {
    return currentMaxEmployees ?? null;
  }
  const cap = seatCap(tier);
  if (cap === null) {
    // Business tier has a custom/manual quota
    return currentMaxEmployees ?? null;
  }
  const mainExtra = Math.max(0, Math.floor(Number(orderExtraSeats) || 0));
  const addonSeats = Math.max(0, Math.floor(Number(activeAddonSeats) || 0));
  return cap + mainExtra + addonSeats;
}

/**
 * Computes the effective `max_employees` on renewal / auto-extend of a paid main subscription.
 *
 * Owner invariant: renewal NEVER lowers seats automatically:
 * - If `currentMaxEmployees === null` (unlimited), returns `null` (stays unlimited).
 * - If `tier` is null/legacy or Business (no fixed cap), returns `currentMaxEmployees ?? null`.
 * - Otherwise returns `Math.max(currentMaxEmployees, seatCap(tier) + orderExtraSeats + activeAddonSeats)`
 *   (or the computed cap when `currentMaxEmployees === undefined`, e.g. brand-new client).
 *
 * Lowering seats is only permitted through ClientDetailsModal (or ApplyActivationPlanModal)
 * after an explicit bilingual confirmation naming the current and new seat counts.
 */
export function computeEffectiveMaxEmployeesForRenewal(params: {
  tier: PlanTier | null | undefined;
  orderExtraSeats?: number | null;
  activeAddonSeats?: number | null;
  currentMaxEmployees?: number | null;
}): number | null {
  const { tier, orderExtraSeats, activeAddonSeats, currentMaxEmployees } = params;

  // Explicitly unlimited tenant (NULL): renewal never imposes a finite cap automatically
  if (currentMaxEmployees === null) {
    return null;
  }

  const candidate = computeTierSeatTarget({
    tier,
    orderExtraSeats,
    activeAddonSeats,
    currentMaxEmployees,
  });

  if (candidate === null) {
    return currentMaxEmployees ?? null;
  }

  if (typeof currentMaxEmployees === 'number' && Number.isFinite(currentMaxEmployees)) {
    return Math.max(Math.floor(currentMaxEmployees), candidate);
  }

  return candidate;
}

/**
 * Computes the initial manual "extra seats above tier" when opening ClientDetailsModal,
 * accounting for active paid add-on seats so opening/saving or changing tier never drops seats.
 */
export function computeInitialClientExtraSeats(
  currentMaxEmployees: number | null | undefined,
  planTier: PlanTier | null | undefined,
  activeAddonSeats: number = 0
): number {
  if (currentMaxEmployees === null || currentMaxEmployees === undefined) return 0;
  if (!planTier || !isPlanTier(planTier)) return 0;
  const cap = seatCap(planTier);
  if (cap === null) return 0;
  const addons = Math.max(0, Math.floor(Number(activeAddonSeats) || 0));
  return Math.max(0, Math.floor(Number(currentMaxEmployees) || 0) - cap - addons);
}

/**
 * Returns the UTC ISO timestamp for end-of-day (23:59:59) on a YYYY-MM-DD date in Africa/Cairo
 * (handles Egypt standard UTC+2 and DST UTC+3 automatically via Intl).
 */
export function cairoEndOfDayIso(dateStr: string): string {
  const parts = parseDateOnlyParts(dateStr.slice(0, 10));
  if (!parts) {
    const parsed = new Date(dateStr);
    return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
  }
  const probe = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12, 0, 0));
  const tzParts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo',
    timeZoneName: 'shortOffset',
  }).formatToParts(probe);
  const offsetToken = tzParts.find((p) => p.type === 'timeZoneName')?.value || 'GMT+2';
  const offsetMatch = offsetToken.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/i);
  let offsetMinutes = 120; // default UTC+2
  if (offsetMatch) {
    const sign = offsetMatch[1] === '-' ? -1 : 1;
    const hrs = Number(offsetMatch[2]) || 0;
    const mins = Number(offsetMatch[3]) || 0;
    offsetMinutes = sign * (hrs * 60 + mins);
  }
  const utcMs =
    Date.UTC(parts.year, parts.month - 1, parts.day, 23, 59, 59, 0) - offsetMinutes * 60 * 1000;
  return new Date(utcMs).toISOString();
}

export interface InvitationLikeForApply {
  id: string;
  company_name: string;
  is_used: boolean;
  used_by?: string | null;
  used_at?: string | null;
  plan_type?: string | null;
  plan_tier?: PlanTier | string | null;
  extra_seats?: number | null;
  extra_seat_unit_price?: number | null;
  amount_paid?: number | null;
}

export interface TenantLikeForApply {
  id: string;
  name: string;
  plan_tier?: PlanTier | null;
  max_employees?: number | null;
  subscription_plan?: string | null;
  super_admin?: { id?: string | null } | null;
}

export interface OrderLikeForApply extends OrderLikeForMrr {
  id: string;
  order_number?: string;
  invitation_id?: string | null;
}

export interface PendingPlanApplication<
  TTenant extends TenantLikeForApply = TenantLikeForApply,
  TInv extends InvitationLikeForApply = InvitationLikeForApply,
  TOrder extends OrderLikeForApply = OrderLikeForApply
> {
  invitation: TInv;
  tenant: TTenant;
  mirrorOrder: TOrder | null;
  tenantNeedsPlan: boolean;
  orderNeedsLink: boolean;
  targetPlanTier: PlanTier;
  targetCycle: NewOrderBillingCycle;
  extraSeats: number;
  /** Computed target max_employees (seatCap + extraSeats), or null for Business (owner enters manually). */
  targetMaxEmployees: number | null;
  startsAt: string;
  expiresAt: string;
}

export interface ApplyPlanExecutionPlan {
  shouldUpdateTenant: boolean;
  shouldLinkOrder: boolean;
  proposedMaxEmployees: number | null;
  /** True when applying would lower max_employees below current (or turn Unlimited into a finite cap). */
  wouldLowerSeats: boolean;
}

/**
 * Computes what "Apply plan" is allowed to write for a claimed activation:
 * - If the tenant ALREADY has a `plan_tier`, only links the unlinked mirror order (never overwrites
 *   tier, seats, or expiry).
 * - If the tenant still has `plan_tier === null`, computes the proposed `max_employees` and flags
 *   `wouldLowerSeats` whenever it would lower the tenant's current quota or turn NULL (unlimited)
 *   into a number so the UI MUST require explicit bilingual confirmation before saving.
 */
export function computeApplyPlanExecution(
  app: Pick<
    PendingPlanApplication,
    'tenant' | 'tenantNeedsPlan' | 'orderNeedsLink' | 'targetMaxEmployees'
  >,
  manualBusinessMax?: number | null
): ApplyPlanExecutionPlan {
  if (!app.tenantNeedsPlan) {
    return {
      shouldUpdateTenant: false,
      shouldLinkOrder: app.orderNeedsLink,
      proposedMaxEmployees: app.tenant.max_employees ?? null,
      wouldLowerSeats: false,
    };
  }

  const proposedMax =
    manualBusinessMax !== undefined ? manualBusinessMax : app.targetMaxEmployees;
  const currentMax =
    app.tenant.max_employees === null || app.tenant.max_employees === undefined
      ? null
      : app.tenant.max_employees;

  const wouldLowerSeats =
    proposedMax !== null && (currentMax === null || proposedMax < currentMax);

  return {
    shouldUpdateTenant: true,
    shouldLinkOrder: app.orderNeedsLink,
    proposedMaxEmployees: proposedMax,
    wouldLowerSeats,
  };
}

function addCalendarMonthsDateOnly(dateStr: string, months: number): string {
  const parts = parseDateOnlyParts(dateStr);
  if (!parts) return dateStr;
  const d = new Date(Date.UTC(parts.year, parts.month - 1 + months, parts.day, 12, 0, 0));
  return d.toISOString().slice(0, 10);
}

/**
 * Finds claimed activation invitations whose chosen plan_tier/extra_seats have not yet been
 * applied to the newly created tenant (or whose mirror order is not yet linked to tenant_id).
 *
 * Security / integrity rule: matches ONLY by `invitation.used_by === tenant.super_admin.id`.
 * Never falls back to matching by company name alone (which could target an unrelated older client).
 */
export function findPendingPlanApplications<
  TTenant extends TenantLikeForApply,
  TInv extends InvitationLikeForApply,
  TOrder extends OrderLikeForApply
>(
  tenants: TTenant[],
  invitations: TInv[],
  orders: TOrder[],
  now: Date = new Date()
): PendingPlanApplication<TTenant, TInv, TOrder>[] {
  const results: PendingPlanApplication<TTenant, TInv, TOrder>[] = [];

  for (const inv of invitations) {
    if (!inv.is_used) continue;
    if (!isPlanTier(inv.plan_tier)) continue;
    if (!inv.used_by) continue;

    const matchedTenant = tenants.find((t) => t.super_admin?.id === inv.used_by);
    if (!matchedTenant) continue;

    const mirrorOrder = orders.find((o) => o.invitation_id === inv.id) ?? null;
    const tenantNeedsPlan = !matchedTenant.plan_tier;
    const orderNeedsLink = Boolean(mirrorOrder && !mirrorOrder.tenant_id);
    if (!tenantNeedsPlan && !orderNeedsLink) continue;

    const targetCycle: NewOrderBillingCycle = inv.plan_type === 'monthly' ? 'monthly' : 'annual';
    const extraSeats = Math.max(0, Math.floor(Number(inv.extra_seats) || 0));
    const cap = seatCap(inv.plan_tier);
    const targetMaxEmployees = cap !== null ? cap + extraSeats : null;

    const startsAt = inv.used_at
      ? getCairoDateOnly(new Date(inv.used_at))
      : getCairoDateOnly(now);
    const expiresAt = addCalendarMonthsDateOnly(startsAt, targetCycle === 'monthly' ? 1 : 12);

    results.push({
      invitation: inv,
      tenant: matchedTenant,
      mirrorOrder,
      tenantNeedsPlan,
      orderNeedsLink,
      targetPlanTier: inv.plan_tier,
      targetCycle,
      extraSeats,
      targetMaxEmployees,
      startsAt,
      expiresAt,
    });
  }

  return results;
}

/**
 * Returns the YYYY-MM-DD calendar date in Africa/Cairo timezone for a given Date.
 */
export function getCairoDateOnly(date: Date = new Date()): string {
  return date.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
}

function parseDateOnlyParts(dateStr: string): { year: number; month: number; day: number } | null {
  const match = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

/**
 * Computes the period length in months between two dates (YYYY-MM-DD or ISO timestamps)
 * for normalizing seat add-on orders into MRR.
 */
export function computeOrderPeriodMonths(
  startsAt: string | null | undefined,
  expiresAt: string | null | undefined,
  fallbackCycle?: string | null
): number {
  if (startsAt && expiresAt) {
    const startParts = parseDateOnlyParts(startsAt.slice(0, 10));
    const endParts = parseDateOnlyParts(expiresAt.slice(0, 10));
    if (startParts && endParts) {
      const startUtc = Date.UTC(startParts.year, startParts.month - 1, startParts.day);
      const endUtc = Date.UTC(endParts.year, endParts.month - 1, endParts.day);
      const diffDays = Math.round((endUtc - startUtc) / (1000 * 60 * 60 * 24));
      if (diffDays > 0) {
        // Exact calendar-month match when day-of-month aligns (e.g. 2026-01-15 -> 2026-04-15 = 3 mos,
        // 2026-01-01 -> 2027-01-01 = 12 mos)
        if (startParts.day === endParts.day) {
          const exactMonths =
            (endParts.year - startParts.year) * 12 + (endParts.month - startParts.month);
          if (exactMonths >= 1) return exactMonths;
        }
        // Standard 365/366-day full-year contract -> 12 months
        if (diffDays >= 360 && diffDays <= 366) return 12;
        if (diffDays >= 180 && diffDays <= 184) return 6;
        if (diffDays >= 28 && diffDays <= 31) return 1;
        return Math.max(1 / 30, diffDays / 30.4375);
      }
    }
  }

  if (fallbackCycle === 'monthly') return 1;
  if (fallbackCycle === 'semi_annual') return 6;
  return 12;
}

export interface OrderLikeForMrr {
  id?: string;
  tenant_id?: string | null;
  company_name?: string | null;
  order_kind?: OrderKind | string | null;
  parent_order_id?: string | null;
  plan_type?: string | null;
  billing_cycle?: string | null;
  amount: number;
  payment_status?: string | null;
  starts_at?: string | null;
  expires_at?: string | null;
  extra_seats?: number | null;
  extra_seat_unit_price?: number | null;
  created_at?: string | null;
}

export interface TenantLikeForMrr {
  id: string;
  name: string;
  plan_tier?: PlanTier | null;
  subscription_status?: string | null;
  subscription_plan?: string | null;
  max_employees?: number | null;
}

/**
 * Returns true when a paid seat_addon order has passed its end date (in Africa/Cairo).
 * Note: An add-on expiring today (Cairo date === expires_at) is still active until end of today.
 */
export function isSeatAddonExpired(
  order: Pick<OrderLikeForMrr, 'order_kind' | 'payment_status' | 'expires_at'>,
  now: Date = new Date()
): boolean {
  if (order.order_kind !== 'seat_addon') return false;
  if (order.payment_status !== 'paid') return false;
  if (!order.expires_at) return false;

  const trimmed = order.expires_at.trim();
  const dateOnly = parseDateOnlyParts(trimmed);
  if (dateOnly) {
    const cairoToday = getCairoDateOnly(now);
    return trimmed < cairoToday;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.getTime() <= now.getTime();
}

/**
 * Normalizes a single paid order (main subscription OR seat add-on) to monthly recurring revenue.
 * Historic semi_annual orders keep their exact `/ 6` divisor.
 */
export function normalizeOrderMrr(
  order: OrderLikeForMrr,
  fallbackTenantCycle?: string | null
): { monthlyAmount: number; divisorMonths: number; formula: string } {
  const amount = Number(order.amount) || 0;
  if (amount <= 0) {
    return { monthlyAmount: 0, divisorMonths: 1, formula: '0 EGP' };
  }

  if (order.order_kind === 'seat_addon') {
    const months = computeOrderPeriodMonths(
      order.starts_at,
      order.expires_at,
      order.billing_cycle || order.plan_type
    );
    const roundedMonths = Math.round(months * 10) / 10;
    return {
      monthlyAmount: amount / months,
      divisorMonths: months,
      formula: `${amount.toLocaleString()} EGP ÷ ${roundedMonths} mo`,
    };
  }

  const cycle = order.billing_cycle || order.plan_type || fallbackTenantCycle || 'annual';
  if (cycle === 'monthly') {
    return {
      monthlyAmount: amount,
      divisorMonths: 1,
      formula: `${amount.toLocaleString()} EGP ÷ 1 mo`,
    };
  }
  if (cycle === 'semi_annual') {
    return {
      monthlyAmount: amount / 6,
      divisorMonths: 6,
      formula: `${amount.toLocaleString()} EGP ÷ 6 mos`,
    };
  }
  return {
    monthlyAmount: amount / 12,
    divisorMonths: 12,
    formula: `${amount.toLocaleString()} EGP ÷ 12 mos`,
  };
}

export interface TenantMrrBreakdown {
  tenantId: string;
  tenantName: string;
  planTier: PlanTier | null;
  billingCycle: string;
  mainOrderAmount: number;
  mainOrderMrr: number;
  activeAddonOrdersCount: number;
  activeAddonSeats: number;
  addonMrr: number;
  totalMonthlyContribution: number;
  formulaDesc: string;
}

/**
 * Shared MRR engine used by OverviewTab, FinancialsTab, and MrrExplainerModal.
 * - Counts latest paid main subscription order per active tenant (preserving legacy semi_annual).
 * - Adds all active (non-expired) paid seat_addon orders for that tenant, normalized by each add-on's period.
 */
export function computePlatformMrr(
  tenants: TenantLikeForMrr[],
  orders: OrderLikeForMrr[],
  now: Date = new Date()
): { totalMrr: number; totalArr: number; breakdowns: TenantMrrBreakdown[] } {
  const paidOrders = orders.filter((o) => o.payment_status === 'paid');
  const activeTenants = tenants.filter((t) => (t.subscription_status || 'active') === 'active');

  const breakdowns: TenantMrrBreakdown[] = activeTenants.map((tenant) => {
    const tenantOrders = paidOrders.filter(
      (o) =>
        o.tenant_id === tenant.id ||
        (!o.tenant_id &&
          o.company_name?.toLowerCase().trim() === tenant.name?.toLowerCase().trim())
    );

    const mainOrders = tenantOrders.filter(
      (o) => !o.order_kind || o.order_kind === 'subscription'
    );
    const activeAddons = tenantOrders.filter(
      (o) => o.order_kind === 'seat_addon' && !isSeatAddonExpired(o, now)
    );

    const latestMain = mainOrders[0];
    const mainNorm = latestMain
      ? normalizeOrderMrr(latestMain, tenant.subscription_plan)
      : { monthlyAmount: 0, divisorMonths: 12, formula: 'No paid invoice' };

    let addonMrr = 0;
    let activeAddonSeats = 0;
    activeAddons.forEach((addon) => {
      addonMrr += normalizeOrderMrr(addon, tenant.subscription_plan).monthlyAmount;
      activeAddonSeats += Number(addon.extra_seats || 0);
    });

    const totalMonthly = mainNorm.monthlyAmount + addonMrr;
    const formulaParts: string[] = [];
    if (latestMain && Number(latestMain.amount) > 0) {
      formulaParts.push(mainNorm.formula);
    }
    if (activeAddons.length > 0 && addonMrr > 0) {
      formulaParts.push(
        `+${Math.round(addonMrr).toLocaleString()} EGP/mo (${activeAddons.length} add-on)`
      );
    }

    return {
      tenantId: tenant.id,
      tenantName: tenant.name,
      planTier: tenant.plan_tier ?? null,
      billingCycle:
        latestMain?.billing_cycle ||
        latestMain?.plan_type ||
        tenant.subscription_plan ||
        'annual',
      mainOrderAmount: latestMain ? Number(latestMain.amount) || 0 : 0,
      mainOrderMrr: mainNorm.monthlyAmount,
      activeAddonOrdersCount: activeAddons.length,
      activeAddonSeats,
      addonMrr,
      totalMonthlyContribution: totalMonthly,
      formulaDesc: formulaParts.length > 0 ? formulaParts.join(' ') : 'No paid invoice (Free / Test)',
    };
  });

  const totalMrr = breakdowns.reduce((sum, b) => sum + b.totalMonthlyContribution, 0);
  return {
    totalMrr,
    totalArr: totalMrr * 12,
    breakdowns,
  };
}

/**
 * Returns all expired paid seat_addon orders (grouped or flat), used for platform-admin alerts.
 */
export function getExpiredSeatAddons<T extends OrderLikeForMrr>(
  orders: T[],
  now: Date = new Date()
): T[] {
  return orders.filter((o) => isSeatAddonExpired(o, now));
}

export type StandingBannerState =
  | 'healthy'
  | 'expiring_soon'
  | 'in_grace'
  | 'expired'
  | 'suspended';

export interface SubscriptionStandingInput {
  subscriptionStatus: string | null | undefined;
  subscriptionExpiresAt: string | null | undefined;
  now?: Date;
}

export interface SubscriptionStandingResult {
  subscriptionStatus: string;
  inGrace: boolean;
  goodStanding: boolean;
  bannerState: StandingBannerState;
  daysUntilExpiry: number | null;
  graceDaysRemaining: number | null;
}

/**
 * Evaluates subscription standing and 7-day grace window, with Africa/Cairo date-edge support
 * for date-only expiry strings (`YYYY-MM-DD`, treated as valid through the end of that Cairo day).
 */
export function evaluateSubscriptionStanding(
  input: SubscriptionStandingInput
): SubscriptionStandingResult {
  const status = (input.subscriptionStatus || 'active').toLowerCase().trim();
  const now = input.now ?? new Date();
  const rawExpiry = input.subscriptionExpiresAt?.trim() || null;

  if (status === 'suspended') {
    return {
      subscriptionStatus: status,
      inGrace: false,
      goodStanding: false,
      bannerState: 'suspended',
      daysUntilExpiry: null,
      graceDaysRemaining: null,
    };
  }

  if (!rawExpiry) {
    const isActive = status === 'active';
    return {
      subscriptionStatus: status,
      inGrace: false,
      goodStanding: isActive,
      bannerState: isActive ? 'healthy' : 'expired',
      daysUntilExpiry: null,
      graceDaysRemaining: null,
    };
  }

  const dateOnly = parseDateOnlyParts(rawExpiry);
  if (dateOnly) {
    // Compare using Africa/Cairo calendar days so a date-only expiry `YYYY-MM-DD`
    // stays active until the end of that Cairo day (Cairo date > expires_at => expired).
    const cairoToday = getCairoDateOnly(now);
    const todayParts = parseDateOnlyParts(cairoToday)!;
    const todayUtc = Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day);
    const expUtc = Date.UTC(dateOnly.year, dateOnly.month - 1, dateOnly.day);
    const dayDiff = Math.round((expUtc - todayUtc) / (1000 * 60 * 60 * 24));

    if (status !== 'active') {
      return {
        subscriptionStatus: status,
        inGrace: false,
        goodStanding: false,
        bannerState: 'expired',
        daysUntilExpiry: dayDiff,
        graceDaysRemaining: 0,
      };
    }

    if (dayDiff >= 0) {
      return {
        subscriptionStatus: status,
        inGrace: false,
        goodStanding: true,
        bannerState: dayDiff <= EXPIRING_SOON_WINDOW_DAYS ? 'expiring_soon' : 'healthy',
        daysUntilExpiry: dayDiff,
        graceDaysRemaining: null,
      };
    }

    const daysPastExpiry = Math.abs(dayDiff);
    const inGrace = daysPastExpiry <= GRACE_PERIOD_DAYS;
    return {
      subscriptionStatus: status,
      inGrace,
      goodStanding: inGrace,
      bannerState: inGrace ? 'in_grace' : 'expired',
      daysUntilExpiry: dayDiff,
      graceDaysRemaining: inGrace ? Math.max(0, GRACE_PERIOD_DAYS - daysPastExpiry) : 0,
    };
  }

  const expiresAtMs = new Date(rawExpiry).getTime();
  if (Number.isNaN(expiresAtMs)) {
    const isActive = status === 'active';
    return {
      subscriptionStatus: status,
      inGrace: false,
      goodStanding: isActive,
      bannerState: isActive ? 'healthy' : 'expired',
      daysUntilExpiry: null,
      graceDaysRemaining: null,
    };
  }

  const nowMs = now.getTime();
  const graceEndMs = expiresAtMs + GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000;
  const msPerDay = 24 * 60 * 60 * 1000;
  const daysUntilExpiry = Math.ceil((expiresAtMs - nowMs) / msPerDay);

  if (status !== 'active') {
    return {
      subscriptionStatus: status,
      inGrace: false,
      goodStanding: false,
      bannerState: 'expired',
      daysUntilExpiry,
      graceDaysRemaining: 0,
    };
  }

  if (nowMs < expiresAtMs) {
    return {
      subscriptionStatus: status,
      inGrace: false,
      goodStanding: true,
      bannerState: daysUntilExpiry <= EXPIRING_SOON_WINDOW_DAYS ? 'expiring_soon' : 'healthy',
      daysUntilExpiry,
      graceDaysRemaining: null,
    };
  }

  const inGrace = nowMs < graceEndMs;
  const graceDaysRemaining = inGrace ? Math.max(1, Math.ceil((graceEndMs - nowMs) / msPerDay)) : 0;
  return {
    subscriptionStatus: status,
    inGrace,
    goodStanding: inGrace,
    bannerState: inGrace ? 'in_grace' : 'expired',
    daysUntilExpiry,
    graceDaysRemaining,
  };
}
