'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import {
  computeOnboardingChecklist,
  type OnboardingChecklistInput,
} from '@/lib/utils/onboardingChecklist';
import { CheckCircle2, ChevronDown, ChevronUp, Circle, Sparkles } from 'lucide-react';

interface GuidedOnboardingChecklistProps extends OnboardingChecklistInput {
  tenantId: string;
  dismissed: boolean;
  isRtl: boolean;
}

export default function GuidedOnboardingChecklist({
  tenantId,
  dismissed,
  isRtl,
  ...input
}: GuidedOnboardingChecklistProps) {
  const supabase = createClient();
  const result = computeOnboardingChecklist(input);
  const [hidden, setHidden] = useState(dismissed);
  const [collapsed, setCollapsed] = useState(result.allComplete);
  const [saving, setSaving] = useState(false);

  const persistDismissed = async (next: boolean) => {
    setSaving(true);
    try {
      const { error } = await supabase
        .from('tenant_settings')
        .update({ onboarding_dismissed: next })
        .eq('tenant_id', tenantId);
      if (error) throw error;
      setHidden(next);
    } catch (err) {
      console.error('Failed to persist onboarding dismiss state:', err);
    } finally {
      setSaving(false);
    }
  };

  if (hidden) {
    return (
      <button
        type="button"
        onClick={() => persistDismissed(false)}
        disabled={saving}
        className="text-[11px] font-bold text-slate-500 hover:text-emerald-700 dark:hover:text-emerald-400"
      >
        {isRtl ? 'إعادة فتح دليل الإعداد' : 'Re-open setup guide'}
      </button>
    );
  }

  return (
    <section className="cleariq-card p-4 sm:p-5 space-y-4 overflow-hidden">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900 flex items-center justify-center shrink-0">
            <Sparkles className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-extrabold text-slate-950 dark:text-white">
              {isRtl ? 'دليل الإعداد الموجّه' : 'Guided Onboarding Checklist'}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {isRtl
                ? `${result.completedCount} / ${result.totalCount} مكتمل`
                : `${result.completedCount} / ${result.totalCount} complete`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold flex items-center gap-1"
          >
            {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            {collapsed ? (isRtl ? 'توسيع' : 'Expand') : isRtl ? 'طي' : 'Collapse'}
          </button>
          <button
            type="button"
            onClick={() => persistDismissed(true)}
            disabled={saving}
            className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold"
          >
            {isRtl ? 'إخفاء الدليل' : 'Dismiss'}
          </button>
        </div>
      </div>

      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
        <div
          className="h-full bg-emerald-500 transition-all"
          style={{ width: `${Math.round((result.completedCount / result.totalCount) * 100)}%` }}
        />
      </div>

      {!collapsed && (
        <ol className="space-y-2">
          {result.steps.map((step) => (
            <li
              key={step.id}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl border border-slate-200 dark:border-slate-800"
            >
              <div className="flex items-start gap-2 min-w-0">
                {step.complete ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                ) : (
                  <Circle className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                )}
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                  {isRtl ? step.titleAr : step.titleEn}
                </span>
              </div>
              {!step.complete && (
                <Link
                  href={step.href}
                  className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 text-[10px] font-extrabold shrink-0"
                >
                  {isRtl ? step.ctaAr : step.ctaEn}
                </Link>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
