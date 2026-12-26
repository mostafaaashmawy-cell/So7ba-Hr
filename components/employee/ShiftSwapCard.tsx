'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, ArrowLeftRight, CheckCircle2, AlertCircle, Check, X } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { ShiftRecord, ShiftSwapRequestRecord, UserProfile } from '@/lib/types/database';
import { directoryById, listTenantDirectory } from '@/lib/supabase/tenantDirectory';
import { useLanguage } from '@/lib/context/LanguageContext';
import { getCairoDateString } from '@/lib/utils/dateUtils';
import { assignmentKey, indexAssignments, resolveEffectiveShift } from '@/lib/utils/effectiveShift';
import { isPeerReviewableSwapStatus, swapStatusLabel } from '@/lib/utils/shiftSwapWorkflow';
import { extractRpcErrorMessage, localizeBilingualRpcError } from '@/lib/utils/rpcError';
import TimeRangeText from '@/components/common/TimeRangeText';
import type { ShiftAssignmentRecord } from '@/lib/types/database';

interface ShiftSwapCardProps {
  userId: string;
  tenantId: string;
}

export default function ShiftSwapCard({ userId, tenantId }: ShiftSwapCardProps) {
  const { isRtl } = useLanguage();
  const supabase = createClient();

  const [colleagues, setColleagues] = useState<UserProfile[]>([]);
  const [selfProfile, setSelfProfile] = useState<UserProfile | null>(null);
  const [shiftsById, setShiftsById] = useState<Map<string, ShiftRecord>>(new Map());
  const [assignments, setAssignments] = useState<ShiftAssignmentRecord[]>([]);
  const [outgoing, setOutgoing] = useState<ShiftSwapRequestRecord[]>([]);
  const [incoming, setIncoming] = useState<ShiftSwapRequestRecord[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);

  const [targetUserId, setTargetUserId] = useState('');
  const [requestedDate, setRequestedDate] = useState(() => getCairoDateString());
  const [notes, setNotes] = useState('');

  const assignmentMap = useMemo(() => indexAssignments(assignments), [assignments]);

  const loadData = async () => {
    try {
      const directory = await listTenantDirectory(supabase);
      const byId = directoryById(directory);
      const teammates = directory
        .filter((person) => person.id !== userId)
        .map((person) => ({
          id: person.id,
          full_name: person.full_name,
          job_title: person.job_title,
          shift_id: person.shift_id,
        })) as UserProfile[];

      setColleagues(teammates);
      if (teammates.length > 0 && !targetUserId) setTargetUserId(teammates[0].id);

      const { data: selfRow } = await supabase
        .from('users')
        .select('id, shift_id, custom_schedule_enabled, custom_start_time, custom_end_time, custom_work_days')
        .eq('id', userId)
        .maybeSingle();
      if (selfRow) setSelfProfile(selfRow as UserProfile);

      const { data: shiftRows } = await supabase.from('shifts').select('*').eq('tenant_id', tenantId);
      setShiftsById(new Map(((shiftRows || []) as ShiftRecord[]).map((s) => [s.id, s])));

      const { data: assignmentRows } = await supabase
        .from('shift_assignments')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('assignment_date', requestedDate);
      setAssignments((assignmentRows || []) as ShiftAssignmentRecord[]);

      const { data: swaps } = await supabase
        .from('shift_swap_requests')
        .select('*, requester_shift:shifts!requester_shift_id(*), target_shift:shifts!target_shift_id(*)')
        .or(`requester_id.eq.${userId},target_user_id.eq.${userId}`)
        .order('created_at', { ascending: false });

      const mapped = ((swaps || []) as ShiftSwapRequestRecord[]).map((swap) => ({
        ...swap,
        target_user: {
          id: swap.target_user_id,
          full_name: byId.get(swap.target_user_id)?.full_name || '',
        } as UserProfile,
        requester: {
          id: swap.requester_id,
          full_name: byId.get(swap.requester_id)?.full_name || '',
        } as UserProfile,
      }));

      setOutgoing(mapped.filter((s) => s.requester_id === userId));
      setIncoming(mapped.filter((s) => s.target_user_id === userId));
    } catch (err) {
      console.warn('Could not load shift swap data:', err);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, tenantId, requestedDate]);

  const mySchedule = resolveEffectiveShift({
    dateIso: requestedDate,
    user: selfProfile || { id: userId, shift_id: null },
    assignment: assignmentMap.get(assignmentKey(userId, requestedDate)) ?? null,
    shiftsById,
  });

  const colleague = colleagues.find((c) => c.id === targetUserId);
  const colleagueSchedule = colleague
    ? resolveEffectiveShift({
        dateIso: requestedDate,
        user: colleague,
        assignment: assignmentMap.get(assignmentKey(colleague.id, requestedDate)) ?? null,
        shiftsById,
      })
    : null;

  const todayCairo = getCairoDateString();

  const friendlySwapError = (raw: string) => {
    const localized = localizeBilingualRpcError(raw, isRtl);
    const lower = raw.toLowerCase();
    if (lower.includes('past date') || raw.includes('تاريخ سابق')) {
      return isRtl
        ? 'لا يمكن طلب تبديل وردية لتاريخ سابق.'
        : 'Cannot request a shift swap for a past date.';
    }
    if (lower.includes('no assigned shift') || raw.includes('وردية معيّنة')) {
      return isRtl
        ? 'ليس لديك وردية معيّنة في هذا التاريخ، لذلك لا يمكن طلب التبديل.'
        : 'You have no assigned shift on this date, so a swap cannot be requested.';
    }
    return localized;
  };

  const handleSubmitSwap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetUserId) return;

    setSubmitting(true);
    setMsg(null);

    if (requestedDate < todayCairo) {
      setMsg({
        text: isRtl
          ? 'لا يمكن طلب تبديل وردية لتاريخ سابق.'
          : 'Cannot request a shift swap for a past date.',
        error: true,
      });
      setSubmitting(false);
      return;
    }

    if (!mySchedule.shiftId) {
      setMsg({
        text: isRtl
          ? 'ليس لديك وردية معيّنة في هذا التاريخ، لذلك لا يمكن طلب التبديل.'
          : 'You have no assigned shift on this date, so a swap cannot be requested.',
        error: true,
      });
      setSubmitting(false);
      return;
    }

    try {
      const { data, error } = await supabase.rpc('request_shift_swap', {
        p_target_user_id: targetUserId,
        p_swap_date: requestedDate,
        p_notes: notes.trim() || null,
      });
      if (error) throw error;
      const result = data as { success?: boolean; error?: string } | null;
      if (result && result.success === false) {
        throw new Error(result.error || 'Swap request failed');
      }

      setNotes('');
      setMsg({
        text: isRtl
          ? 'تم إرسال طلب التبديل للزميل للموافقة أولاً، ثم يعتمد المشرف العام.'
          : 'Swap request sent. Your colleague must accept it before Super Admin approval.',
        error: false,
      });
      await loadData();
    } catch (err: unknown) {
      setMsg({
        text: friendlySwapError(
          extractRpcErrorMessage(err, isRtl ? 'تعذر إرسال الطلب' : 'Swap request failed')
        ),
        error: true,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handlePeerResponse = async (swapId: string, accept: boolean) => {
    setActionId(swapId);
    setMsg(null);
    try {
      const { data, error } = await supabase.rpc('respond_shift_swap_peer', {
        p_swap_id: swapId,
        p_accept: accept,
      });
      if (error) throw error;
      const result = data as { success?: boolean; error?: string } | null;
      if (result && result.success === false) {
        throw new Error(result.error || 'Response failed');
      }
      setMsg({
        text: accept
          ? isRtl
            ? 'تم قبول الطلب وهو الآن بانتظار اعتماد المشرف العام.'
            : 'Swap accepted and is now awaiting Super Admin approval.'
          : isRtl
            ? 'تم رفض طلب التبديل.'
            : 'Swap request declined.',
        error: false,
      });
      await loadData();
    } catch (err: unknown) {
      setMsg({ text: extractRpcErrorMessage(err, isRtl ? 'تعذر الرد على الطلب' : 'Could not respond'), error: true });
    } finally {
      setActionId(null);
    }
  };

  return (
    <div className="cleariq-card p-6 cleariq-card-hover space-y-6 overflow-x-hidden">
      <div>
        <h3 className="text-base font-extrabold text-slate-950 dark:text-white flex items-center gap-2">
          <ArrowLeftRight className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
          {isRtl ? 'طلب تبديل وردية العمل' : 'Shift Swap Request Engine'}
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
          {isRtl
            ? 'اختر الزميل والتاريخ. يوافق الزميل أولاً ثم يعتمد المشرف العام، ويُطبَّق التبديل على ذلك اليوم فقط.'
            : 'Choose a colleague and date. The colleague accepts first, then Super Admin approval applies the swap for that date only.'}
        </p>
      </div>

      {msg && (
        <div
          className={`p-3.5 rounded-2xl border text-xs flex items-center gap-2 ${
            msg.error
              ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
              : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          {msg.error ? <AlertCircle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
          <span className="font-medium">{msg.text}</span>
        </div>
      )}

      <form onSubmit={handleSubmitSwap} className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div>
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
            {isRtl ? 'الزميل المراد التبديل معه' : 'Target Teammate'}
          </label>
          <select
            value={targetUserId}
            onChange={(e) => setTargetUserId(e.target.value)}
            className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2 text-xs font-semibold dark:bg-slate-900 dark:text-slate-100 dark:border-slate-700"
          >
            {colleagues.map((c) => (
              <option key={c.id} value={c.id}>
                {c.full_name} ({c.job_title || 'Colleague'})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
            {isRtl ? 'تاريخ الوردية المستهدفة' : 'Shift Date'}
          </label>
          <input
            type="date"
            required
            min={todayCairo}
            value={requestedDate}
            onChange={(e) => setRequestedDate(e.target.value)}
            className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2 text-xs font-semibold font-sans dark:bg-slate-900 dark:text-slate-100 dark:border-slate-700"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
            {isRtl ? 'ملاحظات / سبب التبديل' : 'Reason / Notes (Optional)'}
          </label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2 text-xs dark:bg-slate-900 dark:text-slate-100 dark:border-slate-700"
          />
        </div>

        <div className="sm:col-span-3 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
            <div className="font-bold">{isRtl ? 'ورديتك في هذا اليوم' : 'Your shift that day'}</div>
            <div className="text-emerald-600 font-semibold mt-1">
              {mySchedule.shiftName}{' '}
              <TimeRangeText start={mySchedule.startTime} end={mySchedule.endTime} />
            </div>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
            <div className="font-bold">{isRtl ? 'وردية الزميل في هذا اليوم' : 'Colleague shift that day'}</div>
            <div className="text-emerald-600 font-semibold mt-1">
              {colleagueSchedule ? (
                <>
                  {colleagueSchedule.shiftName}{' '}
                  <TimeRangeText start={colleagueSchedule.startTime} end={colleagueSchedule.endTime} />
                </>
              ) : (
                '—'
              )}
            </div>
          </div>
        </div>

        <div className="sm:col-span-3 flex justify-end">
          <button
            type="submit"
            disabled={submitting || colleagues.length === 0}
            className="gradient-btn px-6 py-2.5 rounded-xl text-xs font-bold text-white shadow-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {submitting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <ArrowLeftRight className="w-4 h-4" />}
            <span>{submitting ? (isRtl ? 'جاري الإرسال...' : 'Submitting...') : isRtl ? 'إرسال طلب التبديل' : 'Submit Swap Proposal'}</span>
          </button>
        </div>
      </form>

      {incoming.length > 0 && (
        <div className="space-y-3 pt-4 border-t border-slate-100 dark:border-slate-800">
          <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300">
            {isRtl ? 'طلبات واردة تحتاج ردك' : 'Incoming swap requests'}
          </h4>
          <div className="space-y-2">
            {incoming.map((s) => (
              <div
                key={s.id}
                className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="text-xs">
                  <div className="font-bold">{s.requester?.full_name || 'Colleague'}</div>
                  <div className="text-slate-500">
                    {s.requested_date} · {s.requester_shift?.name || 'Shift'} ⇄ {s.target_shift?.name || 'Shift'}
                  </div>
                  <div className="text-[10px] mt-1">{swapStatusLabel(s.status, isRtl)}</div>
                </div>
                {isPeerReviewableSwapStatus(s.status) && (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={actionId === s.id}
                      onClick={() => handlePeerResponse(s.id, true)}
                      className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-bold cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5 inline" /> {isRtl ? 'قبول' : 'Accept'}
                    </button>
                    <button
                      type="button"
                      disabled={actionId === s.id}
                      onClick={() => handlePeerResponse(s.id, false)}
                      className="px-3 py-1.5 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 text-xs font-bold cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5 inline" /> {isRtl ? 'رفض' : 'Decline'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {outgoing.length > 0 && (
        <div className="space-y-3 pt-4 border-t border-slate-100 dark:border-slate-800">
          <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300">
            {isRtl ? 'سجل طلبات التبديل السابقة' : 'My Shift Swap Proposals'}
          </h4>
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-start text-xs border-collapse">
              <thead>
                <tr className="bg-slate-100 dark:bg-slate-800/80 text-[10px] uppercase tracking-wider">
                  <th className="py-2.5 px-3">{isRtl ? 'التاريخ' : 'Date'}</th>
                  <th className="py-2.5 px-3">{isRtl ? 'الزميل' : 'Teammate'}</th>
                  <th className="py-2.5 px-3">{isRtl ? 'الحالة' : 'Status'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {outgoing.map((s) => (
                  <tr key={s.id}>
                    <td className="py-2.5 px-3 font-sans font-semibold">{s.requested_date}</td>
                    <td className="py-2.5 px-3 font-bold">{s.target_user?.full_name || 'Teammate'}</td>
                    <td className="py-2.5 px-3">{swapStatusLabel(s.status, isRtl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
