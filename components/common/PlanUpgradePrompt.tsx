'use client';

import React from 'react';
import { Sparkles } from 'lucide-react';
import { upgradePromptCopy, type PlanFeature } from '@/lib/planGating';

interface PlanUpgradePromptProps {
  feature: PlanFeature;
  planTier: string | null | undefined;
  isRtl: boolean;
}

export default function PlanUpgradePrompt({ feature, planTier, isRtl }: PlanUpgradePromptProps) {
  const copy = upgradePromptCopy(feature, planTier, isRtl);

  return (
    <div className="cleariq-card p-5 border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 space-y-2">
      <div className="flex items-center gap-2">
        <Sparkles className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
        <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
          {copy.badge}
        </span>
      </div>
      <h3 className="text-sm font-extrabold text-slate-950 dark:text-white">{copy.title}</h3>
      <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">{copy.body}</p>
    </div>
  );
}
