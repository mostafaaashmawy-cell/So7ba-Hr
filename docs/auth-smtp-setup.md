# HumAi HR — Password Reset & Custom SMTP Setup Checklist (Owner Dashboard Guide)

This document lists the **Supabase Dashboard**, **DNS**, and **environment variable** steps required for the owner to activate transactional password-reset e-mails in production.

> **Security rule:** Never commit SMTP passwords, API keys, or secrets to Git. Store SMTP credentials exclusively inside the Supabase Dashboard.

---

## 1. Application Environment Variable

Ensure the production deployment defines the public origin variable (no secrets):

- **`NEXT_PUBLIC_APP_URL`** — Set to `https://system.humai-hr.com` in production (falls back to `window.location.origin` in local development).

*(Existing public Supabase variables `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` remain unchanged. Never add a service-role key to the web application.)*

---

## 2. Transactional Provider & DNS Records (At Your DNS Provider)

Before enabling custom SMTP in Supabase, verify your sending domain (e.g. `humai-hr.com` or a dedicated mail subdomain) with your transactional e-mail provider (Resend, Postmark, SendGrid, Amazon SES, Brevo, etc.) and publish the provider's DNS records:

1. **SPF** (`TXT` record authorizing the transactional provider).
2. **DKIM** (`TXT` / `CNAME` records signing outbound messages).
3. **DMARC** (`TXT` record at `_dmarc.<domain>`, e.g. `v=DMARC1; p=quarantine; ...`).

Wait until the transactional provider marks the sender domain as **Verified**.

---

## 3. Supabase Dashboard → Authentication → SMTP Settings

Open the Supabase Dashboard for project `uzlzukfrvnwkbvwdcusz`:

1. Go to **Authentication → Emails → SMTP Settings** (or **Project Settings → Authentication → SMTP Settings**).
2. Toggle **Enable Custom SMTP** on.
3. Fill in the fields from your transactional provider (stored **only** in Supabase Dashboard):
   - **Sender email:** e.g. `no-reply@humai-hr.com` (must match the verified domain)
   - **Sender name:** `HumAi HR`
   - **Host:** provider's SMTP hostname
   - **Port:** `587` (STARTTLS) or `465` (TLS), per provider documentation
   - **Username:** provider's SMTP username
   - **Password:** provider's SMTP password / API token
   - **Minimum interval per user:** `60` seconds (recommended)
4. Save changes.

---

## 4. Supabase Dashboard → Authentication → URL Configuration

1. Go to **Authentication → URL Configuration**.
2. Set **Site URL** to:
   ```text
   https://system.humai-hr.com
   ```
3. Under **Redirect URLs**, add:
   - `https://system.humai-hr.com/auth/callback`
   - `https://system.humai-hr.com/auth/callback**` *(if query-string wildcard matching is required by your Supabase tier)*
   - *(Optional, for preview testing only)* your preview deployment callback pattern, or `http://localhost:3000/auth/callback` for local testing.
4. Save changes.

---

## 5. Customize the "Reset Password" Email Template (Arabic + English)

1. Go to **Authentication → Email Templates → Reset Password**.
2. Set a bilingual subject, for example:
   ```text
   إعادة تعيين كلمة المرور في HumAi | Reset your HumAi password
   ```
3. Use a bilingual HTML body and **keep `{{ .ConfirmationURL }}` intact** (Supabase rewrites `{{ .ConfirmationURL }}` to redirect through `/auth/callback?next=/reset-password`):
   ```html
   <div style="font-family: Arial, sans-serif; max-width: 540px; margin: 0 auto; line-height: 1.6; color: #0f172a;">
     <div dir="rtl" style="text-align: right; margin-bottom: 24px;">
       <h2 style="margin-bottom: 8px;">إعادة تعيين كلمة المرور — HumAi HR</h2>
       <p>تلقينا طلباً لإعادة تعيين كلمة المرور الخاصة بحسابك في منصة HumAi.</p>
       <p>
         <a href="{{ .ConfirmationURL }}" style="display: inline-block; padding: 10px 18px; background: #059669; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: bold;">
           تعيين كلمة مرور جديدة
         </a>
       </p>
       <p style="font-size: 12px; color: #64748b;">إذا لم تطلب إعادة تعيين كلمة المرور، يمكنك تجاهل هذه الرسالة بأمان.</p>
     </div>
     <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
     <div dir="ltr" style="text-align: left;">
       <h2 style="margin-bottom: 8px;">Reset Your Password — HumAi HR</h2>
       <p>We received a request to reset the password for your HumAi workspace account.</p>
       <p>
         <a href="{{ .ConfirmationURL }}" style="display: inline-block; padding: 10px 18px; background: #059669; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: bold;">
           Set New Password
         </a>
       </p>
       <p style="font-size: 12px; color: #64748b;">If you did not request this reset, you can safely ignore this email.</p>
     </div>
   </div>
   ```

---

## 6. Rate Limits & Password Security Settings

1. **Authentication → Rate Limits:** Review **Rate limit for sending emails** (ensure it matches your transactional SMTP quota while preventing abuse) and token verification rate limits.
2. **Authentication → Attack Protection / Passwords:** Ensure minimum password length is **8 characters** (matching `admin_provision_employee` and `/reset-password`), and consider enabling **Prevent use of leaked passwords** (HaveIBeenPwned check) if included in your Supabase plan.

---

## 7. End-to-End Verification Procedure (Throwaway Inbox)

1. Provision or use a test employee account backed by a real, deliverable throwaway inbox that you control (never test by spamming real customer addresses).
2. Open `https://system.humai-hr.com/login` → click **Forgot password? / نسيت كلمة المرور؟**.
3. Submit the throwaway email address and confirm:
   - The UI shows the neutral confirmation banner (and shows the **exact same** banner if you submit a non-existent email address).
   - The reset email arrives from your verified custom domain with valid SPF/DKIM pass headers.
4. Click the button in the email → confirm it lands on `/auth/callback` and redirects to `/reset-password`.
5. Try a 7-character password (must be rejected), then submit a new password of `>= 8` characters.
6. Confirm you are signed out, redirected to `/login?reset=1` with the green confirmation banner, and can sign in using the new password (while the old password no longer works).
7. Re-click the used email link once more and confirm `/auth/callback` redirects cleanly to `/forgot-password?error=expired`.

---

## 8. Operational Note on Admin-Provisioned Employees

Employees created by a company Super Admin via Employee Directory provisioning (`admin_provision_employee`) are auto-confirmed in Supabase Auth and **may have placeholder or non-deliverable internal email addresses** (for example `emp1@company.local`).

- Accounts without a real, deliverable mailbox **cannot self-reset via email**.
- For those employees, the company Super Admin must either update the employee's email to a real deliverable work/personal address first, or reset the employee's password directly from the **Employee Directory** admin console.
