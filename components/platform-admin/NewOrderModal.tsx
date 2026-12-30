'use client';

import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  Receipt,
  AlertCircle,
  RefreshCw,
  Plus,
  Users,
  Link2,
} from 'lucide-react';
import { TenantRecord, SubscriptionOrderRecord } from '@/lib/types/database';
import { useLanguage } from '@/lib/context/LanguageContext';
import {
  NEW_ORDER_BILLING_CYCLES,
  NewOrderBillingCycle,
  OrderKind,
  PLAN_TIER_LIST,
  PlanTier,
  calculateSeatAddonTotal,
  calculateSubscriptionOrderTotal,
  computeEffectiveMaxEmployeesForRenewal,
  computeMaxEmployeesAfterAddon,
  extraSeatPrice,
  getActiveSeatAddonSeats,
  getCairoDateOnly,
  getPlanDifferentiatorsCopy,
  getPlanTierOptionLabel,
  isPlanTier,
  seatCap,
} from '@/lib/plans';

interface NewOrderModalProps {
  tenants: TenantRecord[];
  orders?: SubscriptionOrderRecord[];
  preselectedTenant?: TenantRecord | null;
  initialOrderKind?: OrderKind;
  preselectedParentOrderId?: string | null;
  onClose: () => void;
  onCreateOrder: (
    orderData: Partial<SubscriptionOrderRecord>,
    autoExtendTenant: boolean
  ) => Promise<void>;
}

function addMonthsToDateStr(dateStr: string, months: number): string {
  const base = dateStr ? new Date(`${dateStr}T12:00:00Z`) : new Date();
  if (Number.isNaN(base.getTime())) return getCairoDateOnly();
  base.setUTCMonth(base.getUTCMonth() + months);
  return base.toISOString().slice(0, 10);
}

export default function NewOrderModal({
  tenants,
  orders = [],
  preselectedTenant,
  initialOrderKind = 'subscription',
  preselectedParentOrderId = null,
  onClose,
  onCreateOrder,
}: NewOrderModalProps) {
  const { isRtl } = useLanguage();
  const todayCairo = getCairoDateOnly();

  const [orderKind, setOrderKind] = useState<OrderKind>(initialOrderKind);
  const [selectedTenantId, setSelectedTenantId] = useState<string>(preselectedTenant?.id || '');
  const [customCompanyName, setCustomCompanyName] = useState<string>(preselectedTenant?.name || '');
  const [adminEmail, setAdminEmail] = useState<string>(preselectedTenant?.contact_email || '');
  const [adminPhone, setAdminPhone] = useState<string>(
    preselectedTenant?.contact_phone || preselectedTenant?.super_admin?.mobile || ''
  );

  const initialTier: PlanTier = isPlanTier(preselectedTenant?.plan_tier)
    ? preselectedTenant.plan_tier
    : 'growth';
  const initialCycle: NewOrderBillingCycle =
    preselectedTenant?.subscription_plan === 'monthly' ? 'monthly' : 'annual';

  const [planTier, setPlanTier] = useState<PlanTier>(initialTier);
  const [billingCycle, setBillingCycle] = useState<NewOrderBillingCycle>(initialCycle);
  const [extraSeats, setExtraSeats] = useState<number>(initialOrderKind === 'seat_addon' ? 5 : 0);
  const [extraSeatUnitPrice, setExtraSeatUnitPrice] = useState<number>(
    extraSeatPrice(initialCycle)
  );
  const [parentOrderId, setParentOrderId] = useState<string>(preselectedParentOrderId || '');
  const [startsAt, setStartsAt] = useState<string>(todayCairo);
  const [expiresAt, setExpiresAt] = useState<string>(
    addMonthsToDateStr(todayCairo, initialCycle === 'monthly' ? 1 : 12)
  );

  const [amount, setAmount] = useState<number>(() =>
    initialOrderKind === 'seat_addon'
      ? calculateSeatAddonTotal(5, extraSeatPrice(initialCycle))
      : calculateSubscriptionOrderTotal({
          tier: initialTier,
          cycle: initialCycle,
          extraSeats: 0,
          extraSeatUnitPrice: extraSeatPrice(initialCycle),
        }).total
  );

  const [paymentMethod, setPaymentMethod] = useState<string>('bank_transfer');
  const [paymentStatus, setPaymentStatus] = useState<string>('paid');
  const [paymentReference, setPaymentReference] = useState<string>('');
  const [invoiceDate, setInvoiceDate] = useState<string>(todayCairo);
  const [notes, setNotes] = useState<string>('');
  const [autoExtend, setAutoExtend] = useState<boolean>(true);

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Tracks an already-inserted pending seat_addon row if apply_seat_addon_order failed, so retry never creates duplicates
  const [pendingAddonOrderId, setPendingAddonOrderId] = useState<string | null>(null);

  const selectedTenant = useMemo(
    () => tenants.find((t) => t.id === selectedTenantId) ?? null,
    [tenants, selectedTenantId]
  );

  // Main subscription orders for the selected client (eligible parent orders for seat_addon)
  const clientMainOrders = useMemo(() => {
    if (!selectedTenantId || selectedTenantId === 'new') return [];
    return orders.filter(
      (o) =>
        (!o.order_kind || o.order_kind === 'subscription') &&
        (o.tenant_id === selectedTenantId ||
          (selectedTenant &&
            !o.tenant_id &&
            o.company_name?.toLowerCase().trim() === selectedTenant.name.toLowerCase().trim()))
    );
  }, [orders, selectedTenantId, selectedTenant]);

  // Sync company info & parent order defaults when tenant changes
  useEffect(() => {
    if (selectedTenant) {
      setCustomCompanyName(selectedTenant.name);
      if (selectedTenant.contact_email) setAdminEmail(selectedTenant.contact_email);
      if (selectedTenant.contact_phone || selectedTenant.super_admin?.mobile) {
        setAdminPhone(selectedTenant.contact_phone || selectedTenant.super_admin?.mobile || '');
      }
      if (isPlanTier(selectedTenant.plan_tier)) {
        setPlanTier(selectedTenant.plan_tier);
      }
    }
  }, [selectedTenant]);

  // Auto-select parent order & default add-on end date when in seat_addon mode
  useEffect(() => {
    if (orderKind !== 'seat_addon') return;
    if (clientMainOrders.length > 0) {
      const chosen =
        clientMainOrders.find((o) => o.id === parentOrderId) ??
        clientMainOrders.find((o) => o.payment_status === 'paid') ??
        clientMainOrders[0];
      if (chosen && chosen.id !== parentOrderId) {
        setParentOrderId(chosen.id);
      }
      const parentEnd =
        chosen?.expires_at?.slice(0, 10) ||
        selectedTenant?.subscription_expires_at?.slice(0, 10) ||
        addMonthsToDateStr(startsAt, 12);
      setExpiresAt(parentEnd);
      const parentCycle =
        chosen?.billing_cycle === 'monthly' || chosen?.plan_type === 'monthly'
          ? 'monthly'
          : 'annual';
      setBillingCycle(parentCycle);
    } else if (selectedTenant?.subscription_expires_at) {
      setExpiresAt(selectedTenant.subscription_expires_at.slice(0, 10));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderKind, selectedTenantId, clientMainOrders.length]);

  const subscriptionCalc = calculateSubscriptionOrderTotal({
    tier: planTier,
    cycle: billingCycle,
    extraSeats,
    extraSeatUnitPrice,
  });

  const addonTotal = calculateSeatAddonTotal(extraSeats, extraSeatUnitPrice);

  const handleModeSwitch = (nextKind: OrderKind) => {
    setOrderKind(nextKind);
    setErrorMessage(null);
    setPendingAddonOrderId(null);
    if (nextKind === 'seat_addon') {
      const seats = Math.max(1, extraSeats || 5);
      setExtraSeats(seats);
      const unit = extraSeatPrice(billingCycle);
      setExtraSeatUnitPrice(unit);
      setAmount(calculateSeatAddonTotal(seats, unit));
      if (selectedTenant?.subscription_expires_at) {
        setExpiresAt(selectedTenant.subscription_expires_at.slice(0, 10));
      }
    } else {
      const seats = 0;
      setExtraSeats(seats);
      const unit = extraSeatPrice(billingCycle);
      setExtraSeatUnitPrice(unit);
      setExpiresAt(addMonthsToDateStr(startsAt, billingCycle === 'monthly' ? 1 : 12));
      setAmount(
        calculateSubscriptionOrderTotal({
          tier: planTier,
          cycle: billingCycle,
          extraSeats: seats,
          extraSeatUnitPrice: unit,
        }).total
      );
    }
  };

  const handleTierChange = (nextTier: PlanTier) => {
    setPlanTier(nextTier);
    if (orderKind === 'subscription') {
      setAmount(
        calculateSubscriptionOrderTotal({
          tier: nextTier,
          cycle: billingCycle,
          extraSeats,
          extraSeatUnitPrice,
        }).total
      );
    }
  };

  const handleCycleChange = (nextCycle: NewOrderBillingCycle) => {
    const defaultUnit = extraSeatPrice(nextCycle);
    setBillingCycle(nextCycle);
    setExtraSeatUnitPrice(defaultUnit);
    if (orderKind === 'subscription') {
      setExpiresAt(addMonthsToDateStr(startsAt, nextCycle === 'monthly' ? 1 : 12));
      setAmount(
        calculateSubscriptionOrderTotal({
          tier: planTier,
          cycle: nextCycle,
          extraSeats,
          extraSeatUnitPrice: defaultUnit,
        }).total
      );
    } else {
      setAmount(calculateSeatAddonTotal(extraSeats, defaultUnit));
    }
  };

  const handleExtraSeatsChange = (raw: string) => {
    const nextSeats = Math.max(orderKind === 'seat_addon' ? 1 : 0, Math.floor(Number(raw) || 0));
    setExtraSeats(nextSeats);
    if (orderKind === 'seat_addon') {
      setAmount(calculateSeatAddonTotal(nextSeats, extraSeatUnitPrice));
    } else {
      setAmount(
        calculateSubscriptionOrderTotal({
          tier: planTier,
          cycle: billingCycle,
          extraSeats: nextSeats,
          extraSeatUnitPrice,
        }).total
      );
    }
  };

  const handleExtraUnitPriceChange = (raw: string) => {
    const nextUnit = Math.max(0, Number(raw) || 0);
    setExtraSeatUnitPrice(nextUnit);
    if (orderKind === 'seat_addon') {
      setAmount(calculateSeatAddonTotal(extraSeats, nextUnit));
    } else {
      setAmount(
        calculateSubscriptionOrderTotal({
          tier: planTier,
          cycle: billingCycle,
          extraSeats,
          extraSeatUnitPrice: nextUnit,
        }).total
      );
    }
  };

  const handleParentOrderChange = (nextParentId: string) => {
    setParentOrderId(nextParentId);
    const parent = clientMainOrders.find((o) => o.id === nextParentId);
    if (parent?.expires_at) {
      setExpiresAt(parent.expires_at.slice(0, 10));
    } else if (selectedTenant?.subscription_expires_at) {
      setExpiresAt(selectedTenant.subscription_expires_at.slice(0, 10));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customCompanyName.trim()) {
      setErrorMessage(isRtl ? 'يرجى إدخال اسم الشركة.' : 'Please enter a company name.');
      return;
    }
    if (orderKind === 'seat_addon') {
      if (!selectedTenantId || selectedTenantId === 'new') {
        setErrorMessage(
          isRtl
            ? 'يرجى اختيار شركة قائمة لإضافة مقاعد إضافية لها.'
            : 'Please select an existing client workspace for an extra seats add-on.'
        );
        return;
      }
      if (extraSeats < 1) {
        setErrorMessage(
          isRtl
            ? 'يجب أن يكون عدد المقاعد الإضافية 1 على الأقل.'
            : 'Extra seats must be at least 1.'
        );
        return;
      }
      if (!startsAt || !expiresAt || expiresAt < startsAt) {
        setErrorMessage(
          isRtl
            ? 'يرجى تحديد تاريخ بداية وانتهاء صالحين للإضافة.'
            : 'Please select valid start and end dates for the add-on.'
        );
        return;
      }
    }

    setSubmitting(true);
    setErrorMessage(null);

    try {
      const prefix = orderKind === 'seat_addon' ? 'ADD' : 'ORD';
      const generatedOrderNum = `${prefix}-${Array.from(crypto.getRandomValues(new Uint8Array(4)))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase()}`;

      await onCreateOrder(
        {
          id: orderKind === 'seat_addon' && pendingAddonOrderId ? pendingAddonOrderId : undefined,
          order_number: generatedOrderNum,
          tenant_id: selectedTenantId && selectedTenantId !== 'new' ? selectedTenantId : null,
          company_name: customCompanyName.trim(),
          admin_email: adminEmail.trim() || null,
          admin_phone: adminPhone.trim() || null,
          order_kind: orderKind,
          parent_order_id: orderKind === 'seat_addon' ? parentOrderId || null : null,
          plan_tier: orderKind === 'subscription' ? planTier : selectedTenant?.plan_tier ?? null,
          plan_type: billingCycle,
          billing_cycle: billingCycle,
          extra_seats: extraSeats,
          extra_seat_unit_price: extraSeatUnitPrice,
          amount: Math.max(0, Number(amount) || 0),
          payment_method: paymentMethod,
          payment_status: paymentStatus,
          payment_reference: paymentReference.trim() || null,
          invoice_date: invoiceDate,
          starts_at: startsAt || null,
          expires_at: expiresAt || null,
          notes: notes.trim() || null,
        },
        orderKind === 'subscription' && autoExtend && selectedTenantId !== 'new' && !!selectedTenantId
      );

      setPendingAddonOrderId(null);
      onClose();
    } catch (err: unknown) {
      const pendingId =
        err &&
        typeof err === 'object' &&
        'pendingOrderId' in err &&
        typeof (err as { pendingOrderId?: unknown }).pendingOrderId === 'string'
          ? (err as { pendingOrderId: string }).pendingOrderId
          : null;
      if (pendingId) {
        setPendingAddonOrderId(pendingId);
      }
      const msg = err instanceof Error ? err.message : '';
      setErrorMessage(
        msg ||
          (isRtl ? 'تعذر تسجيل الطلب. يرجى المحاولة مرة أخرى.' : 'Failed to record subscription order')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const baseCap = seatCap(planTier);
  const currentMaxSeats =
    selectedTenant && selectedTenant.max_employees !== undefined
      ? selectedTenant.max_employees
      : undefined;
  const activeAddonSeatsForClient = useMemo(
    () =>
      selectedTenant
        ? getActiveSeatAddonSeats(selectedTenant.id, selectedTenant.name, orders)
        : 0,
    [selectedTenant, orders]
  );
  const effectiveSubscriptionSeats = computeEffectiveMaxEmployeesForRenewal({
    tier: planTier,
    orderExtraSeats: extraSeats,
    activeAddonSeats: activeAddonSeatsForClient,
    currentMaxEmployees: selectedTenant ? currentMaxSeats : undefined,
  });
  const projectedMaxAfterAddon =
    selectedTenant !== null
      ? computeMaxEmployeesAfterAddon(selectedTenant.max_employees ?? null, extraSeats)
      : null;

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/60 backdrop-blur-xs animate-in"
    >
      <div className="w-full max-w-xl cleariq-card p-5 sm:p-8 space-y-5 max-h-[92vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h3 className="text-base sm:text-lg font-extrabold text-slate-950 dark:text-white flex items-center gap-2">
              <Receipt className="w-5 h-5 text-emerald-500 shrink-0" />
              <span>
                {orderKind === 'seat_addon'
                  ? isRtl
                    ? 'طلب إضافة مقاعد إضافية (Add-On)'
                    : 'Extra Seats Add-On Order'
                  : isRtl
                  ? 'تسجيل طلب اشتراك / تجديد'
                  : 'Record Subscription Order / Renewal'}
              </span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {orderKind === 'seat_addon'
                ? isRtl
                  ? 'أضف مقاعد إضافية مرتبطة بالطلب الأساسي للعميل مع تسعير مرن.'
                  : 'Add extra employee seats linked to a client main subscription with flexible pricing.'
                : isRtl
                ? 'سجّل فاتورة اشتراك أو تجديد مع الباقة والمقاعد الإضافية.'
                : 'Log a subscription invoice or renewal with plan tier and optional extra seats.'}
            </p>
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

        {/* Order Kind Toggle */}
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => handleModeSwitch('subscription')}
            className={`py-2 px-3 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              orderKind === 'subscription'
                ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {isRtl ? 'اشتراك / تجديد باقة' : 'Subscription / Renewal'}
          </button>
          <button
            type="button"
            onClick={() => handleModeSwitch('seat_addon')}
            className={`py-2 px-3 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
              orderKind === 'seat_addon'
                ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>{isRtl ? 'إضافة مقاعد (Add-On)' : 'Extra Seats Add-On'}</span>
          </button>
        </div>

        {errorMessage && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Client Selection */}
          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
              {isRtl ? 'مساحة عمل العميل *' : 'Client Workspace *'}
            </label>
            <select
              value={selectedTenantId}
              onChange={(e) => setSelectedTenantId(e.target.value)}
              required={orderKind === 'seat_addon'}
              className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 cursor-pointer"
            >
              <option value="">
                {orderKind === 'seat_addon'
                  ? isRtl
                    ? '-- اختر العميل الحالي --'
                    : '-- Select Existing Client Workspace --'
                  : isRtl
                  ? '-- اختر مساحة عمل حالية أو أضف جديدة --'
                  : '-- Choose Existing Workspace or Type New --'}
              </option>
              {tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.user_count ?? 0}/{t.max_employees ?? '∞'})
                </option>
              ))}
              {orderKind === 'subscription' && (
                <option value="new">
                  {isRtl ? '+ شركة جديدة غير مسجلة بعد' : '+ New / Unregistered Client Company'}
                </option>
              )}
            </select>
          </div>

          {orderKind === 'subscription' ? (
            <>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {isRtl ? 'اسم الشركة / المؤسسة *' : 'Company / Organization Name *'}
                </label>
                <input
                  type="text"
                  required
                  value={customCompanyName}
                  onChange={(e) => setCustomCompanyName(e.target.value)}
                  placeholder={isRtl ? 'مثال: شركة الأمل للتجارة' : 'e.g. Al-Amal Trading Co.'}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {isRtl ? 'هاتف المسؤول' : 'Admin Contact Phone'}
                  </label>
                  <input
                    type="tel"
                    dir="ltr"
                    value={adminPhone}
                    onChange={(e) => setAdminPhone(e.target.value)}
                    placeholder="01012345678"
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {isRtl ? 'البريد الإلكتروني (اختياري)' : 'Admin Email (Optional)'}
                  </label>
                  <input
                    type="email"
                    dir="ltr"
                    value={adminEmail}
                    onChange={(e) => setAdminEmail(e.target.value)}
                    placeholder="admin@company.com"
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              {/* Plan Tier & Billing Cycle */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {isRtl ? 'الباقة (Plan Tier)' : 'Plan Tier'}
                  </label>
                  <select
                    value={planTier}
                    onChange={(e) => handleTierChange(e.target.value as PlanTier)}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 cursor-pointer"
                  >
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
                    value={billingCycle}
                    onChange={(e) => handleCycleChange(e.target.value as NewOrderBillingCycle)}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 cursor-pointer"
                  >
                    {NEW_ORDER_BILLING_CYCLES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {isRtl ? c.labelAr : c.labelEn}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Extra Seats & Unit Price */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {isRtl ? 'مقاعد إضافية (Extra Seats)' : 'Extra Seats'}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={extraSeats}
                    onChange={(e) => handleExtraSeatsChange(e.target.value)}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-emerald-500"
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
                    onChange={(e) => handleExtraUnitPriceChange(e.target.value)}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-emerald-500"
                  />
                  <span className="text-[10px] text-slate-400 mt-0.5 block">
                    {isRtl
                      ? 'افتراضي 50 ج.م شهرياً / 500 ج.م سنوياً — قابل للتعديل لأي عرض'
                      : 'Prefilled 50 EGP/mo or 500 EGP/yr — editable to any value'}
                  </span>
                </div>
              </div>

              {/* Subscription Breakdown */}
              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">
                    {isRtl ? 'سعر الباقة:' : 'Tier price:'}
                  </span>
                  <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                    {subscriptionCalc.basePrice !== null
                      ? `${subscriptionCalc.basePrice.toLocaleString()} ${isRtl ? 'ج.م' : 'EGP'}`
                      : isRtl
                      ? 'تسعير مخصص (Business)'
                      : 'Custom quote (Business)'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">
                    {isRtl ? 'المقاعد الإضافية:' : 'Extra seats:'}
                  </span>
                  <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                    {extraSeats} × {extraSeatUnitPrice.toLocaleString()} ={' '}
                    {subscriptionCalc.extraSeatsTotal.toLocaleString()} {isRtl ? 'ج.م' : 'EGP'}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-1.5 border-t border-slate-200 dark:border-slate-700">
                  <span className="font-bold text-slate-700 dark:text-slate-200">
                    {isRtl ? 'الإجمالي / المقاعد الفعلية بعد التحديث:' : 'Calculated total / Resulting seats:'}
                  </span>
                  <span className="font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {subscriptionCalc.total.toLocaleString()} {isRtl ? 'ج.م' : 'EGP'} •{' '}
                    {selectedTenant && selectedTenant.max_employees === null
                      ? isRtl
                        ? 'غير محدود (يبقى غير محدود)'
                        : 'Unlimited (preserved)'
                      : effectiveSubscriptionSeats !== null
                      ? `${effectiveSubscriptionSeats}${
                          selectedTenant &&
                          typeof selectedTenant.max_employees === 'number' &&
                          baseCap !== null &&
                          effectiveSubscriptionSeats === selectedTenant.max_employees &&
                          selectedTenant.max_employees > baseCap + extraSeats + activeAddonSeatsForClient
                            ? isRtl
                              ? ' (الحد الحالي محفوظ)'
                              : ' (current kept)'
                            : baseCap !== null
                            ? activeAddonSeatsForClient > 0
                              ? ` (${baseCap}+${extraSeats}+${activeAddonSeatsForClient} ${isRtl ? 'إضافة' : 'add-on'})`
                              : ` (${baseCap}+${extraSeats})`
                            : ''
                        }`
                      : isRtl
                      ? 'مخصص'
                      : 'Custom'}
                  </span>
                </div>
              </div>
            </>
          ) : (
            /* Seat Add-On Fields */
            <>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1 flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5 text-emerald-500" />
                  <span>
                    {isRtl
                      ? 'ربط بالطلب الأساسي (Main Order)'
                      : 'Linked Main Subscription Order'}
                  </span>
                </label>
                <select
                  value={parentOrderId}
                  onChange={(e) => handleParentOrderChange(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 cursor-pointer"
                >
                  <option value="">
                    {clientMainOrders.length > 0
                      ? isRtl
                        ? '-- بدون ربط بطلب محدد --'
                        : '-- No specific parent order --'
                      : isRtl
                      ? 'لا توجد طلبات رئيسية مسجلة لهذا العميل'
                      : 'No main subscription orders recorded for this client'}
                  </option>
                  {clientMainOrders.map((mo) => (
                    <option key={mo.id} value={mo.id}>
                      {mo.order_number} — {Number(mo.amount).toLocaleString()} EGP (
                      {mo.expires_at
                        ? `${isRtl ? 'ينتهي' : 'Ends'} ${mo.expires_at.slice(0, 10)}`
                        : mo.invoice_date || mo.billing_cycle || mo.plan_type}
                      )
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {isRtl ? 'عدد المقاعد الإضافية *' : 'Number of Extra Seats *'}
                  </label>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    required
                    value={extraSeats}
                    onChange={(e) => handleExtraSeatsChange(e.target.value)}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {isRtl ? 'سعر المقعد الواحد (ج.م) *' : 'Price per Seat (EGP) *'}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    required
                    value={extraSeatUnitPrice}
                    onChange={(e) => handleExtraUnitPriceChange(e.target.value)}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              {/* Add-on Period Dates */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {isRtl ? 'تاريخ البداية *' : 'Start Date *'}
                  </label>
                  <input
                    type="date"
                    required
                    value={startsAt}
                    onChange={(e) => setStartsAt(e.target.value)}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {isRtl ? 'تاريخ الانتهاء *' : 'End Date *'}
                  </label>
                  <input
                    type="date"
                    required
                    value={expiresAt}
                    onChange={(e) => setExpiresAt(e.target.value)}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              {/* Add-on Formula & Seat Quota Preview */}
              <div className="p-3.5 rounded-2xl bg-emerald-500/5 border border-emerald-500/20 text-xs space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-slate-600 dark:text-slate-300">
                    {isRtl ? 'المعادلة:' : 'Formula:'}
                  </span>
                  <span className="font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
                    {extraSeats} × {extraSeatUnitPrice.toLocaleString()} = {addonTotal.toLocaleString()}{' '}
                    {isRtl ? 'ج.م' : 'EGP'}
                  </span>
                </div>
                {selectedTenant && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-600 dark:text-slate-300">
                      {isRtl ? 'حد المقاعد بعد التفعيل (عند الدفع):' : 'Seat cap once Paid:'}
                    </span>
                    <span className="font-extrabold text-slate-900 dark:text-white tabular-nums">
                      {selectedTenant.max_employees === null
                        ? isRtl
                          ? 'غير محدود → غير محدود'
                          : 'Unlimited → Unlimited'
                        : `${selectedTenant.max_employees ?? 0} → ${projectedMaxAfterAddon ?? extraSeats}`}
                    </span>
                  </div>
                )}
                <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                  {isRtl
                    ? 'عند انتهاء تاريخ الإضافة لن يتم خفض حد المقاعد تلقائياً — سيظهر تنبيه للمراجعة اليدوية.'
                    : 'When the add-on end date passes, max seats will NOT be lowered automatically — an expiry alert will appear for manual review.'}
                </p>
              </div>
            </>
          )}

          {/* Contract Amount & Dates */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'الإجمالي النهائي (ج.م — قابل للتعديل) *' : 'Total Amount (EGP — Editable) *'}
              </label>
              <input
                type="number"
                min={0}
                step="any"
                required
                value={amount}
                onChange={(e) => setAmount(Number(e.target.value))}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums font-bold focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'تاريخ الفاتورة *' : 'Invoice Date *'}
              </label>
              <input
                type="date"
                required
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {orderKind === 'subscription' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {isRtl ? 'تاريخ بداية الاشتراك' : 'Subscription Start Date'}
                </label>
                <input
                  type="date"
                  value={startsAt}
                  onChange={(e) => {
                    setStartsAt(e.target.value);
                    setExpiresAt(
                      addMonthsToDateStr(e.target.value, billingCycle === 'monthly' ? 1 : 12)
                    );
                  }}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {isRtl ? 'تاريخ نهاية الاشتراك' : 'Subscription End Date'}
                </label>
                <input
                  type="date"
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>
          )}

          {/* Payment Method & Status */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'قناة الدفع' : 'Payment Channel'}
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 cursor-pointer"
              >
                <option value="bank_transfer">{isRtl ? 'تحويل بنكي' : 'Bank Wire / Transfer'}</option>
                <option value="instapay">InstaPay</option>
                <option value="cash">{isRtl ? 'نقدي / مباشر' : 'Cash / Office Direct'}</option>
                <option value="vodafone_cash">{isRtl ? 'محفظة إلكترونية' : 'Vodafone Cash / E-Wallet'}</option>
                <option value="cheque">{isRtl ? 'شيك' : 'Cheque'}</option>
                <option value="credit_card">{isRtl ? 'بطاقة ائتمان' : 'Credit Card (Stripe/Paymob)'}</option>
                <option value="fawry">{isRtl ? 'فوري' : 'Fawry'}</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'حالة الدفع' : 'Payment Status'}
              </label>
              <select
                value={paymentStatus}
                onChange={(e) => setPaymentStatus(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 cursor-pointer"
              >
                <option value="paid">
                  {isRtl ? 'مدفوع ومؤكد (مفعّل)' : 'Paid & Verified (Active)'}
                </option>
                <option value="pending">
                  {isRtl ? 'قيد انتظار التأكيد' : 'Pending Payment Verification'}
                </option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'مرجع التحويل / رقم الإيصال' : 'Payment Reference / Receipt #'}
              </label>
              <input
                type="text"
                value={paymentReference}
                onChange={(e) => setPaymentReference(e.target.value)}
                placeholder={isRtl ? 'مثال: TX-9824' : 'e.g. Wire #TX-9824'}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'ملاحظات داخلية' : 'Internal Notes'}
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={isRtl ? 'اختياري...' : 'Optional...'}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {orderKind === 'subscription' && selectedTenantId && selectedTenantId !== 'new' && (
            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-emerald-500/5 border border-emerald-500/20 cursor-pointer">
              <input
                type="checkbox"
                checked={autoExtend}
                onChange={(e) => setAutoExtend(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              <span className="text-xs text-slate-700 dark:text-slate-300">
                {isRtl
                  ? 'تحديث باقة العميل وحد المقاعد وتمديد تاريخ الانتهاء تلقائياً عند كون الطلب مدفوعاً.'
                  : 'Automatically activate workspace, update plan tier & seat cap, and extend expiry when Paid.'}
              </span>
            </label>
          )}

          {/* Actions */}
          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
            >
              {isRtl ? 'إلغاء' : 'Cancel'}
            </button>

            <button
              type="submit"
              disabled={submitting}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl gradient-btn text-xs font-bold text-white shadow-lg shadow-emerald-500/20 cursor-pointer disabled:opacity-50"
            >
              {submitting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              <span>
                {orderKind === 'seat_addon'
                  ? pendingAddonOrderId
                    ? isRtl
                      ? 'إعادة محاولة تفعيل الإضافة المحفوظة'
                      : 'Retry Applying Saved Add-On'
                    : isRtl
                    ? 'حفظ إضافة المقاعد'
                    : 'Save Seat Add-On'
                  : isRtl
                  ? 'تسجيل الطلب'
                  : 'Record Order'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
