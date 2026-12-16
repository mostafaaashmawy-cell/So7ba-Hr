'use client';

import React, { useState } from 'react';
import { X, Sparkles, AlertCircle, CheckCircle2, RefreshCw, Users } from 'lucide-react';
import { useLanguage } from '@/lib/context/LanguageContext';
import {
  PendingPlanApplication,
  getBillingCycleLabel,
  getPlanTierLabel,
  seatCap,
} from '@/lib/plans';
import {
  SubscriptionOrderRecord,
  TenantInvitationRecord,
  TenantRecord,
} from '@/lib/types/database';

interface ApplyActivationPlanModalProps {
  application: PendingPlanApplication<
    TenantRecord,
    TenantInvitationRecord,
    SubscriptionOrderRecord
  >;
  onClose: () => void;
  onConfirm: (params: {
    tenantId: string;
    planTier: PendingPlanApplication['targetPlanTier'];
    billingCycle: PendingPlanApplication['targetCycle'];
    maxEmployees: number | null;
    mirrorOrderId: string | null;
    startsAt: string;
    expiresAt: string;
  }) => Promise<void>;
}

export default function ApplyActivationPlanModal({
  application,
  onClose,
  onConfirm,
}: ApplyActivationPlanModalProps) {
  const { isRtl } = useLanguage();
  const isBusiness = application.targetMaxEmployees === null;
  const [businessMaxInput, setBusinessMaxInput] = useState<string>(
    String(application.tenant.max_employees ?? 150)
  );
  const [isUnlimited, setIsUnlimited] = useState<boolean>(false);
  const [applying, setApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const includedCap = seatCap(application.targetPlanTier);

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    let finalMax: number | null = application.targetMaxEmployees;
    if (isBusiness) {
      if (isUnlimited) {
        finalMax = null;
      } else {
        const parsed = parseInt(businessMaxInput.trim(), 10);
        if (Number.isNaN(parsed) || parsed < 1) {
          setErrorMsg(
            isRtl
              ? 'يرجى إدخال حد أقصى صالح للمقاعد لباقة Business أو تفعيل "غير محدود".'
              : 'Please enter a valid seat quota for Business tier or tick "Unlimited".'
          );
          return;
        }
        finalMax = parsed;
      }
    }

    setApplying(true);
    try {
      await onConfirm({
        tenantId: application.tenant.id,
        planTier: application.targetPlanTier,
        billingCycle: application.targetCycle,
        maxEmployees: finalMax,
        mirrorOrderId: application.mirrorOrder?.id ?? null,
        startsAt: application.startsAt,
        expiresAt: application.expiresAt,
      });
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      setErrorMsg(
        msg ||
          (isRtl
            ? 'تعذر تطبيق الباقة على مساحة العمل.'
            : 'Failed to apply plan to client workspace.')
      );
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/60 backdrop-blur-xs animate-in"
    >
      <div className="w-full max-w-lg cleariq-card p-5 sm:p-7 space-y-5 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
          <h3 className="text-base sm:text-lg font-extrabold text-slate-950 dark:text-white flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-emerald-500 shrink-0" />
            <span>{isRtl ? 'تطبيق الباقة والمقاعد بعد التفعيل' : 'Apply Plan & Seats After Activation'}</span>
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={isRtl ? 'إغلاق' : 'Close'}
            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <form onSubmit={handleApply} className="space-y-4 text-xs">
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">{isRtl ? 'الشركة:' : 'Company:'}</span>
              <span className="font-extrabold text-slate-950 dark:text-white">
                {application.tenant.name}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">{isRtl ? 'الباقة المختارة:' : 'Invitation Plan:'}</span>
              <span className="font-bold text-emerald-600 dark:text-emerald-400">
                {getPlanTierLabel(application.targetPlanTier, isRtl)} •{' '}
                {getBillingCycleLabel(application.targetCycle, isRtl)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">{isRtl ? 'الحد الحالي للمقاعد:' : 'Current max seats:'}</span>
              <span className="font-bold text-slate-800 dark:text-slate-200 tabular-nums">
                {application.tenant.max_employees ?? '∞'}
              </span>
            </div>
            {!isBusiness && (
              <div className="flex items-center justify-between">
                <span className="text-slate-500 flex items-center gap-1">
                  <Users className="w-3.5 h-3.5 text-emerald-500" />
                  {isRtl ? 'الحد الجديد للمقاعد:' : 'New max seats:'}
                </span>
                <span className="font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
                  {application.targetMaxEmployees} ({includedCap} + {application.extraSeats})
                </span>
              </div>
            )}
            <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-700">
              <span className="text-slate-500">{isRtl ? 'مدة الاشتراك:' : 'Subscription period:'}</span>
              <span className="font-mono font-bold tabular-nums">
                {application.startsAt} → {application.expiresAt}
              </span>
            </div>
            {application.mirrorOrder && (
              <div className="flex items-center justify-between">
                <span className="text-slate-500">{isRtl ? 'ربط الفاتورة:' : 'Link mirror order:'}</span>
                <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                  {application.mirrorOrder.order_number} ({Number(application.mirrorOrder.amount).toLocaleString()}{' '}
                  {isRtl ? 'ج.م' : 'EGP'})
                </span>
              </div>
            )}
          </div>

          {isBusiness && (
            <div className="p-3.5 rounded-xl bg-amber-500/5 border border-amber-500/20 space-y-2">
              <div className="flex items-center justify-between">
                <label className="font-bold text-slate-700 dark:text-slate-200">
                  {isRtl ? 'حد المقاعد لباقة Business *' : 'Business Tier Max Seats *'}
                </label>
                <label className="inline-flex items-center gap-1.5 text-[11px] font-bold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isUnlimited}
                    onChange={(e) => setIsUnlimited(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600"
                  />
                  <span>{isRtl ? 'غير محدود' : 'Unlimited'}</span>
                </label>
              </div>
              <input
                type="number"
                min={1}
                required={!isUnlimited}
                disabled={isUnlimited}
                value={isUnlimited ? '' : businessMaxInput}
                onChange={(e) => setBusinessMaxInput(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2 text-xs tabular-nums focus:outline-none focus:border-emerald-500 disabled:opacity-60"
              />
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
            >
              {isRtl ? 'إلغاء' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={applying}
              className="flex items-center gap-1.5 px-5 py-2 rounded-xl gradient-btn text-xs font-bold text-white shadow-md cursor-pointer disabled:opacity-50"
            >
              {applying ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <CheckCircle2 className="w-4 h-4" />
              )}
              <span>{isRtl ? 'تأكيد وتطبيق الباقة' : 'Confirm & Apply Plan'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
