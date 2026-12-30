'use client';

import React, { useState, useEffect } from 'react';
import { Target, Plus, CheckCircle2, AlertCircle } from 'lucide-react';
import { KpiEntryRecord } from '@/lib/types/database';
import { formatDate, formatUiNumber, getCairoDateString } from '@/lib/utils/dateUtils';
import { createClient } from '@/lib/supabase/client';
import { useLanguage } from '@/lib/context/LanguageContext';

export interface TargetItem {
  id: string;
  unit: string;
  target_value: number;
  target_type: 'daily' | 'monthly' | string;
  start_date: string;
  end_date: string;
}

interface KpiTrackerProps {
  userId: string;
  tenantId?: string | null;
  kpiUnit: string;
  initialEntries: KpiEntryRecord[];
  assignedTargets?: TargetItem[];
}

export default function KpiTrackerWidget({
  userId,
  tenantId,
  kpiUnit,
  initialEntries,
  assignedTargets = [],
}: KpiTrackerProps) {
  const { t, isRtl } = useLanguage();
  const [entries, setEntries] = useState<KpiEntryRecord[]>(initialEntries);
  const [amount, setAmount] = useState<number | ''>('');
  const [date, setDate] = useState<string>(() => getCairoDateString());
  const [notes, setNotes] = useState<string>('');
  const [kpiUnits, setKpiUnits] = useState<string[]>([]);
  const [selectedUnit, setSelectedUnit] = useState<string>(kpiUnit || 'tasks');
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);

  const supabase = createClient();

  // Load KPI units configured by Admin
  useEffect(() => {
    const fetchKpiUnits = async () => {
      const { data, error } = await supabase
        .from('kpi_units')
        .select('name')
        .order('name', { ascending: true });

      if (data && !error) {
        const units = data.map((d) => d.name);
        setKpiUnits(units);
        if (units.length > 0 && !units.includes(selectedUnit)) {
          setSelectedUnit(units[0]);
        }
      }
    };
    fetchKpiUnits();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kpiUnit]);

  const totalAchieved = entries.reduce((sum, e) => sum + Number(e.amount), 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (amount === '' || Number(amount) <= 0) {
      setMsg({
        text: isRtl ? 'يرجى إدخال كمية صحيحة أكبر من صفر' : 'Please enter a valid quantity greater than zero',
        error: true,
      });
      return;
    }

    setLoading(true);
    setMsg(null);

    try {
      let activeUserId = userId;
      if (!activeUserId) {
        const { data: authData } = await supabase.auth.getUser();
        activeUserId = authData?.user?.id || '';
      }

      if (!activeUserId) {
        throw new Error(isRtl ? 'لم يتم التعرف على حساب المستخدم، يرجى إعادة تسجيل الدخول' : 'User account not identified, please sign in again');
      }

      const payload: {
        user_id: string;
        date: string;
        amount: number;
        unit: string;
        notes: string | null;
        tenant_id?: string;
      } = {
        user_id: activeUserId,
        date: date || getCairoDateString(),
        amount: Number(amount),
        unit: selectedUnit || 'tasks',
        notes: notes.trim() || null,
      };

      if (tenantId) {
        payload.tenant_id = tenantId;
      }

      const { data, error } = await supabase
        .from('kpi_entries')
        .insert(payload)
        .select();

      if (error) {
        throw error;
      }

      const inserted = data && data.length > 0 ? (data[0] as KpiEntryRecord) : ({
        id: `kpi-${Date.now()}`,
        ...payload,
        created_at: new Date().toISOString(),
      } as unknown as KpiEntryRecord);

      setEntries((prev) => [inserted, ...prev]);
      setAmount('');
      setNotes('');
      setMsg({ text: t('kpiSuccess'), error: false });
    } catch (err: unknown) {
      console.error('KPI submission error:', err);
      const errMsg =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'message' in err && typeof err.message === 'string'
            ? err.message
            : isRtl
              ? 'تعذر حفظ المهمة اليومية'
              : 'Failed to save daily KPI entry';
      setMsg({ text: errMsg, error: true });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="cleariq-card p-6 cleariq-card-hover rounded-2xl space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-purple-500/10 text-purple-400 border border-purple-500/20">
            <Target className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-lg text-slate-950 dark:text-white">{t('kpiTitle')}</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t('assignedMetric')}:{' '}
              <span className="font-bold text-purple-300 capitalize">{kpiUnit || 'tasks'}</span>
            </p>
          </div>
        </div>

        <div className="text-end">
          <span className="text-[11px] text-slate-500 dark:text-slate-400 uppercase tracking-wider block">{t('totalLogged')}</span>
          <span className="text-xl font-extrabold text-purple-400">
            {formatUiNumber(totalAchieved, isRtl)}{' '}
            <span className="text-xs font-normal text-slate-500 dark:text-slate-400">{selectedUnit}</span>
          </span>
        </div>
      </div>

      {msg && (
        <div
          className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
            msg.error
              ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/20'
              : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20'
          }`}
        >
          {msg.error ? <AlertCircle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
          <span>{msg.text}</span>
        </div>
      )}

      {/* Entry Input Form */}
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">{t('date')}</label>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              required
              className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-purple-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">{t('chooseUnit')}</label>
            <select
              value={selectedUnit}
              onChange={(e) => setSelectedUnit(e.target.value)}
              className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-purple-500"
            >
              {kpiUnits.map((unit) => (
                <option key={unit} value={unit}>
                  {unit}
                </option>
              ))}
              {kpiUnits.length === 0 && <option value={selectedUnit}>{selectedUnit}</option>}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
              {t('quantity')}
            </label>
            <input
              type="number"
              min="1"
              step="1"
              value={amount}
              onChange={(e) => setAmount(e.target.value === '' ? '' : Number(e.target.value))}
              placeholder="e.g. 45"
              required
              className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-purple-500"
            />
          </div>
        </div>

        {/* Optional Notes Box */}
        <div>
          <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1.5">
            {t('notes')} <span className="text-[10px] text-slate-500 dark:text-slate-400">({t('optional')})</span>
          </label>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t('notesPlaceholder')}
            rows={2}
            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-purple-500 resize-none"
          />
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={loading}
            className="w-full sm:w-auto gradient-btn px-6 py-2.5 rounded-xl font-bold text-sm text-white shadow-md flex items-center justify-center gap-2 transition-all disabled:opacity-50"
          >
            <Plus className="w-4 h-4" /> {t('logProduction')}
          </button>
        </div>
      </form>

      {/* Assigned Production Targets & Goals */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Target className="w-4 h-4 text-purple-500" />
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
              {isRtl ? 'الأهداف الإنتاجية المحددة لك' : 'Assigned Production Targets'}
            </h4>
          </div>
          {assignedTargets.length > 0 && (
            <span className="text-[10px] font-semibold text-slate-400">
              {assignedTargets.length} {isRtl ? 'أهداف نشطة' : 'active targets'}
            </span>
          )}
        </div>

        {assignedTargets.length === 0 ? (
          <div className="p-4 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-400 bg-slate-50/50 dark:bg-slate-900/40">
            {isRtl
              ? 'لا توجد أهداف إنتاجية مسندة إليك حالياً لهذا الشهر من قبل الإدارة.'
              : 'No operational targets currently assigned by management for this cycle.'}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {assignedTargets.map((target) => {
              // Calculate achieved quantity for this target
              const achievedInWindow = entries
                .filter(
                  (e) =>
                    e.unit?.toLowerCase() === target.unit?.toLowerCase() &&
                    e.date >= target.start_date &&
                    e.date <= target.end_date
                )
                .reduce((sum, e) => sum + Number(e.amount), 0);

              const percent = Math.min(
                100,
                Math.round((achievedInWindow / (Number(target.target_value) || 1)) * 100)
              );
              const isCompleted = achievedInWindow >= Number(target.target_value);

              return (
                <div
                  key={target.id}
                  className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 space-y-2.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-900 dark:text-slate-100 capitalize">
                      {target.unit}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                        isCompleted
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20'
                          : 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-500/10 dark:text-purple-400 dark:border-purple-500/20'
                      }`}
                    >
                      {isCompleted
                        ? isRtl
                          ? 'مكتمل 🎯'
                          : 'Completed 🎯'
                        : isRtl
                        ? target.target_type === 'daily'
                          ? 'هدف يومي'
                          : 'هدف شهري'
                        : target.target_type}
                    </span>
                  </div>

                  <div className="flex items-baseline justify-between text-xs">
                    <span className="text-slate-500 dark:text-slate-400">
                      {isRtl ? 'المحقق / المستهدف:' : 'Achieved / Goal:'}
                    </span>
                    <span className="font-extrabold text-slate-900 dark:text-white font-sans">
                      <span className="text-purple-600 dark:text-purple-400">{achievedInWindow}</span>{' '}
                      /{' '}{target.target_value} {target.unit}
                    </span>
                  </div>

                  {/* Progress Bar */}
                  <div className="space-y-1">
                    <div className="w-full bg-slate-200 dark:bg-slate-700 h-2 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all duration-500 ${
                          isCompleted ? 'bg-emerald-500' : 'bg-purple-600'
                        }`}
                        style={{ width: `${percent}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-[10px] text-slate-400">
                      <span>
                        {formatDate(target.start_date)} - {formatDate(target.end_date)}
                      </span>
                      <span className="font-bold">{percent}%</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Production History */}
      <div>
        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3">{t('recentLog')}</h4>
        {entries.length === 0 ? (
          <div className="text-center py-5 text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700">
            {isRtl ? 'لا توجد بيانات إنتاجية مسجلة.' : 'No KPI entries recorded yet.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs text-slate-700 dark:text-slate-300">
              <thead className="bg-slate-100 dark:bg-slate-800/80 text-slate-950 dark:text-slate-100 uppercase text-[10px] tracking-wider">
                <tr>
                  <th className="px-4 py-2.5 rounded-s-lg dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{t('date')}</th>
                  <th className="px-4 py-2.5 dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{t('quantity')}</th>
                  <th className="px-4 py-2.5 dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{t('unit')}</th>
                  <th className="px-4 py-2.5 rounded-e-lg dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{t('notes')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {entries.slice(0, 10).map((e) => (
                  <tr key={e.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/30 dark:border-slate-800/60 border-b last:border-none">
                    <td className="px-4 py-3 text-slate-500 dark:text-slate-400">{formatDate(e.date)}</td>
                    <td className="px-4 py-3 font-bold text-purple-300">{e.amount}</td>
                    <td className="px-4 py-3 text-slate-500 dark:text-slate-400 capitalize">{e.unit}</td>
                    <td className="px-4 py-3 text-slate-500 dark:text-slate-400 text-xs italic max-w-xs truncate">
                      {e.notes || '--'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
