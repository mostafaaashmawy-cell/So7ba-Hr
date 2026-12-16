'use client';

import React, { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, Mail, RefreshCw } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useLanguage } from '@/lib/context/LanguageContext';
import HumAiLogo from '@/components/common/HumAiLogo';

function isRateLimitAuthError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const obj = err as { status?: number; code?: string; message?: string };
  if (obj.status === 429) return true;
  if (obj.code === 'over_email_send_rate_limit' || obj.code === 'over_request_rate_limit') {
    return true;
  }
  const msg = (obj.message || '').toLowerCase();
  return (
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('for security purposes, you can only request this')
  );
}

function isUserNotFoundAuthError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const obj = err as { code?: string; message?: string };
  if (obj.code === 'user_not_found') return true;
  const msg = (obj.message || '').toLowerCase();
  return msg.includes('user not found');
}

function ForgotPasswordContent() {
  const { language, setLanguage, t, isRtl } = useLanguage();
  const searchParams = useSearchParams();
  const supabase = createClient();

  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isExpiredLink = searchParams.get('error') === 'expired';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) return;

    setLoading(true);
    setErrorMsg(null);
    setSubmitted(false);

    try {
      const configuredAppUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
      const baseOrigin = (
        configuredAppUrl && /^https?:\/\//i.test(configuredAppUrl)
          ? configuredAppUrl
          : window.location.origin
      ).replace(/\/+$/, '');

      const redirectTo = `${baseOrigin}/auth/callback?type=recovery&next=/reset-password`;

      const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo,
      });

      if (error) {
        // Prevent user enumeration: treat user_not_found identically to success
        if (isUserNotFoundAuthError(error)) {
          setSubmitted(true);
          return;
        }
        if (isRateLimitAuthError(error)) {
          setErrorMsg(t('forgotPasswordRateLimitError'));
          return;
        }
        // Never display raw upstream SMTP/provider error strings
        setErrorMsg(t('forgotPasswordSendError'));
        return;
      }

      // Always show the same neutral confirmation message regardless of whether the email exists
      setSubmitted(true);
    } catch {
      setErrorMsg(t('forgotPasswordSendError'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden bg-slate-50 dark:bg-slate-950 font-sans">
      <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-emerald-500/10 dark:bg-emerald-600/15 rounded-full blur-[120px] pointer-events-none" />
      <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-slate-800/10 dark:bg-slate-700/20 rounded-full blur-[120px] pointer-events-none" />

      <div className="w-full max-w-md cleariq-card p-8 relative z-10 space-y-6">
        <div className="flex items-center justify-between">
          <Link
            href="/login"
            className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors"
          >
            {isRtl ? <ArrowRight className="w-3.5 h-3.5" /> : <ArrowLeft className="w-3.5 h-3.5" />}
            <span>{t('backToSignIn')}</span>
          </Link>

          <button
            type="button"
            onClick={() => setLanguage(language === 'ar' ? 'en' : 'ar')}
            className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:border-emerald-500 transition-colors cursor-pointer"
          >
            {language === 'ar' ? 'English' : 'العربية'}
          </button>
        </div>

        <div className="text-center flex flex-col items-center">
          <HumAiLogo variant="full" size="lg" className="mb-3" />
          <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100 tracking-tight">
            {t('forgotPasswordTitle')}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-medium leading-relaxed">
            {t('forgotPasswordSubtitle')}
          </p>
        </div>

        {isExpiredLink && !submitted && !errorMsg && (
          <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs flex items-center gap-2.5 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>{t('forgotPasswordExpiredError')}</span>
          </div>
        )}

        {errorMsg && (
          <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-400 text-xs flex items-center gap-2.5 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {submitted && (
          <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 text-xs flex items-start gap-2.5 font-medium leading-relaxed">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400 mt-0.5" />
            <span>{t('forgotPasswordNeutralSuccess')}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1 text-start">
              {t('workEmailLabel')}
            </label>
            <div className="relative">
              <input
                type="email"
                required
                dir="ltr"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl ps-9 pe-4 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-start"
              />
              <Mail className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute start-3 top-3 pointer-events-none" />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full gradient-btn py-3 rounded-xl font-bold text-sm text-white shadow-sm flex items-center justify-center gap-2 transition-all disabled:opacity-50 cursor-pointer"
          >
            {loading ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>{t('sendingResetLinkBtn')}</span>
              </>
            ) : (
              <span>{t('sendResetLinkBtn')}</span>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}

export default function ForgotPasswordPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-500 text-xs gap-2">
          <RefreshCw className="w-5 h-5 animate-spin text-emerald-500" />
        </div>
      }
    >
      <ForgotPasswordContent />
    </Suspense>
  );
}
