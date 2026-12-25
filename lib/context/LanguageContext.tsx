'use client';

import React, { createContext, useContext, useState, useEffect } from 'react';
import { translations } from '@/lib/utils/translations';
import {
  LANGUAGE_COOKIE,
  isLanguage,
  languageCookieAssignment,
  languageDirection,
  type Language,
} from '@/lib/i18n/language';

interface LanguageContextType {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: (key: keyof typeof translations.en) => string;
  isRtl: boolean;
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);

function persistLanguage(lang: Language) {
  localStorage.setItem(LANGUAGE_COOKIE, lang);
  document.cookie = languageCookieAssignment(lang);
}

function applyDocumentLanguage(lang: Language) {
  document.documentElement.dir = languageDirection(lang);
  document.documentElement.lang = lang;
}

export function LanguageProvider({
  children,
  initialLanguage = 'en',
}: {
  children: React.ReactNode;
  initialLanguage?: Language;
}) {
  const [language, setLanguageState] = useState<Language>(initialLanguage);

  useEffect(() => {
    const saved = localStorage.getItem(LANGUAGE_COOKIE);
    if (isLanguage(saved)) {
      if (saved !== initialLanguage) {
        setLanguageState(saved);
      }
      persistLanguage(saved);
      applyDocumentLanguage(saved);
      return;
    }

    persistLanguage(initialLanguage);
    applyDocumentLanguage(initialLanguage);
  }, [initialLanguage]);

  const setLanguage = (lang: Language) => {
    setLanguageState(lang);
    persistLanguage(lang);
    applyDocumentLanguage(lang);
  };

  useEffect(() => {
    applyDocumentLanguage(language);
  }, [language]);

  const t = (key: keyof typeof translations.en): string => {
    return translations[language][key] || translations.en[key] || String(key);
  };

  const isRtl = language === 'ar';

  return (
    <LanguageContext.Provider value={{ language, setLanguage, t, isRtl }}>
      <div dir={isRtl ? 'rtl' : 'ltr'} className={isRtl ? 'font-arabic' : ''}>
        {children}
      </div>
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error('useLanguage must be used within a LanguageProvider');
  }
  return context;
}
