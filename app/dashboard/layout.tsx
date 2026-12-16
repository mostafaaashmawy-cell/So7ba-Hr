import React from 'react';
import { createClient } from '@/lib/supabase/server';
import AppLayout from '@/components/layout/AppLayout';
import SubscriptionStandingBanner from '@/components/layout/SubscriptionStandingBanner';
import { UserProfile } from '@/lib/types/database';

interface StandingMeta {
  subscriptionStatus: string | null;
  subscriptionExpiresAt: string | null;
  planTier: string | null;
  usedSeats: number | null;
  maxSeats: number | null;
}

export default async function DashboardRootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();

  const {
    data: { user: authUser },
  } = await supabase.auth.getUser();

  let userProfile: UserProfile | null = null;
  let adminStanding: StandingMeta | null = null;
  const targetUserId = authUser?.id ?? null;

  if (targetUserId) {
    const { data: profile } = await supabase
      .from('users')
      .select('*')
      .eq('id', targetUserId)
      .maybeSingle();

    if (profile) {
      userProfile = profile as UserProfile;
      if (profile.tenant_id) {
        const { data: tenantData } = await supabase
          .from('tenants')
          .select('name, subscription_status, subscription_expires_at, max_employees')
          .eq('id', profile.tenant_id)
          .maybeSingle();
        if (tenantData?.name) {
          userProfile.tenant_name = tenantData.name;
        }

        // Only tenant super_admins see the subscription standing banner (never regular employees)
        if (userProfile.role === 'super_admin') {
          const { data: rpcStatus, error: rpcError } = await supabase.rpc('tenant_seat_status');
          if (!rpcError && Array.isArray(rpcStatus) && rpcStatus.length > 0) {
            const row = rpcStatus[0] as {
              used?: number;
              max?: number | null;
              plan_tier?: string | null;
              subscription_status?: string | null;
              subscription_expires_at?: string | null;
            };
            adminStanding = {
              subscriptionStatus: row.subscription_status ?? 'active',
              subscriptionExpiresAt: row.subscription_expires_at ?? null,
              planTier: row.plan_tier ?? null,
              usedSeats: typeof row.used === 'number' ? row.used : null,
              maxSeats: typeof row.max === 'number' ? row.max : null,
            };
          } else if (tenantData) {
            adminStanding = {
              subscriptionStatus: tenantData.subscription_status ?? 'active',
              subscriptionExpiresAt: tenantData.subscription_expires_at ?? null,
              planTier: null,
              usedSeats: null,
              maxSeats:
                typeof tenantData.max_employees === 'number' ? tenantData.max_employees : null,
            };
          }
        }
      }
    }
  }

  return (
    <AppLayout user={userProfile}>
      {adminStanding && (
        <SubscriptionStandingBanner
          subscriptionStatus={adminStanding.subscriptionStatus}
          subscriptionExpiresAt={adminStanding.subscriptionExpiresAt}
          planTier={adminStanding.planTier}
          usedSeats={adminStanding.usedSeats}
          maxSeats={adminStanding.maxSeats}
        />
      )}
      {children}
    </AppLayout>
  );
}
