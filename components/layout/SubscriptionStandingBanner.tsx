'use client';

import React from 'react';
import { AlertTriangle, Clock, ShieldAlert } from 'lucide-react';
import { useLanguage } from '@/lib/context/LanguageContext';
import {
  PlanTier,
  evaluateSubscriptionStanding,
  getExtraSeatPriceSummary,
  getPlanTierLabel,
} from '@/lib/plans';

export interface SubscriptionStandingBannerProps {
  subscriptionStatus: string | null;
  subscriptionExpiresAt: string | null;
  planTier?: PlanTier | string | null;
  usedSeats?: number | null;
  maxSeats?: number | null;
}

export default function SubscriptionStandingBanner({
  subscriptionStatus,
  subscriptionExpiresAt,
  planTier,
  usedSeats,
  maxSeats,
}: SubscriptionStandingBannerProps) {
  const { isRtl } = useLanguage();

  const standing = evaluateSubscriptionStanding({
    subscriptionStatus,
    subscriptionExpiresAt,
  });

  if (standing.bannerState === 'healthy') {
    return null;
  }

  const isSevere =
    standing.bannerState === 'expired' || standing.bannerState === 'suspended';

  const expiryLabel = subscriptionExpiresAt
    ? subscriptionExpiresAt.slice(0, 10)
    : null;

  let titleAr = '';
  let titleEn = '';
  let bodyAr = '';
  let bodyEn = '';

  if (standing.bannerState === 'expiring_soon') {
    const days = standing.daysUntilExpiry ?? 0;
    titleAr =
      days === 0
        ? 'ينتهي اشتراك شركتك اليوم'
        : `ينتهي اشتراك شركتك خلال ${days} ${days === 1 ? 'يوم' : 'أيام'}`;
    titleEn =
      days === 0
        ? 'Your company subscription expires today'
        : `Your company subscription expires in ${days} day${days === 1 ? '' : 's'}`;
    bodyAr = `الباقة: ${getPlanTierLabel(planTier, true)}${expiryLabel ? ` • تاريخ الانتهاء: ${expiryLabel}` : ''}. يرجى التجديد لتفادي إيقاف إضافة موظفين جدد.`;
    bodyEn = `Plan: ${getPlanTierLabel(planTier, false)}${expiryLabel ? ` • Ends: ${expiryLabel}` : ''}. Renew ahead of time to avoid pausing new employee creation.`;
  } else if (standing.bannerState === 'in_grace') {
    const rem = standing.graceDaysRemaining ?? 0;
    titleAr = `اشتراك شركتك في فترة السماح (متبقي ${rem} ${rem === 1 ? 'يوم' : 'أيام'} من أصل 7 أيام)`;
    titleEn = `Subscription in 7-day grace period (${rem} day${rem === 1 ? '' : 's'} left)`;
    bodyAr =
      'يعمل النظام بالكامل حالياً بشكل طبيعي. يرجى تجديد الاشتراك قبل نهاية فترة السماح حتى لا تتوقف إمكانية إضافة موظفين جدد.';
    bodyEn =
      'All HR features remain active during the grace period. Renew before grace ends so adding new employees is not paused.';
  } else if (standing.bannerState === 'suspended') {
    titleAr = 'اشتراك الشركة موقوف مؤقتاً — تم إيقاف إضافة موظفين جدد فقط';
    titleEn = 'Company subscription is suspended — adding new employees is paused';
    bodyAr =
      'يستمر الحضور والانصراف، الإجازات، قسائم الرواتب وتعديل الموظفين الحاليين بشكل طبيعي. يرجى التواصل لتفعيل الاشتراك.';
    bodyEn =
      'Attendance check-in/out, leaves, payslips, and editing existing employees remain fully available. Contact HumAi support to reactivate.';
  } else {
    titleAr = 'انتهى اشتراك الشركة وفترة السماح — تم إيقاف إضافة موظفين جدد';
    titleEn = 'Subscription expired past grace period — adding new employees is paused';
    bodyAr =
      'بياناتك وموظفوك الحاليون (الحضور، الإجازات، الرواتب) مستمرون بدون أي انقطاع. جدّد الاشتراك لإعادة تفعيل إضافة موظفين جدد.';
    bodyEn =
      'Your team can still check in/out, request leaves, and view payslips uninterrupted. Renew your subscription to add new employees.';
  }

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      role="status"
      className={`mx-4 lg:mx-8 mt-4 rounded-2xl border p-4 text-xs transition-all ${
        isSevere
          ? 'bg-rose-500/10 border-rose-500/30 text-rose-800 dark:text-rose-200'
          : 'bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              isSevere
                ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
            }`}
          >
            {isSevere ? (
              <ShieldAlert className="w-5 h-5" />
            ) : standing.bannerState === 'in_grace' ? (
              <Clock className="w-5 h-5" />
            ) : (
              <AlertTriangle className="w-5 h-5" />
            )}
          </div>

          <div className="space-y-1 min-w-0">
            <p className="font-extrabold text-xs sm:text-sm leading-snug">
              {isRtl ? titleAr : titleEn}
            </p>
            <p className="text-[11px] sm:text-xs opacity-90 leading-relaxed">
              {isRtl ? bodyAr : bodyEn}
            </p>
            <p className="text-[11px] opacity-80 tabular-nums">
              {typeof usedSeats === 'number' && (
                <span className="me-3 font-bold">
                  {isRtl ? 'المقاعد:' : 'Seats:'} {usedSeats} / {maxSeats ?? '∞'}
                </span>
              )}
              <span>{getExtraSeatPriceSummary(isRtl)}</span>
            </p>
          </div>
        </div>

        <a
          href="https://humai-hr.com"
          target="_blank"
          rel="noreferrer"
          className={`px-4 py-2 rounded-xl font-bold text-xs shrink-0 text-center transition-all self-start sm:self-center ${
            isSevere
              ? 'bg-rose-600 hover:bg-rose-700 text-white'
              : 'bg-amber-600 hover:bg-amber-700 text-white'
          }`}
        >
          {isRtl ? 'تجديد / ترقية الاشتراك' : 'Renew / Upgrade'}
        </a>
      </div>
    </div>
  );
}
