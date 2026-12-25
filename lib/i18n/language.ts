export type Language = 'en' | 'ar';

export const LANGUAGE_COOKIE = 'so7ba-lang';
export const LANGUAGE_COOKIE_MAX_AGE = 31536000;

export function isLanguage(value: string | null | undefined): value is Language {
  return value === 'en' || value === 'ar';
}

export function resolveLanguage(
  cookieValue: string | undefined,
  acceptLanguage: string | null | undefined
): Language {
  if (isLanguage(cookieValue)) {
    return cookieValue;
  }

  const header = acceptLanguage?.trim().toLowerCase() ?? '';
  if (header.startsWith('ar')) {
    return 'ar';
  }

  return 'en';
}

export function languageDirection(language: Language): 'rtl' | 'ltr' {
  return language === 'ar' ? 'rtl' : 'ltr';
}

export function languageCookieAssignment(language: Language): string {
  return `${LANGUAGE_COOKIE}=${language}; Path=/; Max-Age=${LANGUAGE_COOKIE_MAX_AGE}; SameSite=Lax`;
}
