'use client';

import React, { useState, useMemo } from 'react';
import {
  X,
  Save,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  AlertTriangle,
  Users,
  Plus,
  Receipt,
} from 'lucide-react';
import { TenantRecord, SubscriptionOrderRecord } from '@/lib/types/database';
import { useLanguage } from '@/lib/context/LanguageContext';
import {
  PLAN_TIER_LIST,
  PlanTier,
  cairoEndOfDayIso,
  calculateSubscriptionOrderTotal,
  computeInitialClientExtraSeats,
  computeTierSeatTarget,
  extraSeatPrice,
  getActiveSeatAddonSeats,
  getBillingCycleLabel,
  getExpiredSeatAddons,
  getPlanDifferentiatorsCopy,
  getPlanInclusionSummary,
  getPlanTierLabel,
  getPlanTierOptionLabel,
  isPlanTier,
  isSeatAddonExpired,
} from '@/lib/plans';

interface ClientDetailsModalProps {
  tenant: TenantRecord;
  orders?: SubscriptionOrderRecord[];
  onClose: () => void;
  onSaveTenant: (updatedData: Partial<TenantRecord>) => Promise<void>;
  onOpenOrderModal: (tenant: TenantRecord) => void;
  onOpenSeatAddonModal?: (tenant: TenantRecord, parentOrderId?: string | null) => void;
}

export default function ClientDetailsModal({
  tenant,
  orders = [],
  onClose,
  onSaveTenant,
  onOpenOrderModal,
  onOpenSeatAddonModal,
}: ClientDetailsModalProps) {
  const { isRtl } = useLanguage();

  const initialTier: PlanTier | '' = isPlanTier(tenant.plan_tier) ? tenant.plan_tier : '';

  const activeAddonSeats = useMemo(
    () => getActiveSeatAddonSeats(tenant.id, tenant.name, orders),
    [tenant.id, tenant.name, orders]
  );

  const [name, setName] = useState(tenant.name || '');
  const [status, setStatus] = useState<'active' | 'suspended' | 'expired'>(
    tenant.subscription_status || 'active'
  );
  const [planTier, setPlanTier] = useState<PlanTier | ''>(initialTier);
  const [plan, setPlan] = useState<'monthly' | 'semi_annual' | 'annual' | 'enterprise' | 'custom'>(
    tenant.subscription_plan || 'annual'
  );
  const [extraSeats, setExtraSeats] = useState<number>(() =>
    computeInitialClientExtraSeats(tenant.max_employees, initialTier || null, activeAddonSeats)
  );
  const [extraSeatUnitPrice, setExtraSeatUnitPrice] = useState<number>(
    extraSeatPrice(plan === 'monthly' ? 'monthly' : plan === 'semi_annual' ? 'semi_annual' : 'annual')
  );
  const [isUnlimited, setIsUnlimited] = useState<boolean>(
    tenant.max_employees === null || tenant.max_employees === undefined
  );
  const [maxEmployees, setMaxEmployees] = useState<string>(
    tenant.max_employees !== null && tenant.max_employees !== undefined
      ? String(tenant.max_employees)
      : '100'
  );
  const [expiresAt, setExpiresAt] = useState(
    tenant.subscription_expires_at
      ? new Date(tenant.subscription_expires_at).toLocaleDateString('en-CA', {
          timeZone: 'Africa/Cairo',
        })
      : ''
  );
  const [contactEmail, setContactEmail] = useState(tenant.contact_email || '');
  const [contactPhone, setContactPhone] = useState(tenant.contact_phone || '');

  const [pendingSeatReduction, setPendingSeatReduction] = useState<{
    currentLabel: string;
    nextLabel: string;
    parsedMax: number;
  } | null>(null);

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Client's orders grouped into main orders + linked seat_addon orders
  const clientOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.tenant_id === tenant.id ||
          (!o.tenant_id && o.company_name?.toLowerCase().trim() === tenant.name.toLowerCase().trim())
      ),
    [orders, tenant.id, tenant.name]
  );

  const mainOrders = useMemo(
    () => clientOrders.filter((o) => !o.order_kind || o.order_kind === 'subscription'),
    [clientOrders]
  );

  const seatAddonOrders = useMemo(
    () => clientOrders.filter((o) => o.order_kind === 'seat_addon'),
    [clientOrders]
  );

  const expiredAddons = useMemo(() => getExpiredSeatAddons(clientOrders), [clientOrders]);

  const unlinkedAddons = useMemo(
    () =>
      seatAddonOrders.filter(
        (a) => !a.parent_order_id || !mainOrders.some((m) => m.id === a.parent_order_id)
      ),
    [seatAddonOrders, mainOrders]
  );

  const activeCycle =
    plan === 'monthly' ? 'monthly' : plan === 'semi_annual' ? 'semi_annual' : 'annual';
  const tierPreview =
    planTier !== ''
      ? calculateSubscriptionOrderTotal({
          tier: planTier,
          cycle: activeCycle,
          extraSeats,
          extraSeatUnitPrice,
        })
      : null;

  const handleTierChange = (nextTier: PlanTier | '') => {
    setPlanTier(nextTier);
    setPendingSeatReduction(null);
    if (nextTier !== '') {
      const nextMax = computeTierSeatTarget({
        tier: nextTier,
        orderExtraSeats: extraSeats,
        activeAddonSeats,
        currentMaxEmployees: isUnlimited ? null : Number(maxEmployees) || tenant.max_employees,
      });
      if (nextMax !== null) {
        setIsUnlimited(false);
        setMaxEmployees(String(nextMax));
      }
    }
  };

  const handleCycleChange = (
    nextCycle: 'monthly' | 'semi_annual' | 'annual' | 'enterprise' | 'custom'
  ) => {
    setPlan(nextCycle);
    const normalized =
      nextCycle === 'monthly' ? 'monthly' : nextCycle === 'semi_annual' ? 'semi_annual' : 'annual';
    setExtraSeatUnitPrice(extraSeatPrice(normalized));
  };

  const handleExtraSeatsChange = (raw: string) => {
    const nextExtra = Math.max(0, Math.floor(Number(raw) || 0));
    setExtraSeats(nextExtra);
    setPendingSeatReduction(null);
    if (planTier !== '') {
      const nextMax = computeTierSeatTarget({
        tier: planTier,
        orderExtraSeats: nextExtra,
        activeAddonSeats,
        currentMaxEmployees: isUnlimited ? null : Number(maxEmployees) || tenant.max_employees,
      });
      if (nextMax !== null) {
        setIsUnlimited(false);
        setMaxEmployees(String(nextMax));
      }
    }
  };

  const handleQuickExtend = (months: number) => {
    const baseDate = expiresAt ? new Date(`${expiresAt}T12:00:00Z`) : new Date();
    baseDate.setUTCMonth(baseDate.getUTCMonth() + months);
    setExpiresAt(baseDate.toISOString().split('T')[0]);
    if (status === 'expired' || status === 'suspended') {
      setStatus('active');
    }
  };

  const commitSave = async (parsedMax: number | null) => {
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setPendingSeatReduction(null);

    try {
      await onSaveTenant({
        id: tenant.id,
        name: name.trim(),
        plan_tier: planTier === '' ? null : planTier,
        subscription_status: status,
        subscription_plan: plan,
        max_employees: parsedMax,
        subscription_expires_at: expiresAt ? cairoEndOfDayIso(expiresAt) : null,
        contact_email: contactEmail.trim() || null,
        contact_phone: contactPhone.trim() || null,
      });

      setSuccessMsg(
        isRtl ? 'تم تحديث إعدادات مساحة العمل بنجاح!' : 'Workspace settings updated successfully!'
      );
      setTimeout(() => {
        onClose();
      }, 900);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      setErrorMsg(
        msg || (isRtl ? 'تعذر تحديث إعدادات العميل.' : 'Failed to update workspace settings')
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    let parsedMax: number | null = null;
    if (!isUnlimited) {
      const trimmed = maxEmployees.trim();
      const num = parseInt(trimmed, 10);
      if (!trimmed || Number.isNaN(num) || num < 1) {
        setErrorMsg(
          isRtl
            ? 'يرجى إدخال حد أقصى صالح للمقاعد (1 على الأقل) أو تفعيل خيار "غير محدود".'
            : 'Please enter a valid max seat count (at least 1) or tick "Unlimited".'
        );
        return;
      }
      parsedMax = num;
    }

    const currentMax =
      tenant.max_employees !== null && tenant.max_employees !== undefined
        ? tenant.max_employees
        : null;

    // Never silently lower max_employees (including Unlimited -> finite cap)
    const wouldLower =
      parsedMax !== null && (currentMax === null || parsedMax < currentMax);

    if (wouldLower && parsedMax !== null) {
      setPendingSeatReduction({
        currentLabel: currentMax === null ? (isRtl ? 'غير محدود' : 'Unlimited') : String(currentMax),
        nextLabel: String(parsedMax),
        parsedMax,
      });
      return;
    }

    await commitSave(parsedMax);
  };

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/60 backdrop-blur-xs animate-in"
    >
      <div className="w-full max-w-2xl cleariq-card p-5 sm:p-8 space-y-5 max-h-[92vh] overflow-y-auto">
        {/* Modal Header */}
        <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 font-extrabold flex items-center justify-center text-lg shrink-0">
              {tenant.name.charAt(0)}
            </div>
            <div className="min-w-0">
              <h3 className="text-base sm:text-lg font-extrabold text-slate-950 dark:text-white truncate">
                {isRtl ? 'إدارة مساحة عمل العميل' : 'Manage Client Workspace'}
              </h3>
              <p dir="ltr" className="text-[11px] text-slate-500 font-mono truncate">
                ID: {tenant.id}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={isRtl ? 'إغلاق' : 'Close'}
            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-xs font-bold p-1 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Expired Seat Add-On Alert (manual review — never lowers max_employees automatically) */}
        {expiredAddons.length > 0 && (
          <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs space-y-1.5">
            <div className="flex items-center gap-2 font-extrabold">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500" />
              <span>
                {isRtl
                  ? `تنبيه: انتهت مدة ${expiredAddons.length} إضافة مقاعد إضافية لهذا العميل`
                  : `Extra seats add-on expired (${expiredAddons.length})`}
              </span>
            </div>
            <p className="text-[11px] leading-relaxed">
              {isRtl
                ? 'لم يتم خفض الحد الأقصى للمقاعد تلقائياً. يرجى تجديد الإضافة أو تعديل حد المقاعد يدوياً أدناه.'
                : 'Max allowed seats were NOT lowered automatically. Renew the add-on or adjust max seats manually below.'}
            </p>
            <ul className="space-y-1 pt-1">
              {expiredAddons.map((addon) => (
                <li key={addon.id} className="font-mono text-[11px] tabular-nums">
                  • {addon.order_number}: +{addon.extra_seats ?? 0}{' '}
                  {isRtl ? 'مقاعد' : 'seats'} ({isRtl ? 'انتهت في' : 'ended'}{' '}
                  {addon.expires_at?.slice(0, 10)})
                </li>
              ))}
            </ul>
          </div>
        )}

        {errorMsg && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {successMsg && (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* Quick Stats */}
        <div className="grid grid-cols-3 gap-3 p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs">
          <div>
            <span className="text-slate-400 text-[10px] uppercase font-bold block">
              {isRtl ? 'المقاعد المستخدمة' : 'Active Seats'}
            </span>
            <span className="font-extrabold text-slate-900 dark:text-white text-sm tabular-nums">
              {tenant.user_count ?? 0} / {tenant.max_employees ?? '∞'}
            </span>
            {activeAddonSeats > 0 && (
              <span className="text-[10px] text-purple-600 dark:text-purple-400 font-bold block tabular-nums">
                {isRtl
                  ? `تشمل +${activeAddonSeats} مقاعد إضافة نشطة`
                  : `Includes +${activeAddonSeats} active add-on`}
              </span>
            )}
          </div>
          <div>
            <span className="text-slate-400 text-[10px] uppercase font-bold block">
              {isRtl ? 'الباقة الحالية' : 'Current Tier'}
            </span>
            <span className="font-bold text-slate-900 dark:text-white truncate block">
              {getPlanTierLabel(tenant.plan_tier, isRtl)}
            </span>
            <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">
              {getPlanInclusionSummary(tenant.plan_tier, isRtl)}
            </span>
          </div>
          <div>
            <span className="text-slate-400 text-[10px] uppercase font-bold block">
              {isRtl ? 'المسؤول الرئيسي' : 'Super Admin'}
            </span>
            <span className="font-bold text-slate-900 dark:text-white truncate block">
              {tenant.super_admin?.full_name || 'N/A'}
            </span>
          </div>
        </div>

        {/* Edit Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
              {isRtl ? 'اسم الشركة *' : 'Company Name *'}
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'حالة الاشتراك' : 'Subscription Status'}
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as 'active' | 'suspended' | 'expired')}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 cursor-pointer"
              >
                <option value="active">{isRtl ? 'نشط' : 'Active'}</option>
                <option value="suspended">{isRtl ? 'موقوف' : 'Suspended'}</option>
                <option value="expired">{isRtl ? 'منتهي' : 'Expired'}</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'الباقة (Plan Tier)' : 'Plan Tier'}
              </label>
              <select
                value={planTier}
                onChange={(e) => handleTierChange(e.target.value as PlanTier | '')}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 cursor-pointer"
              >
                <option value="">{isRtl ? 'باقة قديمة / مخصصة (NULL)' : 'Legacy / Custom (Unset)'}</option>
                {PLAN_TIER_LIST.map((tier) => (
                  <option key={tier.id} value={tier.id}>
                    {getPlanTierOptionLabel(tier.id, isRtl)}
                  </option>
                ))}
              </select>
              <span className="text-[10px] text-slate-400 mt-0.5 block">
                {getPlanDifferentiatorsCopy(isRtl)}
              </span>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'دورة الفوترة' : 'Billing Cycle'}
              </label>
              <select
                value={plan}
                onChange={(e) =>
                  handleCycleChange(
                    e.target.value as 'monthly' | 'semi_annual' | 'annual' | 'enterprise' | 'custom'
                  )
                }
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 cursor-pointer"
              >
                <option value="annual">{getBillingCycleLabel('annual', isRtl)}</option>
                <option value="monthly">{getBillingCycleLabel('monthly', isRtl)}</option>
                {plan === 'semi_annual' && (
                  <option value="semi_annual">{getBillingCycleLabel('semi_annual', isRtl)}</option>
                )}
                {plan === 'enterprise' && (
                  <option value="enterprise">{getBillingCycleLabel('enterprise', isRtl)}</option>
                )}
                {plan === 'custom' && (
                  <option value="custom">{getBillingCycleLabel('custom', isRtl)}</option>
                )}
              </select>
            </div>
          </div>

          {/* Extra Seats + Price per Extra Seat Calculator */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {isRtl ? 'مقاعد إضافية فوق الباقة' : 'Extra Seats Above Tier'}
                </label>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={extraSeats}
                  onChange={(e) => handleExtraSeatsChange(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2 text-xs text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {isRtl ? 'سعر المقعد الإضافي (ج.م)' : 'Price per Extra Seat (EGP)'}
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={extraSeatUnitPrice}
                  onChange={(e) => setExtraSeatUnitPrice(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2 text-xs text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            {tierPreview && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300 pt-1 border-t border-slate-200 dark:border-slate-700">
                <span>
                  {isRtl ? 'التكلفة التقديرية للدورة:' : 'Estimated cycle total:'}{' '}
                  <strong className="text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {tierPreview.total.toLocaleString()} {isRtl ? 'ج.م' : 'EGP'}
                  </strong>{' '}
                  ({tierPreview.basePrice !== null ? tierPreview.basePrice.toLocaleString() : 'Custom'} +{' '}
                  {extraSeats} × {extraSeatUnitPrice.toLocaleString()})
                </span>
                {tierPreview.maxEmployees !== null && (
                  <span className="font-bold tabular-nums">
                    {isRtl ? 'حد المقاعد مع الإضافات:' : 'Quota incl. add-ons:'}{' '}
                    {tierPreview.maxEmployees + activeAddonSeats}
                    {activeAddonSeats > 0 ? ` (+${activeAddonSeats})` : ''}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                  {isRtl ? 'الحد الأقصى للمقاعد *' : 'Max Allowed Seats *'}
                </label>
                <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isUnlimited}
                    onChange={(e) => {
                      setIsUnlimited(e.target.checked);
                      setPendingSeatReduction(null);
                    }}
                    className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>{isRtl ? 'غير محدود' : 'Unlimited'}</span>
                </label>
              </div>
              <input
                type="number"
                min={1}
                required={!isUnlimited}
                disabled={isUnlimited}
                value={isUnlimited ? '' : maxEmployees}
                onChange={(e) => {
                  setMaxEmployees(e.target.value);
                  setPendingSeatReduction(null);
                }}
                placeholder={
                  isUnlimited
                    ? isRtl
                      ? 'غير محدود (مفعّل)'
                      : 'Unlimited (enabled)'
                    : isRtl
                    ? 'أدخل عدد المقاعد'
                    : 'Enter seat quota'
                }
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-emerald-500 disabled:opacity-60"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'تاريخ انتهاء الاشتراك (بتوقيت القاهرة)' : 'Subscription Expiry Date (Cairo)'}
              </label>
              <input
                type="date"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-emerald-500"
              />
              <div className="flex items-center gap-1.5 mt-1.5">
                <button
                  type="button"
                  onClick={() => handleQuickExtend(1)}
                  className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-[10px] font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  +1 {isRtl ? 'شهر' : 'Mo'}
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickExtend(12)}
                  className="px-2 py-0.5 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20 text-[10px] font-bold cursor-pointer"
                >
                  +1 {isRtl ? 'سنة' : 'Year'}
                </button>
              </div>
            </div>
          </div>

          {/* Explicit Bilingual Confirmation Before Lowering Max Seats */}
          {pendingSeatReduction && (
            <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-800 dark:text-rose-200 text-xs space-y-3">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-extrabold">
                    {isRtl
                      ? `تأكيد خفض الحد الأقصى للمقاعد من ${pendingSeatReduction.currentLabel} إلى ${pendingSeatReduction.nextLabel}`
                      : `Confirm lowering max seats from ${pendingSeatReduction.currentLabel} to ${pendingSeatReduction.nextLabel}`}
                  </p>
                  <p className="text-[11px] opacity-90">
                    {isRtl
                      ? 'لا يتم خفض المقاعد أبداً بشكل صامت. هل أنت متأكد من تطبيق هذا الحد الجديد؟'
                      : 'Max seats are never lowered silently. Confirm that you want to save this lower limit.'}
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPendingSeatReduction(null)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-bold text-xs cursor-pointer"
                >
                  {isRtl ? 'تراجع' : 'Cancel'}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => commitSave(pendingSeatReduction.parsedMax)}
                  className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
                >
                  {isRtl
                    ? `نعم، خفض إلى ${pendingSeatReduction.nextLabel}`
                    : `Yes, lower to ${pendingSeatReduction.nextLabel}`}
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'بريد التواصل' : 'Contact Email'}
              </label>
              <input
                type="email"
                dir="ltr"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="billing@company.com"
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'هاتف التواصل / واتساب' : 'Contact Phone / WhatsApp'}
              </label>
              <input
                type="tel"
                dir="ltr"
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="01012345678"
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {/* Orders & Linked Seat Add-Ons Section */}
          {(mainOrders.length > 0 || unlinkedAddons.length > 0) && (
            <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Receipt className="w-3.5 h-3.5 text-emerald-500" />
                  <span>
                    {isRtl ? 'الطلبات وإضافات المقاعد المرتبطة' : 'Orders & Linked Seat Add-Ons'}
                  </span>
                </h4>
                {onOpenSeatAddonModal && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSeatAddonModal(tenant, mainOrders[0]?.id ?? null);
                    }}
                    className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{isRtl ? 'إضافة مقاعد' : 'Add Extra Seats'}</span>
                  </button>
                )}
              </div>

              <div className="space-y-2">
                {mainOrders.slice(0, 5).map((mo) => {
                  const children = seatAddonOrders.filter((a) => a.parent_order_id === mo.id);
                  return (
                    <div
                      key={mo.id}
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60 text-xs space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                            {mo.order_number}
                          </span>
                          <span className="text-slate-500">
                            {getPlanTierLabel(mo.plan_tier, isRtl)} •{' '}
                            {getBillingCycleLabel(mo.billing_cycle || mo.plan_type, isRtl)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-extrabold text-slate-900 dark:text-white tabular-nums">
                            {Number(mo.amount).toLocaleString()} {isRtl ? 'ج.م' : 'EGP'}
                          </span>
                          {onOpenSeatAddonModal && (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenSeatAddonModal(tenant, mo.id);
                              }}
                              className="px-2 py-0.5 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-[10px] font-bold hover:bg-emerald-500/20 cursor-pointer"
                            >
                              + {isRtl ? 'مقاعد' : 'Seats'}
                            </button>
                          )}
                        </div>
                      </div>

                      {children.length > 0 && (
                        <div className="ps-3 border-s-2 border-emerald-500/30 space-y-1.5">
                          {children.map((addon) => {
                            const expired = isSeatAddonExpired(addon);
                            return (
                              <div
                                key={addon.id}
                                className="flex flex-wrap items-center justify-between gap-2 text-[11px] p-2 rounded-lg bg-slate-50 dark:bg-slate-800/70"
                              >
                                <div className="flex items-center gap-1.5">
                                  <Users className="w-3 h-3 text-emerald-500" />
                                  <span className="font-mono font-bold">{addon.order_number}</span>
                                  <span className="font-bold text-slate-700 dark:text-slate-200 tabular-nums">
                                    +{addon.extra_seats ?? 0} {isRtl ? 'مقاعد' : 'seats'}
                                  </span>
                                  {addon.expires_at && (
                                    <span className="text-slate-400 tabular-nums">
                                      ({addon.starts_at?.slice(0, 10) || '—'} → {addon.expires_at.slice(0, 10)})
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-2">
                                  <span className="font-bold tabular-nums">
                                    {Number(addon.amount).toLocaleString()} {isRtl ? 'ج.م' : 'EGP'}
                                  </span>
                                  {expired && (
                                    <span className="px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-bold">
                                      {isRtl ? 'منتهية' : 'Expired'}
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}

                {unlinkedAddons.map((addon) => {
                  const expired = isSeatAddonExpired(addon);
                  return (
                    <div
                      key={addon.id}
                      className="flex flex-wrap items-center justify-between gap-2 text-[11px] p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700"
                    >
                      <div className="flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-emerald-500" />
                        <span className="font-mono font-bold">{addon.order_number}</span>
                        <span className="font-bold tabular-nums">
                          +{addon.extra_seats ?? 0} {isRtl ? 'مقاعد إضافية' : 'extra seats'}
                        </span>
                        {addon.expires_at && (
                          <span className="text-slate-400 tabular-nums">
                            ({addon.starts_at?.slice(0, 10) || '—'} → {addon.expires_at.slice(0, 10)})
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold tabular-nums">
                          {Number(addon.amount).toLocaleString()} {isRtl ? 'ج.م' : 'EGP'}
                        </span>
                        {expired && (
                          <span className="px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-bold">
                            {isRtl ? 'منتهية' : 'Expired'}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Modal Actions */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenOrderModal(tenant);
                }}
                className="px-3 py-2 rounded-xl border border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-xs font-bold hover:bg-emerald-100 transition-all cursor-pointer"
              >
                {isRtl ? 'تسجيل طلب / تجديد' : 'Log Order / Renewal'}
              </button>

              {onOpenSeatAddonModal && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSeatAddonModal(tenant, mainOrders[0]?.id ?? null);
                  }}
                  className="px-3 py-2 rounded-xl border border-purple-500/30 bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 text-xs font-bold hover:bg-purple-100 transition-all cursor-pointer"
                >
                  {isRtl ? '+ إضافة مقاعد' : '+ Seat Add-On'}
                </button>
              )}
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                {isRtl ? 'إلغاء' : 'Cancel'}
              </button>

              <button
                type="submit"
                disabled={saving}
                className="flex items-center gap-1.5 px-5 py-2.5 rounded-xl gradient-btn text-xs font-bold text-white shadow-lg shadow-emerald-500/20 cursor-pointer disabled:opacity-50"
              >
                {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                <span>{isRtl ? 'حفظ التغييرات' : 'Save Changes'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
