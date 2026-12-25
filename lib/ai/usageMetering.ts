/**
 * STUB ONLY — AI Assistant Usage Metering (PR C3)
 *
 * Non-functional placeholders documenting the contract for future server-side
 * WhatsApp / n8n v2 AI assistant request metering.
 *
 * Design rules (see `docs/ai-usage-metering.md`):
 *   - Counted per company (`tenant_id`) per calendar month in `Africa/Cairo`.
 *   - 1 request = 1 user message answered successfully by the assistant.
 *   - Monthly caps by tier: Starter 30 / Growth 100 / Scale 200 / Business 200+.
 *   - Add-on pack: 1,000 messages = 200 EGP.
 *   - Access restricted to company admins (`super_admin`) and `manager`s only.
 *   - Counter MUST be written server-side by the n8n v2 workflow using server-side
 *     credentials — NEVER directly from the browser.
 *
 * TODO: Wire to a dedicated Postgres table + SECURITY DEFINER / service_role RPC
 * once the owner confirms the open n8n questions in `docs/ai-usage-metering.md`.
 */

import type { PlanTier } from '@/lib/plans';

export interface AiUsageQuota {
  tenantId: string;
  /** Calendar month key in `Africa/Cairo`, formatted `YYYY-MM`. */
  cairoMonth: string;
  planTier: PlanTier | null;
  includedMonthlyCap: number | null;
  addonMessagesRemaining: number;
  usedRequests: number;
  remainingRequests: number | null;
}

export interface RecordAiRequestInput {
  tenantId: string;
  actorUserId: string;
  actorRole: 'super_admin' | 'manager';
  /** Calendar month in `Africa/Cairo` (`YYYY-MM`). */
  cairoMonth: string;
  /** External idempotency key (e.g. WhatsApp message ID) to prevent double-counting retries. */
  externalMessageId: string;
}

export interface RecordAiRequestResult {
  recorded: boolean;
  usedRequests: number;
  remainingRequests: number | null;
}

/**
 * TODO(C3): Implement server-side metering write invoked exclusively by the n8n v2 workflow.
 * Never call from browser/client code.
 */
export async function recordAiRequest(
  _input: RecordAiRequestInput
): Promise<RecordAiRequestResult> {
  void _input;
  throw new Error(
    'Not implemented: recordAiRequest is a non-functional stub (see docs/ai-usage-metering.md).'
  );
}

/**
 * TODO(C3): Implement read-only monthly AI usage lookup for company admins / platform console.
 */
export async function getAiUsage(
  _tenantId: string,
  _cairoMonth?: string
): Promise<AiUsageQuota> {
  void _tenantId;
  void _cairoMonth;
  throw new Error(
    'Not implemented: getAiUsage is a non-functional stub (see docs/ai-usage-metering.md).'
  );
}
