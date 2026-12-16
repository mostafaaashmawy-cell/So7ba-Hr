'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, Eye, EyeOff, Lock, RefreshCw } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useLanguage } from '@/lib/context/LanguageContext';
import HumAiLogo from '@/components/common/HumAiLogo';

const RECOVERY_COOKIE_NAME = 'so7ba_pw_recovery';

function hasRecoveryFlagCookie(): boolean {
  if (typeof document === 'undefined') return false;
  return /(?:^|;\s*)so7ba_pw_recovery=1(?:;|$)/.test(document.cookie);
}

function clearRecoveryFlagCookie(): void {
  if (typeof document === 'undefined') return;
  document.cookie = `${RECOVERY_COOKIE_NAME}=; Path=/reset-password; Max-Age=0; SameSite=Lax`;
}

export default function ResetPasswordPage() {
  const router = useRouter();
  const { language, setLanguage, t } = useLanguage();
  const supabase = createClient();

  const [checkingSession, setCheckingSession] = useState(true);
  const [hasRecoverySession, setHasRecoverySession] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let authorizedViaEvent = false;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      // Only allow PASSWORD_RECOVERY event (or an active session accompanied by
      // the short-lived recovery cookie set by /auth/callback when type=recovery).
      if (event === 'PASSWORD_RECOVERY' && session) {
        authorizedViaEvent = true;
        setHasRecoverySession(true);
        setCheckingSession(false);
      }
    });

    const verifyRecoveryAuthorization = async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!active) return;

      if (session && hasRecoveryFlagCookie()) {
        setHasRecoverySession(true);
        setCheckingSession(false);
        return;
      }

      // Allow a short window ONLY for a hash-fragment PASSWORD_RECOVERY event to fire.
      // Any ordinary logged-in session without PASSWORD_RECOVERY or the recovery cookie
      // is rejected and redirected to /forgot-password.
      const timer = window.setTimeout(async () => {
        if (!active || authorizedViaEvent) return;
        const {
          data: { session: retrySession },
        } = await supabase.auth.getSession();
        if (!active || authorizedViaEvent) return;

        if (retrySession && hasRecoveryFlagCookie()) {
          setHasRecoverySession(true);
          setCheckingSession(false);
        } else if (retrySession) {
          // Logged-in user without a recovery event/flag cannot reset password here
          router.replace('/forgot-password');
        } else {
          router.replace('/forgot-password?error=expired');
        }
      }, 450);

      return () => window.clearTimeout(timer);
    };

    void verifyRecoveryAuthorization();

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [router, supabase]);

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (password.length < 8) {
      setErrorMsg(t('passwordMinLengthError'));
      return;
    }

    if (password !== confirmPassword) {
      setErrorMsg(t('passwordMismatchError'));
      return;
    }

    setLoading(true);
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) {
        const lower = (error.message || '').toLowerCase();
        if (lower.includes('least 8') || lower.includes('short')) {
          setErrorMsg(t('passwordMinLengthError'));
        } else {
          setErrorMsg(t('forgotPasswordExpiredError'));
        }
        return;
      }

      clearRecoveryFlagCookie();
      await supabase.auth.signOut();
      router.replace('/login?reset=1');
    } catch {
      setErrorMsg(t('forgotPasswordExpiredError'));
    } finally {
      setLoading(false);
    }
  };

  if (checkingSession || !hasRecoverySession) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400 text-xs gap-2 font-sans">
        <RefreshCw className="w-5 h-5 animate-spin text-emerald-500" />
        <span>{t('verifyingSessionText')}</span>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden bg-slate-50 dark:bg-slate-950 font-sans">
      <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-emerald-500/10 dark:bg-emerald-600/15 rounded-full blur-[120px] pointer-events-none" />
      <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-slate-800/10 dark:bg-slate-700/20 rounded-full blur-[120px] pointer-events-none" />

      <div className="w-full max-w-md cleariq-card p-8 relative z-10 space-y-6">
        <div className="flex items-center justify-end">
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
            {t('resetPasswordTitle')}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-medium leading-relaxed">
            {t('resetPasswordSubtitle')}
          </p>
        </div>

        {errorMsg && (
          <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-400 text-xs flex items-center gap-2.5 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <form onSubmit={handleUpdatePassword} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1 text-start">
              {t('newPasswordLabel')}
            </label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                dir="ltr"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t('passwordMinLengthHint')}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl ps-9 pe-10 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-start"
              />
              <Lock className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute start-3 top-3 pointer-events-none" />
              <button
                type="button"
                aria-label={showPassword ? t('hidePasswordAria') : t('showPasswordAria')}
                onClick={() => setShowPassword((v) => !v)}
                className="absolute end-3 top-2.5 p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1 text-start">
              {t('confirmPasswordLabel')}
            </label>
            <div className="relative">
              <input
                type={showConfirmPassword ? 'text' : 'password'}
                required
                minLength={8}
                dir="ltr"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder={t('passwordMinLengthHint')}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl ps-9 pe-10 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-start"
              />
              <Lock className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute start-3 top-3 pointer-events-none" />
              <button
                type="button"
                aria-label={showConfirmPassword ? t('hidePasswordAria') : t('showPasswordAria')}
                onClick={() => setShowConfirmPassword((v) => !v)}
                className="absolute end-3 top-2.5 p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full gradient-btn py-3 rounded-xl font-bold text-sm text-white shadow-sm flex items-center justify-center gap-2 transition-all disabled:opacity-50 mt-2 cursor-pointer"
          >
            {loading ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>{t('updatingPasswordBtn')}</span>
              </>
            ) : (
              <span>{t('updatePasswordBtn')}</span>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
