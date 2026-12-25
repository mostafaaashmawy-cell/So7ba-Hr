'use client';

import React from 'react';
import { X, TrendingUp, Info } from 'lucide-react';
import { TenantRecord, SubscriptionOrderRecord } from '@/lib/types/database';
import { useLanguage } from '@/lib/context/LanguageContext';
import { computePlatformMrr, getBillingCycleLabel, getPlanTierLabel } from '@/lib/plans';

interface MrrExplainerModalProps {
  tenants: TenantRecord[];
  orders: SubscriptionOrderRecord[];
  onClose: () => void;
}

export default function MrrExplainerModal({
  tenants,
  orders,
  onClose,
}: MrrExplainerModalProps) {
  const { isRtl } = useLanguage();
  const { totalMrr, totalArr, breakdowns } = computePlatformMrr(tenants, orders);
  const roundedTotalMrr = Math.round(totalMrr);
  const roundedTotalArr = Math.round(totalArr);

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/60 backdrop-blur-xs animate-in"
    >
      <div className="w-full max-w-2xl cleariq-card p-5 sm:p-8 space-y-6 max-h-[92vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-500 flex items-center justify-center shrink-0">
              <TrendingUp className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-extrabold text-slate-950 dark:text-white">
                {isRtl
                  ? 'كيف يتم حساب الإيراد الشهري المتكرر (MRR)؟'
                  : 'How MRR (Monthly Recurring Revenue) is Calculated'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isRtl
                  ? 'توحيد الاشتراكات السنوية والشهرية وإضافات المقاعد على أساس شهري'
                  : 'Contract Normalization across Annual, Monthly, Legacy Semi-Annual & Active Seat Add-Ons'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={isRtl ? 'إغلاق' : 'Close'}
            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Core Principles */}
        <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3 text-xs leading-relaxed">
          <div className="flex items-start gap-2.5">
            <Info className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
            <div>
              <strong className="text-slate-900 dark:text-white block font-bold mb-1">
                {isRtl
                  ? 'لماذا نستخدم MRR الموحد بدلاً من إجمالي التحصيل النقدي؟'
                  : 'Why use Normalized MRR instead of Total Cash Collected?'}
              </strong>
              <p className="text-slate-600 dark:text-slate-400">
                {isRtl
                  ? 'العملاء السنويون يدفعون مقدماً لعام كامل (مثلاً 12,000 ج.م لباقة Growth السنوية). يقوم MRR بتوزيع قيمة العقد على عدد أشهر الاشتراك الفعلية وإضافة إضافات المقاعد النشطة موزعة على مدتها.'
                  : 'Annual clients pay upfront for 12 months (e.g. 12,000 EGP for Growth Annual). Normalized MRR spreads each verified paid subscription and active seat add-on across its contract period.'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-2">
            <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <span className="text-[10px] uppercase font-bold text-slate-400 block">
                {isRtl ? 'الباقات السنوية' : 'Annual Plans'}
              </span>
              <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400 block mt-1 tabular-nums">
                {isRtl ? 'القيمة ÷ 12' : 'Amount ÷ 12'}
              </span>
              <span className="text-[11px] text-slate-500 tabular-nums">
                12,000 ÷ 12 = 1,000 {isRtl ? 'ج.م/ش' : 'EGP/mo'}
              </span>
            </div>

            <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <span className="text-[10px] uppercase font-bold text-slate-400 block">
                {isRtl ? 'الباقات الشهرية' : 'Monthly Plans'}
              </span>
              <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400 block mt-1 tabular-nums">
                {isRtl ? 'القيمة ÷ 1' : 'Amount ÷ 1'}
              </span>
              <span className="text-[11px] text-slate-500 tabular-nums">
                600 {isRtl ? 'ج.م/ش (Starter)' : 'EGP/mo (Starter)'}
              </span>
            </div>

            <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <span className="text-[10px] uppercase font-bold text-slate-400 block">
                {isRtl ? 'إضافات المقاعد النشطة' : 'Active Seat Add-Ons'}
              </span>
              <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400 block mt-1 tabular-nums">
                {isRtl ? 'القيمة ÷ مدة الإضافة' : 'Amount ÷ Period'}
              </span>
              <span className="text-[11px] text-slate-500">
                {isRtl ? 'تُحسب طوال مدتها فقط' : 'Normalized by start→end'}
              </span>
            </div>

            <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <span className="text-[10px] uppercase font-bold text-slate-400 block">
                {isRtl ? 'نصف سنوي (سابق)' : 'Semi-Annual (Legacy)'}
              </span>
              <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400 block mt-1 tabular-nums">
                {isRtl ? 'القيمة ÷ 6' : 'Amount ÷ 6'}
              </span>
              <span className="text-[11px] text-slate-500">
                {isRtl ? 'للعقود السابقة فقط' : 'Historic orders preserved'}
              </span>
            </div>
          </div>
        </div>

        {/* Current Live Breakdown */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-900 dark:text-white">
              {isRtl
                ? `تفصيل MRR للعملاء النشطين (${breakdowns.length} شركة)`
                : `Live MRR Composition by Active Client (${breakdowns.length} Workspaces)`}
            </h4>
            <span className="text-xs font-mono font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
              {isRtl ? 'الإجمالي:' : 'Total MRR:'} {roundedTotalMrr.toLocaleString()}{' '}
              {isRtl ? 'ج.م/ش' : 'EGP/mo'}
            </span>
          </div>

          {breakdowns.length === 0 ? (
            <p className="text-xs text-slate-500 italic p-4 text-center">
              {isRtl
                ? 'لا توجد اشتراكات نشطة مسجلة حالياً.'
                : 'No active subscription workspaces currently recorded.'}
            </p>
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 rounded-2xl overflow-x-auto divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              <div className="grid grid-cols-12 p-3 bg-slate-100 dark:bg-slate-800/80 font-bold text-slate-600 dark:text-slate-300 text-[11px] min-w-[480px]">
                <div className="col-span-4">{isRtl ? 'الشركة' : 'Client Workspace'}</div>
                <div className="col-span-3">{isRtl ? 'الباقة / الدورة' : 'Tier & Cycle'}</div>
                <div className="col-span-3">{isRtl ? 'المعادلة' : 'Normalization'}</div>
                <div className="col-span-2 text-end">{isRtl ? 'العائد الشهري' : 'MRR Yield'}</div>
              </div>

              {breakdowns.map((item) => (
                <div
                  key={item.tenantId}
                  className="grid grid-cols-12 p-3 items-center hover:bg-slate-50/50 dark:hover:bg-slate-800/30 min-w-[480px]"
                >
                  <div className="col-span-4 font-bold text-slate-900 dark:text-white truncate pe-2">
                    {item.tenantName}
                  </div>
                  <div className="col-span-3 text-slate-500 text-[11px]">
                    <span className="font-bold text-slate-800 dark:text-slate-200 block">
                      {getPlanTierLabel(item.planTier, isRtl)}
                    </span>
                    <span>{getBillingCycleLabel(item.billingCycle, isRtl)}</span>
                  </div>
                  <div className="col-span-3 text-slate-600 dark:text-slate-400 font-mono text-[11px] tabular-nums">
                    {item.formulaDesc}
                  </div>
                  <div className="col-span-2 text-end font-mono font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    +{Math.round(item.totalMonthlyContribution).toLocaleString()} {isRtl ? 'ج.م' : 'EGP'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* ARR & Summary */}
        <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <span className="text-[10px] uppercase font-bold text-emerald-600 dark:text-emerald-400 block">
              {isRtl ? 'الإيراد السنوي المتوقع (ARR)' : 'Annualized Run-Rate (ARR)'}
            </span>
            <span className="text-xl font-black text-slate-950 dark:text-white font-mono tabular-nums">
              {roundedTotalArr.toLocaleString()} {isRtl ? 'ج.م / سنوياً' : 'EGP / Year'}
            </span>
            <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
              {isRtl ? 'محسوب كالتالي:' : 'Calculated as:'}{' '}
              <code className="font-mono text-emerald-600 dark:text-emerald-400">
                {roundedTotalMrr.toLocaleString()} × 12
              </code>
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl gradient-btn text-xs font-bold text-white shadow-md cursor-pointer self-start sm:self-auto"
          >
            {isRtl ? 'حسناً' : 'Got It'}
          </button>
        </div>
      </div>
    </div>
  );
}
