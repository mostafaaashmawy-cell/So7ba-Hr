'use client';

import { useRouter } from 'next/navigation';
import {
  languageCookieAssignment,
  LANGUAGE_COOKIE,
  type Language,
} from '@/lib/i18n/language';

export default function LegalLanguageToggle({ language }: { language: Language }) {
  const router = useRouter();

  const toggle = () => {
    const next: Language = language === 'ar' ? 'en' : 'ar';
    localStorage.setItem(LANGUAGE_COOKIE, next);
    document.cookie = languageCookieAssignment(next);
    router.refresh();
  };

  return (
    <button
      type="button"
      onClick={toggle}
      className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:border-emerald-500 transition-colors cursor-pointer"
    >
      {language === 'ar' ? 'English' : 'العربية'}
    </button>
  );
}
