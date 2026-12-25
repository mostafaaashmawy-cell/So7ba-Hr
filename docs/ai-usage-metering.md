# HumAi HR — AI Assistant Usage Metering (Design & Stub Specification)

> **Status:** Stub only (`lib/ai/usageMetering.ts`). No database table, no SQL migration, no HTTP API route, and no runtime wiring exist in PR C.

---

## 1. Published Product & Billing Rules

| Tier | Included Monthly AI Requests (Per Company) | Eligible Roles | Add-On Pack |
| :--- | :--- | :--- | :--- |
| **Starter** | 30 requests / month | `super_admin` & `manager` only | +1,000 messages = 200 EGP |
| **Growth** | 100 requests / month | `super_admin` & `manager` only | +1,000 messages = 200 EGP |
| **Scale** | 200 requests / month | `super_admin` & `manager` only | +1,000 messages = 200 EGP |
| **Business** | 200+ requests / month (custom) | `super_admin` & `manager` only | Custom / +1,000 = 200 EGP |

### Counting Semantics
- **Unit:** 1 request = 1 inbound WhatsApp user message that is **answered successfully** by the AI assistant (failed LLM/tool calls or unauthorized sender rejections do not consume quota).
- **Aggregation scope:** Per company (`tenant_id`), NOT per individual user.
- **Monthly reset boundary:** Calendar month in **`Africa/Cairo`** (`YYYY-MM`, resetting at `00:00:00 Africa/Cairo` on the 1st of each month).
- **Idempotency:** Each increment must be keyed by the upstream WhatsApp `message_id` so webhook retries never double-charge a tenant.
- **Role enforcement:** Only verified company `super_admin` and `manager` actors (resolved via `wa_resolve_actor`) may invoke the assistant. Regular `employee` senders are rejected before spending quota.

---

## 2. Trust Boundary & n8n v2 Architecture

The **n8n v2 WhatsApp workflow** is now connected and executes server-side with server-side credentials, calling existing `SECURITY DEFINER` RPCs (`wa_resolve_actor`, `get_employee_info`, `get_attendance_summary`, `get_leaves_summary`, `add_financial_adjustment`).

Because the browser/client must **never** be trusted to report or decrement AI usage:

1. **Write path (n8n v2 server-side only):**
   - Step 1: n8n resolves the WhatsApp phone number via `wa_resolve_actor` → obtains `tenant_id`, `user_id`, and `role`.
   - Step 2: n8n checks monthly quota via a server-side `service_role`-only RPC (e.g., `check_ai_quota(p_tenant_id)`) **before** invoking the LLM.
   - Step 3: After the assistant sends a successful WhatsApp reply, n8n increments the company's counter via a server-side `service_role`-only RPC (e.g., `record_ai_usage(p_tenant_id, p_user_id, p_message_id)`).
   - `anon` and `authenticated` roles must have **zero `INSERT`/`UPDATE`/`DELETE`** permissions on any future `ai_usage_monthly` / `ai_usage_events` table.
2. **Read path (Web App UI):**
   - A future `STABLE SECURITY DEFINER` RPC (e.g. `tenant_ai_usage_status()`, `EXECUTE` granted to `authenticated` only) will expose the current tenant's `used / cap + addon_remaining` strictly to the caller's own `auth_tenant_id()` so company admins can monitor usage in Settings without touching raw event rows.

---

## 3. Open Questions for the Owner (Before Implementing the Real Migration)

Before creating the metering table and wiring n8n v2, please confirm:

1. **Supabase credential used by n8n v2:** Does the connected n8n v2 workflow authenticate to Supabase using the **`service_role` key** (recommended for server-side workflows) or a dedicated Postgres role / JWT?
2. **Usage of the 6 revoked RPCs:** Beyond `wa_resolve_actor`, `get_employee_info`, `get_attendance_summary`, `get_leaves_summary`, and `add_financial_adjustment`, does n8n v2 (or any other automation) call any of `request_salary_advance`, `check_in_with_geofence`, `approve_shift_swap`, `get_platform_metrics`, or `generate_client_invitation`?
3. **Behavior at 100% cap:** When a company hits its monthly AI limit (e.g., 30/30 on Starter), should n8n:
   - **(a) Hard-stop** with a bilingual WhatsApp message offering the 1,000-message (200 EGP) add-on pack, or
   - **(b) Soft-warn** for a small buffer (e.g., +5 grace messages) before pausing?
4. **Add-on pack expiry:** Do purchased 1,000-message add-on packs roll over across calendar months until depleted, or expire at the end of the company's subscription term?
5. **Legacy tenants (`plan_tier IS NULL`):** What monthly AI request allowance should apply to legacy tenants (e.g. `صحبة وعيلة`, `Ashmawy Org`) until a `plan_tier` is assigned from the platform console?
