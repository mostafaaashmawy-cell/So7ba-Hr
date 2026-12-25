/**
 * Extract a human-readable message from thrown Errors, Supabase Postgrest
 * errors (plain objects), or unknown values. Supabase `.rpc()` failures are
 * not `instanceof Error`, which previously collapsed to a generic fallback.
 */
export function extractRpcErrorMessage(err: unknown, fallback = 'Action failed'): string {
  if (!err) return fallback;
  if (typeof err === 'string' && err.trim()) return err.trim();
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === 'object') {
    const rec = err as { message?: unknown; error?: unknown; details?: unknown; hint?: unknown };
    for (const key of ['message', 'error', 'details', 'hint'] as const) {
      const value = rec[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return fallback;
}

/**
 * `review_advance` raises bilingual `English / Arabic` messages. Pick the
 * side that matches the current UI language.
 */
export function localizeBilingualRpcError(raw: string, isRtl: boolean): string {
  const text = (raw || '').trim();
  if (!text) return text;
  const separator = ' / ';
  const idx = text.indexOf(separator);
  if (idx === -1) return text;
  const english = text.slice(0, idx).trim();
  const arabic = text.slice(idx + separator.length).trim();
  if (!english || !arabic) return text;
  return isRtl ? arabic : english;
}

export function formatAdvanceReviewError(err: unknown, isRtl: boolean): string {
  const raw = extractRpcErrorMessage(
    err,
    isRtl ? 'تعذر تنفيذ الإجراء.' : 'Action failed'
  );
  return localizeBilingualRpcError(raw, isRtl);
}

export function employeeAdvanceCapMessage(params: {
  isRtl: boolean;
  amount: number;
  remainingAllowed: number;
  maxAllowed: number;
}): string | null {
  const { isRtl, amount, remainingAllowed, maxAllowed } = params;
  if (!(amount > remainingAllowed)) return null;
  return isRtl
    ? `المبلغ المطلوب يتجاوز الرصيد المتبقي المتاح للسلف وهو ${remainingAllowed.toLocaleString()} ج.م (إجمالي الحد: ${maxAllowed.toLocaleString()} ج.م)!`
    : `Amount exceeds remaining available advance of ${remainingAllowed.toLocaleString()} EGP (Total monthly cap: ${maxAllowed.toLocaleString()} EGP)!`;
}
