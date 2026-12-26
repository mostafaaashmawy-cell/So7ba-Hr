'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { createClient } from '@/lib/supabase/client';
import { TenantSettings } from '@/lib/types/database';
import {
  EMPLOYEE_DOCUMENT_URL_TTL_SECONDS,
  canonicalEmployeeDocumentRef,
  employeeDocumentObjectPath,
  resolveEmployeeDocumentUrl,
} from '@/lib/supabase/employeeDocuments';

interface SettingsContextType {
  settings: TenantSettings | null;
  companyName: string | null;
  companyLogo: string | null;
  planTier: string | null;
  loading: boolean;
  isFeatureEnabled: (key: keyof TenantSettings | string) => boolean;
  refreshSettings: () => Promise<void>;
}

const defaultContext: SettingsContextType = {
  settings: null,
  companyName: null,
  companyLogo: null,
  planTier: null,
  loading: true,
  isFeatureEnabled: () => true,
  refreshSettings: async () => {},
};

const CACHE_KEY_PREFIX = 'humai_tenant_ctx_v1:';
// Reuse cached 1-hour signed logo URLs until 5 minutes before expiry
const SIGNED_URL_SAFETY_MARGIN_MS = 5 * 60 * 1000;

/**
 * Non-sensitive tenant-wide metadata cached per user in sessionStorage.
 * Never store personal/HR/financial fields here.
 */
interface CachedTenantContext {
  tenantId: string;
  name: string | null;
  logoPath: string | null;
  signedUrl: string | null;
  signedUrlExpiresAt: number;
  logoUnreadable?: boolean;
  settings: TenantSettings | null;
  planTier: string | null;
  cachedAt: number;
}

function getCacheKey(userId: string): string {
  return `${CACHE_KEY_PREFIX}${userId}`;
}

function readTenantCache(userId: string): CachedTenantContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(getCacheKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedTenantContext;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.tenantId !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeTenantCache(userId: string, entry: CachedTenantContext): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(getCacheKey(userId), JSON.stringify(entry));
  } catch {
    // Ignore storage quota / private-mode errors
  }
}

function clearAllTenantCaches(): void {
  if (typeof window === 'undefined') return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (k && k.startsWith(CACHE_KEY_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => window.sessionStorage.removeItem(k));
  } catch {
    // Ignore storage errors
  }
}

function isLegacyRootLevelLogo(storedLogo: string | null): boolean {
  if (!storedLogo) return false;
  const objectPath = employeeDocumentObjectPath(storedLogo);
  if (!objectPath) return false; // external https:// logo outside bucket
  return !objectPath.includes('/');
}

const SettingsContext = createContext<SettingsContextType>(defaultContext);

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState<TenantSettings | null>(null);
  const [companyName, setCompanyName] = useState<string | null>(null);
  const [companyLogo, setCompanyLogo] = useState<string | null>(null);
  const [planTier, setPlanTier] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const supabase = createClient();
  const activeUserIdRef = useRef<string | null>(null);

  const resetState = useCallback(() => {
    setSettings(null);
    setCompanyName(null);
    setCompanyLogo(null);
    setPlanTier(null);
    setLoading(false);
  }, []);

  const loadForSession = useCallback(
    async (userId: string, options: { bypassCache?: boolean } = {}) => {
      const bypassCache = Boolean(options.bypassCache);
      const cached = !bypassCache ? readTenantCache(userId) : null;
      const nowMs = Date.now();

      // 1. Stale-while-revalidate: hydrate UI immediately from session cache when available
      if (cached) {
        setSettings(cached.settings);
        setCompanyName(cached.name);
        setPlanTier(cached.planTier ?? null);
        const cachedLogoValid =
          !cached.logoUnreadable &&
          Boolean(cached.signedUrl) &&
          (cached.signedUrlExpiresAt === 0 ||
            nowMs < cached.signedUrlExpiresAt - SIGNED_URL_SAFETY_MARGIN_MS);
        setCompanyLogo(cachedLogoValid ? cached.signedUrl : null);
        setLoading(false);
      } else {
        setLoading(true);
      }

      try {
        // Reuse cached tenantId on warm reloads to avoid an extra `users` round-trip
        let tenantId: string | null = cached?.tenantId ?? null;
        if (!tenantId) {
          const { data: profile } = await supabase
            .from('users')
            .select('tenant_id')
            .eq('id', userId)
            .maybeSingle();
          tenantId = profile?.tenant_id ?? null;
        }

        if (!tenantId) {
          resetState();
          return;
        }

        const [settingsRes, tenantRes] = await Promise.all([
          supabase
            .from('tenant_settings')
            .select('*')
            .eq('tenant_id', tenantId)
            .maybeSingle(),
          supabase
            .from('tenants')
            .select('id, name, logo_url, plan_tier')
            .eq('id', tenantId)
            .maybeSingle(),
        ]);

        const freshSettings = (settingsRes.data as TenantSettings | null) ?? cached?.settings ?? null;
        const freshName = tenantRes.data ? tenantRes.data.name || null : cached?.name ?? null;
        const freshPlanTier = tenantRes.data
          ? ((tenantRes.data as { plan_tier?: string | null }).plan_tier ?? null)
          : cached?.planTier ?? null;
        const rawStoredLogo = tenantRes.data ? tenantRes.data.logo_url || null : cached?.logoPath ?? null;
        const normalizedLogoPath = canonicalEmployeeDocumentRef(rawStoredLogo);

        let resolvedLogoUrl: string | null = null;
        let signedUrlExpiresAt = 0;
        let logoUnreadable = false;

        if (!normalizedLogoPath) {
          resolvedLogoUrl = null;
        } else if (isLegacyRootLevelLogo(rawStoredLogo)) {
          // Legacy root-level bucket object (e.g. tenant-<uuid>-<ts>.jpg): unreadable under
          // private folder policies. Fall back silently to HumAiLogo and cache negative result.
          resolvedLogoUrl = null;
          logoUnreadable = true;
        } else {
          const sameLogoAsCache = cached && cached.logoPath === normalizedLogoPath;
          const canReuseCachedNegative = !bypassCache && sameLogoAsCache && cached.logoUnreadable;
          const canReuseCachedSignedUrl =
            !bypassCache &&
            sameLogoAsCache &&
            !cached.logoUnreadable &&
            Boolean(cached.signedUrl) &&
            (cached.signedUrlExpiresAt === 0 ||
              Date.now() < cached.signedUrlExpiresAt - SIGNED_URL_SAFETY_MARGIN_MS);

          if (canReuseCachedNegative) {
            resolvedLogoUrl = null;
            logoUnreadable = true;
          } else if (canReuseCachedSignedUrl && cached) {
            resolvedLogoUrl = cached.signedUrl;
            signedUrlExpiresAt = cached.signedUrlExpiresAt;
          } else {
            const mintedUrl = await resolveEmployeeDocumentUrl(supabase, rawStoredLogo);
            if (mintedUrl) {
              resolvedLogoUrl = mintedUrl;
              const isBucketObject = Boolean(employeeDocumentObjectPath(rawStoredLogo));
              signedUrlExpiresAt = isBucketObject
                ? Date.now() + EMPLOYEE_DOCUMENT_URL_TTL_SECONDS * 1000
                : 0;
            } else {
              resolvedLogoUrl = null;
              logoUnreadable = true;
            }
          }
        }

        if (activeUserIdRef.current !== userId) {
          return;
        }

        setSettings(freshSettings);
        setCompanyName(freshName);
        setCompanyLogo(resolvedLogoUrl);
        setPlanTier(freshPlanTier);

        writeTenantCache(userId, {
          tenantId,
          name: freshName,
          logoPath: normalizedLogoPath,
          signedUrl: resolvedLogoUrl,
          signedUrlExpiresAt,
          logoUnreadable,
          settings: freshSettings,
          planTier: freshPlanTier,
          cachedAt: Date.now(),
        });
      } catch (err) {
        console.error('Failed to load tenant settings in SettingsProvider:', err);
      } finally {
        if (activeUserIdRef.current === userId) {
          setLoading(false);
        }
      }
    },
    [resetState, supabase]
  );

  useEffect(() => {
    let mounted = true;

    const init = async () => {
      // Check local session first: skip ALL network work on public/unauthenticated pages
      // (/login, /forgot-password, /reset-password, /terms, /privacy).
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!mounted) return;

      const userId = session?.user?.id ?? null;
      activeUserIdRef.current = userId;

      if (!userId) {
        clearAllTenantCaches();
        resetState();
        return;
      }

      await loadForSession(userId, { bypassCache: false });
    };

    init();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mounted) return;
      const nextUserId = session?.user?.id ?? null;
      const prevUserId = activeUserIdRef.current;

      if (event === 'SIGNED_OUT' || !nextUserId) {
        activeUserIdRef.current = null;
        clearAllTenantCaches();
        resetState();
        return;
      }

      if (prevUserId && prevUserId !== nextUserId) {
        clearAllTenantCaches();
      }

      activeUserIdRef.current = nextUserId;
      if (event === 'SIGNED_IN' || prevUserId !== nextUserId) {
        void loadForSession(nextUserId, { bypassCache: false });
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [loadForSession, resetState, supabase]);

  const refreshSettings = useCallback(async () => {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const userId = session?.user?.id ?? null;
    activeUserIdRef.current = userId;
    if (!userId) {
      clearAllTenantCaches();
      resetState();
      return;
    }
    await loadForSession(userId, { bypassCache: true });
  }, [loadForSession, resetState, supabase]);

  const isFeatureEnabled = useCallback(
    (key: keyof TenantSettings | string): boolean => {
      if (!settings) return true; // Permissive default until loaded
      const val = (settings as unknown as Record<string, unknown>)[key];
      if (typeof val === 'boolean') {
        return val;
      }
      return true;
    },
    [settings]
  );

  return (
    <SettingsContext.Provider
      value={{
        settings,
        companyName,
        companyLogo,
        planTier,
        loading,
        isFeatureEnabled,
        refreshSettings,
      }}
    >
      {children}
    </SettingsContext.Provider>
  );
}

export function useTenantSettings() {
  return useContext(SettingsContext);
}

export function useFeature(key: keyof TenantSettings | string): boolean {
  const { isFeatureEnabled } = useContext(SettingsContext);
  return isFeatureEnabled(key);
}
