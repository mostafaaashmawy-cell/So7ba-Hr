import { cookies, headers } from 'next/headers';
import { LANGUAGE_COOKIE, resolveLanguage, type Language } from '@/lib/i18n/language';

export async function getRequestLanguage(): Promise<Language> {
  const cookieStore = await cookies();
  const headerStore = await headers();
  return resolveLanguage(
    cookieStore.get(LANGUAGE_COOKIE)?.value,
    headerStore.get('accept-language')
  );
}
