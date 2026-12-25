import Link from 'next/link';
import HumAiLogo from '@/components/common/HumAiLogo';
import LegalLanguageToggle from '@/components/legal/LegalLanguageToggle';
import type { Language } from '@/lib/i18n/language';

const DRAFT_BANNER =
  'DRAFT — PLACEHOLDER TEXT — NOT LEGAL ADVICE — MUST BE REVIEWED BY A QUALIFIED LAWYER BEFORE PUBLICATION / مسودة — نص مؤقت — يجب مراجعته قانونياً قبل النشر';

export default function LegalPageShell({
  language,
  title,
  children,
}: {
  language: Language;
  title: string;
  children: React.ReactNode;
}) {
  const isRtl = language === 'ar';

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <div className="sticky top-0 z-20 border-b border-amber-300 bg-amber-100 px-4 py-3 text-center text-xs font-bold text-amber-950 dark:border-amber-700 dark:bg-amber-950/70 dark:text-amber-100">
        {DRAFT_BANNER}
      </div>

      <header className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 px-4 py-5">
        <Link href="/login" className="min-w-0">
          <HumAiLogo variant="horizontal" size="sm" showTagline />
        </Link>
        <LegalLanguageToggle language={language} />
      </header>

      <main className="mx-auto w-full max-w-3xl px-4 pb-16">
        <article className="cleariq-card space-y-6 p-6 sm:p-8">
          <h1 className="text-2xl font-extrabold tracking-tight">{title}</h1>
          <div className="space-y-5 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
            {children}
          </div>
        </article>

        <p className="mt-6 text-center text-xs text-slate-500">
          <Link href="/login" className="font-bold text-emerald-600 hover:underline dark:text-emerald-400">
            {isRtl ? 'العودة لتسجيل الدخول' : 'Back to sign in'}
          </Link>
          <span className="mx-2" aria-hidden="true">
            ·
          </span>
          <Link href="/terms" className="font-bold text-emerald-600 hover:underline dark:text-emerald-400">
            {isRtl ? 'الشروط' : 'Terms'}
          </Link>
          <span className="mx-2" aria-hidden="true">
            ·
          </span>
          <Link href="/privacy" className="font-bold text-emerald-600 hover:underline dark:text-emerald-400">
            {isRtl ? 'سياسة الخصوصية' : 'Privacy Policy'}
          </Link>
        </p>
      </main>
    </div>
  );
}
