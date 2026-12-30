'use client';

import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  DollarSign,
  RefreshCw,
  Search,
  User,
  X,
  XCircle,
} from 'lucide-react';
import { AdvanceRecord, TenantSettings, UserProfile } from '@/lib/types/database';
import { createClient } from '@/lib/supabase/client';
import { useLanguage } from '@/lib/context/LanguageContext';
import { evaluateAdvanceOverrideWarnings } from '@/lib/utils/advanceApprovalCheck';
import { formatUiNumber } from '@/lib/utils/dateUtils';
import { formatAdvanceReviewError } from '@/lib/utils/rpcError';

interface TeamAdvanceApprovalCenterProps {
  initialAdvances: AdvanceRecord[];
  teamMembers: UserProfile[];
  currentUserId: string;
  currentUserRole?: 'manager' | 'super_admin';
  tenantSettings?: Partial<TenantSettings> | null;
}

export default function TeamAdvanceApprovalCenter({
  initialAdvances,
  teamMembers,
  currentUserId,
  currentUserRole = 'manager',
  tenantSettings = null,
}: TeamAdvanceApprovalCenterProps) {
  const { t, isRtl } = useLanguage();
  const supabase = createClient();

  const [advances, setAdvances] = useState<AdvanceRecord[]>(initialAdvances);
  const [activeTab, setActiveTab] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending');
  const [searchQuery, setSearchQuery] = useState('');
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [rejectionTargetId, setRejectionTargetId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const [overridePrompt, setOverridePrompt] = useState<{
    advance: AdvanceRecord;
    warnings: string[];
  } | null>(null);

  const membersMap = new Map<string, UserProfile>();
  teamMembers.forEach((m) => membersMap.set(m.id, m));

  const pendingCount = advances.filter((a) => a.status === 'pending').length;
  const approvedCount = advances.filter((a) => a.status === 'approved').length;
  const rejectedCount = advances.filter((a) => a.status === 'rejected').length;

  const filteredAdvances = advances.filter((adv) => {
    if (activeTab !== 'all' && adv.status !== activeTab) return false;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const member = membersMap.get(adv.user_id) || adv.user;
      const nameMatch =
        member?.full_name?.toLowerCase().includes(q) ||
        member?.full_name_ar?.toLowerCase().includes(q) ||
        member?.full_name_en?.toLowerCase().includes(q);
      const monthMatch = adv.month?.toLowerCase().includes(q);
      const notesMatch =
        adv.notes?.toLowerCase().includes(q) ||
        adv.rejection_reason?.toLowerCase().includes(q);
      if (!nameMatch && !monthMatch && !notesMatch) return false;
    }

    return true;
  });

  const executeReview = async (advance: AdvanceRecord, nextStatus: 'approved' | 'rejected') => {
    setProcessingId(advance.id);
    setFeedback(null);

    try {
      const cleanReason = nextStatus === 'rejected' ? rejectionReason.trim() || null : null;
      const { error } = await supabase.rpc('review_advance', {
        p_advance_id: advance.id,
        p_status: nextStatus,
        p_reason: cleanReason,
      });

      if (error) throw error;

      const reviewedAt = new Date().toISOString();
      setAdvances((prev) =>
        prev.map((item) =>
          item.id === advance.id
            ? {
                ...item,
                status: nextStatus,
                reviewed_by: currentUserId,
                reviewed_at: reviewedAt,
                rejection_reason: cleanReason,
              }
            : item
        )
      );

      if (nextStatus === 'rejected') {
        setRejectionTargetId(null);
        setRejectionReason('');
      }
      setOverridePrompt(null);

      setFeedback({
        text: nextStatus === 'approved' ? t('advanceApprovedToast') : t('advanceRejectedToast'),
        error: false,
      });
    } catch (err: unknown) {
      const errMsg = formatAdvanceReviewError(err, isRtl);
      setFeedback({ text: errMsg, error: true });
      setOverridePrompt(null);
    } finally {
      setProcessingId(null);
    }
  };

  const handleApproveClick = (advance: AdvanceRecord) => {
    if (currentUserRole === 'super_admin') {
      const member = membersMap.get(advance.user_id) || advance.user;
      const warnings = evaluateAdvanceOverrideWarnings({
        advanceId: advance.id,
        userId: advance.user_id,
        amount: advance.amount,
        month: advance.month,
        createdAt: advance.created_at,
        employeeBasicSalary: member?.basic_salary,
        settings: tenantSettings,
        allTenantAdvances: advances,
        isRtl,
      });

      if (warnings.length > 0) {
        setOverridePrompt({ advance, warnings });
        return;
      }
    }

    void executeReview(advance, 'approved');
  };

  return (
    <div id="team-advances" className="cleariq-card p-5 sm:p-6 cleariq-card-hover space-y-5 scroll-mt-24">
      {/* Header & Search */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="flex items-start gap-2.5">
          <span className="p-2 rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400 shrink-0">
            <DollarSign className="w-5 h-5" />
          </span>
          <div>
            <h2 className="text-base font-extrabold text-slate-950 dark:text-white">
              {t('teamAdvancesTitle')}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {t('teamAdvancesDesc')}
            </p>
          </div>
        </div>

        <div className="relative w-full md:w-64">
          <Search className="w-4 h-4 text-slate-400 absolute start-3 top-2.5 pointer-events-none" />
          <input
            type="text"
            placeholder={t('searchAdvancesPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl ps-9 pe-4 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500"
          />
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveTab('pending')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
            activeTab === 'pending'
              ? 'bg-amber-500 text-white shadow-sm'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          <span>{t('pendingTab')}</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums ${
              activeTab === 'pending'
                ? 'bg-white/20 text-white'
                : 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-300'
            }`}
          >
            {pendingCount}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('approved')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
            activeTab === 'approved'
              ? 'bg-emerald-600 text-white shadow-sm'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          <span>{t('approvedTab')}</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums ${
              activeTab === 'approved'
                ? 'bg-white/20 text-white'
                : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-300'
            }`}
          >
            {approvedCount}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('rejected')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
            activeTab === 'rejected'
              ? 'bg-rose-600 text-white shadow-sm'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          <span>{t('rejectedTab')}</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums ${
              activeTab === 'rejected'
                ? 'bg-white/20 text-white'
                : 'bg-rose-100 text-rose-800 dark:bg-rose-900/60 dark:text-rose-300'
            }`}
          >
            {rejectedCount}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('all')}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
            activeTab === 'all'
              ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 shadow-sm'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          <span>{t('allRequestsTab')}</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums ${
              activeTab === 'all'
                ? 'bg-white/20 dark:bg-slate-900/20 text-current'
                : 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-200'
            }`}
          >
            {advances.length}
          </span>
        </button>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
            feedback.error
              ? 'bg-rose-50 border-rose-200 text-rose-800 dark:bg-rose-950/30 dark:border-rose-800 dark:text-rose-300'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-300'
          }`}
        >
          {feedback.error ? (
            <AlertCircle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span className="font-bold">{feedback.text}</span>
        </div>
      )}

      {/* Empty State */}
      {filteredAdvances.length === 0 ? (
        <div className="text-center py-10 bg-slate-50 dark:bg-slate-800/40 rounded-2xl border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-xs">
          <DollarSign className="w-8 h-8 mx-auto mb-2 text-slate-400 opacity-60" />
          <p className="font-bold">{t('noMatchingAdvances')}</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-start text-xs">
            <thead className="bg-slate-100 dark:bg-slate-800/80 text-slate-950 dark:text-slate-100 font-semibold uppercase text-[10px] tracking-wider">
              <tr>
                <th className="py-3 px-4 text-start">{t('employeeCol')}</th>
                <th className="py-3 px-4 text-start">{t('advanceAmountCol')}</th>
                <th className="py-3 px-4 text-start">{t('targetMonthCol')}</th>
                <th className="py-3 px-4 text-start">{t('notesReasonCol')}</th>
                <th className="py-3 px-4 text-start">{t('statusCol')}</th>
                <th className="py-3 px-4 text-center">{t('actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-800 dark:text-slate-200">
              {filteredAdvances.map((adv) => {
                const member = membersMap.get(adv.user_id) || adv.user;
                const displayName =
                  (isRtl ? member?.full_name_ar : member?.full_name_en) ||
                  member?.full_name ||
                  '—';
                const isPending = adv.status === 'pending';
                const isApproved = adv.status === 'approved';
                const isProcessing = processingId === adv.id;
                const isRejectingThis = rejectionTargetId === adv.id;
                const isSelf = adv.user_id === currentUserId;

                return (
                  <tr
                    key={adv.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0">
                          <User className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="font-bold text-slate-950 dark:text-white truncate">
                            {displayName}
                          </div>
                          {member?.job_title && (
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                              {member.job_title}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    <td className="py-3.5 px-4 font-extrabold text-slate-950 dark:text-white tabular-nums whitespace-nowrap">
                      {formatUiNumber(Number(adv.amount || 0), isRtl)} {t('egpCurrency')}
                    </td>

                    <td className="py-3.5 px-4 font-semibold text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                      {adv.month ? adv.month.slice(0, 7) : '—'}
                    </td>

                    <td className="py-3.5 px-4 max-w-xs">
                      {adv.notes ? (
                        <p className="text-xs text-slate-700 dark:text-slate-300 line-clamp-2">
                          {adv.notes}
                        </p>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                      {adv.rejection_reason && (
                        <p className="text-[11px] text-rose-600 dark:text-rose-400 font-semibold mt-0.5">
                          {adv.rejection_reason}
                        </p>
                      )}
                    </td>

                    <td className="py-3.5 px-4 whitespace-nowrap">
                      {isPending ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800">
                          <Clock className="w-3 h-3" />
                          {t('pendingTab')}
                        </span>
                      ) : isApproved ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-800">
                          <CheckCircle2 className="w-3 h-3" />
                          {t('approvedTab')}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/40 dark:text-rose-400 dark:border-rose-800">
                          <XCircle className="w-3 h-3" />
                          {t('rejectedTab')}
                        </span>
                      )}
                    </td>

                    <td className="py-3.5 px-4 text-center">
                      {isPending && !isSelf ? (
                        isRejectingThis ? (
                          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-1.5 min-w-[210px]">
                            <input
                              type="text"
                              value={rejectionReason}
                              onChange={(e) => setRejectionReason(e.target.value)}
                              placeholder={t('rejectionReasonPlaceholder')}
                              className="bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-700 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-900 dark:text-slate-100 focus:outline-none"
                            />
                            <div className="flex items-center justify-center gap-1">
                              <button
                                type="button"
                                disabled={isProcessing}
                                onClick={() => executeReview(adv, 'rejected')}
                                className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold transition-colors disabled:opacity-50 cursor-pointer"
                              >
                                {isProcessing ? (
                                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  t('confirmRejectBtn')
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={isProcessing}
                                onClick={() => {
                                  setRejectionTargetId(null);
                                  setRejectionReason('');
                                }}
                                className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center justify-center gap-2">
                            <button
                              type="button"
                              disabled={isProcessing}
                              onClick={() => handleApproveClick(adv)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold shadow-2xs transition-colors disabled:opacity-50 cursor-pointer"
                            >
                              {isProcessing ? (
                                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" />
                              )}
                              <span>{t('approveBtn')}</span>
                            </button>
                            <button
                              type="button"
                              disabled={isProcessing}
                              onClick={() => {
                                setRejectionTargetId(adv.id);
                                setRejectionReason('');
                              }}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 hover:bg-rose-100 text-rose-700 dark:text-rose-300 text-[11px] font-bold transition-colors disabled:opacity-50 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>{t('rejectBtn')}</span>
                            </button>
                          </div>
                        )
                      ) : (
                        <span className="text-[11px] text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Super Admin Policy Override Confirmation Modal */}
      {overridePrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 rounded-3xl p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="p-2 rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-400 shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </span>
                <h3 className="text-sm font-extrabold text-slate-950 dark:text-white">
                  {t('advanceOverrideModalTitle')}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setOverridePrompt(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {t('advanceOverrideModalDesc')}
            </p>

            <ul className="space-y-2 p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 font-semibold list-disc ps-7">
              {overridePrompt.warnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={processingId === overridePrompt.advance.id}
                onClick={() => setOverridePrompt(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-bold hover:bg-slate-200 cursor-pointer"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                disabled={processingId === overridePrompt.advance.id}
                onClick={() => executeReview(overridePrompt.advance, 'approved')}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-xs flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {processingId === overridePrompt.advance.id && (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                )}
                <span>{t('advanceOverrideConfirmBtn')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
