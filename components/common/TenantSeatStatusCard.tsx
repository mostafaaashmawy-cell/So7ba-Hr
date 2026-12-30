'use client';

import React, { useEffect, useState } from 'react';
import { Users, ShieldCheck, AlertTriangle, Sparkles } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useLanguage } from '@/lib/context/LanguageContext';
import {
  PlanTier,
  evaluateSubscriptionStanding,
  getExtraSeatPriceSummary,
  getPlanDifferentiatorsCopy,
  getPlanInclusionSummary,
  getPlanTierLabel,
  isPlanTier,
} from '@/lib/plans';

export interface TenantSeatStatusInfo {
  used: number;
  max: number | null;
  planTier: PlanTier | null;
  subscriptionStatus: string;
  subscriptionExpiresAt: string | null;
  inGrace: boolean;
  goodStanding: boolean;
}

interface TenantSeatStatusCardProps {
  tenantId?: string | null;
  compact?: boolean;
  onStatusLoaded?: (status: TenantSeatStatusInfo) => void;
}

interface RawSeatStatusRow {
  used?: number;
  max?: number | null;
  plan_tier?: string | null;
  subscription_status?: string | null;
  subscription_expires_at?: string | null;
  in_grace?: boolean;
  good_standing?: boolean;
}

export default function TenantSeatStatusCard({
  tenantId,
  compact = false,
  onStatusLoaded,
}: TenantSeatStatusCardProps) {
  const { isRtl } = useLanguage();
  const [status, setStatus] = useState<TenantSeatStatusInfo | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const supabase = createClient();

    async function loadSeatStatus() {
      setLoading(true);
      try {
        const { data, error } = await supabase.rpc('tenant_seat_status');
        if (!error && Array.isArray(data) && data.length > 0) {
          const row = data[0] as RawSeatStatusRow;
          const parsed: TenantSeatStatusInfo = {
            used: Number(row.used ?? 0),
            max: typeof row.max === 'number' ? row.max : null,
            planTier: isPlanTier(row.plan_tier) ? row.plan_tier : null,
            subscriptionStatus: row.subscription_status || 'active',
            subscriptionExpiresAt: row.subscription_expires_at ?? null,
            inGrace: Boolean(row.in_grace),
            goodStanding: row.good_standing !== false,
          };
          if (active) {
            setStatus(parsed);
            onStatusLoaded?.(parsed);
          }
          return;
        }

        // Safe fallback when migration 20261215120000 has not been applied yet
        if (!tenantId) return;
        const [{ data: tenantRow }, { count: userCount }] = await Promise.all([
          supabase
            .from('tenants')
            .select('max_employees, subscription_status, subscription_expires_at')
            .eq('id', tenantId)
            .maybeSingle(),
          supabase
            .from('users')
            .select('id', { count: 'exact', head: true })
            .eq('tenant_id', tenantId),
        ]);

        if (tenantRow && active) {
          const standing = evaluateSubscriptionStanding({
            subscriptionStatus: tenantRow.subscription_status,
            subscriptionExpiresAt: tenantRow.subscription_expires_at,
          });
          const fallback: TenantSeatStatusInfo = {
            used: userCount ?? 0,
            max: typeof tenantRow.max_employees === 'number' ? tenantRow.max_employees : null,
            planTier: null,
            subscriptionStatus: standing.subscriptionStatus,
            subscriptionExpiresAt: tenantRow.subscription_expires_at ?? null,
            inGrace: standing.inGrace,
            goodStanding: standing.goodStanding,
          };
          setStatus(fallback);
          onStatusLoaded?.(fallback);
        }
      } catch (err) {
        console.warn('TenantSeatStatusCard load warning:', err);
      } finally {
        if (active) setLoading(false);
      }
    }

    loadSeatStatus();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId]);

  if (loading) {
    return (
      <div className="cleariq-card p-4 animate-pulse">
        <div className="h-4 w-40 bg-slate-200 dark:bg-slate-800 rounded mb-2" />
        <div className="h-2.5 w-full bg-slate-100 dark:bg-slate-800/80 rounded" />
      </div>
    );
  }

  if (!status) return null;

  const standing = evaluateSubscriptionStanding({
    subscriptionStatus: status.subscriptionStatus,
    subscriptionExpiresAt: status.subscriptionExpiresAt,
  });

  const maxSeats = status.max;
  const pct = maxSeats && maxSeats > 0 ? Math.min(100, Math.round((status.used / maxSeats) * 100)) : 0;
  const atCap = maxSeats !== null && status.used >= maxSeats;
  const nearCap = maxSeats !== null && !atCap && pct >= 85;

  const statusBadgeClass = !status.goodStanding
    ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30'
    : status.inGrace || standing.bannerState === 'expiring_soon'
    ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30'
    : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';

  const statusBadgeLabel = !status.goodStanding
    ? standing.bannerState === 'suspended'
      ? isRtl
        ? 'موقوف'
        : 'Suspended'
      : isRtl
      ? 'منتهي'
      : 'Expired'
    : status.inGrace
    ? isRtl
      ? 'فترة سماح (7 أيام)'
      : 'In 7-day grace'
    : standing.bannerState === 'expiring_soon'
    ? isRtl
      ? 'ينتهي قريباً'
      : 'Expiring soon'
    : isRtl
    ? 'نشط'
    : 'Active';

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className={`cleariq-card ${compact ? 'p-4' : 'p-5'} space-y-3 border ${
        !status.goodStanding || atCap
          ? 'border-amber-500/40'
          : 'border-slate-200 dark:border-slate-800'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <Users className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs sm:text-sm font-extrabold text-slate-950 dark:text-white">
                {isRtl ? 'الباقة واستخدام المقاعد' : 'Plan & Employee Seat Usage'}
              </h3>
              <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[10px] font-extrabold">
                {getPlanTierLabel(status.planTier, isRtl)}
              </span>
              <span
                className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${statusBadgeClass}`}
              >
                {statusBadgeLabel}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {getPlanInclusionSummary(status.planTier, isRtl)}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {getExtraSeatPriceSummary(isRtl)}
            </p>
          </div>
        </div>

        <div className="flex items-baseline gap-1.5 sm:text-end tabular-nums">
          <span className="text-lg sm:text-xl font-black text-slate-950 dark:text-white">
            {status.used}
          </span>
          <span className="text-xs font-bold text-slate-400">
            / {maxSeats !== null ? maxSeats : '∞'} {isRtl ? 'مقعد' : 'seats'}
          </span>
        </div>
      </div>

      {maxSeats !== null && (
        <div className="space-y-1">
          <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${
                atCap ? 'bg-rose-500' : nearCap ? 'bg-amber-500' : 'bg-emerald-500'
              }`}
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            <span>
              {atCap
                ? isRtl
                  ? 'تم الوصول للحد الأقصى للمقاعد — يمكنك تعديل الموظفين الحاليين، وتحتاج لترقية الباقة أو إضافة مقاعد لإضافة موظفين جدد.'
                  : 'Seat limit reached — editing existing employees stays available; add extra seats or upgrade to add more.'
                : !status.goodStanding
                ? isRtl
                  ? 'الاشتراك غير سارٍ حالياً — تعديل الموظفين الحاليين متاح، بينما إضافة موظفين جدد متوقفة حتى التجديد.'
                  : 'Subscription not in good standing — editing existing employees remains active, adding new employees is paused.'
                : isRtl
                ? `متاح ${Math.max(0, maxSeats - status.used)} مقعد لإضافة موظفين جدد`
                : `${Math.max(0, maxSeats - status.used)} seat${maxSeats - status.used === 1 ? '' : 's'} remaining`}
            </span>
            <span className="font-bold">{pct}%</span>
          </div>
        </div>
      )}

      {!status.goodStanding && maxSeats === null && (
        <div className="flex items-center gap-2 text-[11px] text-rose-600 dark:text-rose-400 font-medium">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            {isRtl
              ? 'إضافة موظفين جدد متوقفة حتى تجديد الاشتراك. جميع الموظفين الحاليين يعملون بشكل طبيعي.'
              : 'Adding new employees is paused until renewal. All existing employee operations continue normally.'}
          </span>
        </div>
      )}

      {status.goodStanding && !atCap && !compact && (
        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-100 dark:border-slate-800">
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
            {getPlanDifferentiatorsCopy(isRtl)}
          </span>
          {status.subscriptionExpiresAt && (
            <span className="font-mono tabular-nums flex items-center gap-1">
              <Sparkles className="w-3 h-3 text-emerald-500" />
              {isRtl ? 'التجديد:' : 'Renews:'} {status.subscriptionExpiresAt.slice(0, 10)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
