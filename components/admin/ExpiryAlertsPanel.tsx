'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  EXPIRY_ALERT_TYPES,
  expiryStatusLabel,
  expiryTypeLabel,
  type ExpiryAlertType,
  type ExpiryItem,
  type ExpiryStatus,
} from '@/lib/utils/expiryAlerts';
import { AlertTriangle, CalendarClock } from 'lucide-react';

interface ExpiryAlertsPanelProps {
  items: ExpiryItem[];
  isRtl: boolean;
  compact?: boolean;
}

const STATUS_FILTERS: Array<ExpiryStatus | 'all'> = ['all', 'expired', 'critical_14d', 'warning_30d'];

function statusClass(status: ExpiryStatus): string {
  if (status === 'expired') {
    return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900';
  }
  if (status === 'critical_14d') {
    return 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900';
  }
  if (status === 'warning_30d') {
    return 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-900';
  }
  return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900';
}

export default function ExpiryAlertsPanel({ items, isRtl, compact = false }: ExpiryAlertsPanelProps) {
  const [typeFilter, setTypeFilter] = useState<ExpiryAlertType | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<ExpiryStatus | 'all'>('all');

  const actionable = useMemo(
    () => items.filter((item) => item.status !== 'ok'),
    [items]
  );

  const filtered = useMemo(() => {
    return actionable.filter((item) => {
      if (typeFilter !== 'all' && item.alertType !== typeFilter) return false;
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      return true;
    });
  }, [actionable, typeFilter, statusFilter]);

  const counts = useMemo(() => {
    return {
      expired: actionable.filter((item) => item.status === 'expired').length,
      critical_14d: actionable.filter((item) => item.status === 'critical_14d').length,
      warning_30d: actionable.filter((item) => item.status === 'warning_30d').length,
    };
  }, [actionable]);

  return (
    <section className="cleariq-card p-4 sm:p-5 space-y-4 overflow-hidden">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border border-amber-200 dark:border-amber-900 flex items-center justify-center shrink-0">
            <CalendarClock className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-extrabold text-slate-950 dark:text-white">
              {isRtl ? 'تنبيهات انتهاء المستندات والعقود' : 'Document, Contract & Probation Expiry Alerts'}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {isRtl
                ? 'متابعة الانتهاء خلال 30 يوماً و 14 يوماً والحالات المنتهية حسب تقويم القاهرة'
                : 'Tracks 30-day, 14-day, and expired items using the Cairo calendar'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 text-[10px] font-extrabold">
          <span className="px-2 py-1 rounded-lg bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
            {isRtl ? 'منتهٍ' : 'Expired'}: {counts.expired}
          </span>
          <span className="px-2 py-1 rounded-lg bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
            {isRtl ? '14 يوم' : '14d'}: {counts.critical_14d}
          </span>
          <span className="px-2 py-1 rounded-lg bg-sky-50 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300">
            {isRtl ? '30 يوم' : '30d'}: {counts.warning_30d}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as ExpiryAlertType | 'all')}
          className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold"
        >
          <option value="all">{isRtl ? 'كل الأنواع' : 'All types'}</option>
          {EXPIRY_ALERT_TYPES.map((type) => (
            <option key={type} value={type}>
              {expiryTypeLabel(type, isRtl)}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as ExpiryStatus | 'all')}
          className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold"
        >
          {STATUS_FILTERS.map((status) => (
            <option key={status} value={status}>
              {status === 'all' ? (isRtl ? 'كل الحالات' : 'All statuses') : expiryStatusLabel(status, isRtl)}
            </option>
          ))}
        </select>
      </div>

      {filtered.length === 0 ? (
        <div className="text-xs font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4" />
          {isRtl ? 'لا توجد تنبيهات انتهاء ضمن النافذة الحالية.' : 'No expiry alerts in the current window.'}
        </div>
      ) : (
        <div className="space-y-2 max-h-80 overflow-y-auto overflow-x-hidden">
          {filtered.slice(0, compact ? 8 : 40).map((item) => (
            <div
              key={`${item.userId}-${item.alertType}-${item.expiryDate}`}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl border border-slate-200 dark:border-slate-800"
            >
              <div className="min-w-0">
                <div className="text-xs font-extrabold text-slate-950 dark:text-white truncate">
                  {item.fullName || item.userId}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {expiryTypeLabel(item.alertType, isRtl)} • {item.expiryDate} •{' '}
                  {item.daysRemaining < 0
                    ? isRtl
                      ? `متأخر ${Math.abs(item.daysRemaining)} يوم`
                      : `${Math.abs(item.daysRemaining)} days overdue`
                    : isRtl
                    ? `${item.daysRemaining} يوم متبقٍ`
                    : `${item.daysRemaining} days left`}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${statusClass(item.status)}`}>
                  {expiryStatusLabel(item.status, isRtl)}
                </span>
                <Link
                  href={`/dashboard/employees?edit=${item.userId}`}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-[10px] font-extrabold"
                >
                  {isRtl ? 'تعديل الموظف' : 'Edit employee'}
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
