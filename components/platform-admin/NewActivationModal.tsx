'use client';

import React, { useState } from 'react';
import {
  X,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  Share2,
  RefreshCw,
  Plus,
  Briefcase,
  Users,
} from 'lucide-react';
import { useLanguage } from '@/lib/context/LanguageContext';
import {
  NEW_ORDER_BILLING_CYCLES,
  NewOrderBillingCycle,
  PLAN_TIER_LIST,
  PlanTier,
  calculateSubscriptionOrderTotal,
  extraSeatPrice,
  getPlanDifferentiatorsCopy,
  getPlanTierOptionLabel,
  seatCap,
} from '@/lib/plans';

export interface NewActivationPayload {
  companyName: string;
  adminName: string;
  adminEmail: string;
  planTier: PlanTier;
  plan: NewOrderBillingCycle;
  extraSeats: number;
  extraSeatUnitPrice: number;
  amount: number;
  paymentMethod: string;
  notes: string;
}

interface NewActivationModalProps {
  appDomain: string;
  onClose: () => void;
  onGenerate: (data: NewActivationPayload) => Promise<string>;
}

export default function NewActivationModal({
  appDomain,
  onClose,
  onGenerate,
}: NewActivationModalProps) {
  const { isRtl } = useLanguage();
  void appDomain;

  const [formCompany, setFormCompany] = useState('');
  const [formAdminName, setFormAdminName] = useState('');
  const [formAdminEmail, setFormAdminEmail] = useState('');
  const [formTier, setFormTier] = useState<PlanTier>('growth');
  const [formPlan, setFormPlan] = useState<NewOrderBillingCycle>('annual');
  const [extraSeats, setExtraSeats] = useState<number>(0);
  const [extraSeatUnitPrice, setExtraSeatUnitPrice] = useState<number>(extraSeatPrice('annual'));
  const [formAmount, setFormAmount] = useState<number>(
    calculateSubscriptionOrderTotal({
      tier: 'growth',
      cycle: 'annual',
      extraSeats: 0,
      extraSeatUnitPrice: extraSeatPrice('annual'),
    }).total
  );
  const [formPaymentMethod, setFormPaymentMethod] = useState('bank_transfer');
  const [formNotes, setFormNotes] = useState('');

  const [generating, setGenerating] = useState(false);
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const calc = calculateSubscriptionOrderTotal({
    tier: formTier,
    cycle: formPlan,
    extraSeats,
    extraSeatUnitPrice,
  });

  const recalcAmount = (nextTier: PlanTier, nextCycle: NewOrderBillingCycle, nextSeats: number, nextUnit: number) => {
    const next = calculateSubscriptionOrderTotal({
      tier: nextTier,
      cycle: nextCycle,
      extraSeats: nextSeats,
      extraSeatUnitPrice: nextUnit,
    });
    setFormAmount(next.total);
  };

  const handleTierChange = (nextTier: PlanTier) => {
    setFormTier(nextTier);
    recalcAmount(nextTier, formPlan, extraSeats, extraSeatUnitPrice);
  };

  const handleCycleChange = (nextCycle: NewOrderBillingCycle) => {
    const defaultUnit = extraSeatPrice(nextCycle);
    setFormPlan(nextCycle);
    setExtraSeatUnitPrice(defaultUnit);
    recalcAmount(formTier, nextCycle, extraSeats, defaultUnit);
  };

  const handleExtraSeatsChange = (raw: string) => {
    const nextSeats = Math.max(0, Math.floor(Number(raw) || 0));
    setExtraSeats(nextSeats);
    recalcAmount(formTier, formPlan, nextSeats, extraSeatUnitPrice);
  };

  const handleExtraUnitPriceChange = (raw: string) => {
    const nextUnit = Math.max(0, Number(raw) || 0);
    setExtraSeatUnitPrice(nextUnit);
    recalcAmount(formTier, formPlan, extraSeats, nextUnit);
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formCompany.trim()) return;

    setGenerating(true);
    setErrorMessage(null);

    try {
      const link = await onGenerate({
        companyName: formCompany.trim(),
        adminName: formAdminName.trim(),
        adminEmail: formAdminEmail.trim(),
        planTier: formTier,
        plan: formPlan,
        extraSeats,
        extraSeatUnitPrice,
        amount: Math.max(0, Number(formAmount) || 0),
        paymentMethod: formPaymentMethod,
        notes: formNotes.trim(),
      });
      setGeneratedLink(link);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      setErrorMessage(
        msg ||
          (isRtl
            ? 'تعذر إنشاء رابط التفعيل. يرجى المحاولة مرة أخرى.'
            : 'Failed to generate invitation token')
      );
    } finally {
      setGenerating(false);
    }
  };

  const copyToClipboard = (link: string) => {
    navigator.clipboard.writeText(link);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2500);
  };

  const baseCap = seatCap(formTier);

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/60 backdrop-blur-xs animate-in"
    >
      <div className="w-full max-w-xl cleariq-card p-5 sm:p-8 space-y-5 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h3 className="text-base sm:text-lg font-extrabold text-slate-950 dark:text-white flex items-center gap-2">
              <Briefcase className="w-5 h-5 text-emerald-500 shrink-0" />
              <span>{isRtl ? 'رابط تفعيل عميل جديد' : 'New Client Onboarding Link'}</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {isRtl
                ? 'أصدر رابط تفعيل لمرة واحدة باختيار الباقة والمقاعد الإضافية.'
                : 'Issue a single-use activation token with plan tier, billing cycle, and optional extra seats.'}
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

        {errorMessage && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {generatedLink ? (
          <div className="space-y-4 animate-in">
            <div className="p-5 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-center space-y-2">
              <div className="w-12 h-12 rounded-full bg-emerald-500/20 text-emerald-500 mx-auto flex items-center justify-center">
                <CheckCircle2 className="w-7 h-7" />
              </div>
              <h4 className="text-sm font-black text-slate-950 dark:text-white">
                {isRtl ? 'رابط التفعيل جاهز!' : 'Activation Link Ready!'}
              </h4>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                {isRtl ? 'تم حجز مساحة العمل لشركة:' : 'Workspace reserved for:'}{' '}
                <strong className="text-slate-900 dark:text-white">{formCompany}</strong>
              </p>
              <p className="text-[11px] text-amber-700 dark:text-amber-300 pt-1 font-medium">
                {isRtl
                  ? 'بعد إكمال العميل التفعيل، اضغط "تطبيق الباقة" من لوحة التحكم لتفعيل الباقة والمقاعد وربط الفاتورة.'
                  : 'After the client activates, click "Apply plan" in the platform console to set their tier, seats, and link the order.'}
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                {isRtl ? 'رابط تفعيل العميل:' : 'Client Onboarding URL:'}
              </label>
              <div
                dir="ltr"
                className="flex items-center gap-2 p-3 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-xs text-slate-900 dark:text-slate-100 break-all select-all"
              >
                <span>{generatedLink}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                onClick={() => copyToClipboard(generatedLink)}
                className="flex items-center justify-center gap-2 py-2.5 rounded-xl gradient-btn text-xs font-bold text-white shadow-lg shadow-emerald-500/20 cursor-pointer"
              >
                {copiedLink ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                {copiedLink
                  ? isRtl
                    ? 'تم النسخ!'
                    : 'Copied to Clipboard!'
                  : isRtl
                  ? 'نسخ رابط التفعيل'
                  : 'Copy Activation Link'}
              </button>

              <a
                href={`https://api.whatsapp.com/send?text=${encodeURIComponent(
                  `أهلاً بكم في منصة HumAi! تفضلوا بإكمال إعداد مساحة العمل لشركتكم (${formCompany}) عبر الرابط المعتمد: ${generatedLink}`
                )}`}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-center gap-2 py-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs font-bold transition-all"
              >
                <Share2 className="w-4 h-4" />
                <span>{isRtl ? 'مشاركة عبر واتساب' : 'Share on WhatsApp'}</span>
              </a>
            </div>

            <div className="pt-2 text-center">
              <button
                type="button"
                onClick={onClose}
                className="text-xs text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 font-bold cursor-pointer"
              >
                {isRtl ? 'تم / العودة للوحة التحكم' : 'Done / Return to Super Console'}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleGenerate} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'اسم الشركة / المؤسسة *' : 'Company / Organization Name *'}
              </label>
              <input
                type="text"
                required
                placeholder={isRtl ? 'مثال: مجموعة النور' : 'e.g. Al-Nour Group'}
                value={formCompany}
                onChange={(e) => setFormCompany(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {isRtl ? 'اسم مسؤول الشركة' : 'Client Admin Name'}
                </label>
                <input
                  type="text"
                  placeholder={isRtl ? 'مثال: محمود علي' : 'e.g. Mahmoud Ali'}
                  value={formAdminName}
                  onChange={(e) => setFormAdminName(e.target.value)}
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
                  placeholder="admin@alnour.com"
                  value={formAdminEmail}
                  onChange={(e) => setFormAdminEmail(e.target.value)}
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
                  value={formTier}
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
                  value={formPlan}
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

            {/* Extra Seats & Editable Price per Extra Seat */}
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
                    ? 'افتراضي 50 ج.م شهرياً / 500 ج.م سنوياً — قابل للتعديل اليدوي'
                    : 'Default 50 EGP/mo or 500 EGP/yr — editable for any promo'}
                </span>
              </div>
            </div>

            {/* Pricing & Seat Quota Breakdown */}
            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">
                  {isRtl ? 'سعر الباقة الأساسية:' : 'Tier base price:'}
                </span>
                <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                  {calc.basePrice !== null
                    ? `${calc.basePrice.toLocaleString()} ${isRtl ? 'ج.م' : 'EGP'}`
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
                  {extraSeats} × {extraSeatUnitPrice.toLocaleString()} = {calc.extraSeatsTotal.toLocaleString()}{' '}
                  {isRtl ? 'ج.م' : 'EGP'}
                </span>
              </div>
              <div className="flex items-center justify-between pt-1.5 border-t border-slate-200 dark:border-slate-700">
                <span className="font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-emerald-500" />
                  {isRtl ? 'إجمالي المقاعد الناتج:' : 'Resulting seat cap:'}
                </span>
                <span className="font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
                  {calc.maxEmployees !== null
                    ? `${calc.maxEmployees} (${baseCap} + ${extraSeats})`
                    : isRtl
                    ? 'مخصص (+100)'
                    : 'Custom (100+)'}
                </span>
              </div>
              <p className="text-[11px] text-amber-700 dark:text-amber-300 pt-1">
                {isRtl
                  ? 'ملاحظة: يتم تطبيق الباقة والمقاعد المختارة من لوحة التحكم عبر زر "تطبيق الباقة" فور إكمال العميل للتفعيل.'
                  : 'Note: The selected plan tier and seats are applied from the Platform Console ("Apply plan") right after the client activates.'}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {isRtl ? 'المبلغ المدفوع (ج.م — قابل للتعديل)' : 'Amount Paid (EGP — Editable)'}
                </label>
                <input
                  type="number"
                  min={0}
                  value={formAmount}
                  onChange={(e) => setFormAmount(Number(e.target.value))}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 tabular-nums font-bold focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  {isRtl ? 'قناة الدفع' : 'Payment Channel'}
                </label>
                <select
                  value={formPaymentMethod}
                  onChange={(e) => setFormPaymentMethod(e.target.value)}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 cursor-pointer"
                >
                  <option value="bank_transfer">{isRtl ? 'تحويل بنكي' : 'Bank Wire / Transfer'}</option>
                  <option value="instapay">InstaPay</option>
                  <option value="cash">{isRtl ? 'نقدي / مباشر' : 'Cash / Direct Office'}</option>
                  <option value="vodafone_cash">{isRtl ? 'محفظة إلكترونية / فودافون كاش' : 'Vodafone Cash / E-Wallet'}</option>
                  <option value="cheque">{isRtl ? 'شيك' : 'Cheque'}</option>
                  <option value="credit_card">{isRtl ? 'بطاقة ائتمان' : 'Credit Card (Stripe/Paymob)'}</option>
                  <option value="fawry">{isRtl ? 'فوري' : 'Fawry'}</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                {isRtl ? 'مرجع الدفع / ملاحظات' : 'Payment Reference / Notes'}
              </label>
              <input
                type="text"
                placeholder={isRtl ? 'مثال: تحويل #TX-9842' : 'e.g. Wire #TX-9842'}
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>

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
                disabled={generating}
                className="flex items-center gap-2 px-5 py-2.5 rounded-xl gradient-btn text-xs font-bold text-white shadow-lg shadow-emerald-500/20 cursor-pointer disabled:opacity-50"
              >
                {generating ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                <span>{isRtl ? 'إنشاء رابط التفعيل' : 'Generate Activation Link'}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
