# A code by email Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** People sign up and sign in with a code sent to their email, and the Google button is gone.

**Architecture:** Two calls in `src/api.ts` over Supabase Auth's OTP; two small screens in place of `WithGoogle`; one migration that loosens who may make an account from "Google confirmed" to "email confirmed".

**Tech Stack:** as the repo: Vite, Preact, supabase-js, Vitest, Playwright, Postgres.

**Spec:** docs/superpowers/specs/2026-12-25-email-code-design.md

## Global Constraints
- Migrations 001-013 are live: never edit them. The new one is `014_email_code.sql`, applies in one transaction, changes no row, and leaves the site that is live now working (it still signs up with Google until the release).
- Every new server function closed to `anon` and `public`, as in the earlier migrations.
- User-visible text in plain Hebrew that addresses nobody by gender; the tone and the components of the screens that exist.
- Touch targets of 44px; 320px wide and 200% text without overflow; focus and announcements as the other forms do.
- No secret in the repo. No model name in code, commits or files.
- No push, and nothing against the live project.

## Review Focus
- The phone kills the app while the person reads the mail: the code screen returns.
- An old code after asking for a new one; the code pasted with spaces; a double tap.
- Someone signed up with another's address and a password, unconfirmed: once the owner of the address enters a code and makes the account, that password must not work.
- A lost answer to `verifyOtp`: the code was used, and the person is told something true and can go on.
- A user made with Google who enters with a code of the same address is the same user, with home and coins.

### Task 1: The code by email

**Files:** Create `supabase/migrations/014_email_code.sql`, `src/email.ts` (if it helps), tests beside those that exist. Modify `src/api.ts`, `src/screens/Enter.tsx`, `src/screens/Welcome.tsx`, `src/errors.ts`, `test/dev-server.ts`, `README.md`. Delete `src/google.ts` and what only it needs, once nothing uses it.

**Interfaces, produced:** in `Api`:
- `sendCode(email: string): Promise<void>`; throws BAD_EMAIL, TOO_MANY, MAIL_DOWN, OFFLINE, SERVER_DOWN
- `enterCode(email: string, code: string): Promise<void>`; throws BAD_CODE, TOO_MANY, OFFLINE, SERVER_DOWN
- `account()` answers for any user with a confirmed email and no longer only Google's; `signInWithGoogle` and `googleReturn` go

- [ ] SQL tests: `create_account` works for a user with a confirmed email with either provider; NOT_ALLOWED for anonymous, unconfirmed, and `@user.invalid`; everything else about it as before. Watch them fail, write 014, watch them pass.
- [ ] Client tests for the two calls and each error (against Supabase Auth's real answers: `otp_expired`, `over_email_send_rate_limit`, `over_request_rate_limit`, `email_address_invalid`, `email_address_not_authorized`, `unexpected_failure` with status 500 on failed mail). RED, then GREEN.
- [ ] The dev server answers the same routes as Supabase Auth (`/auth/v1/otp`, `/auth/v1/verify`) and lets a test read the last code.
- [ ] Playwright: sign up to a home; sign in with a code to a user that exists; wrong code, then right; a new code after the countdown; another address; reload on the code screen; offline; 320px and 200% text. Replace the Google specs, keeping what they checked that still holds.
- [ ] README: sections 1, 3, 5, 6 and the technical one say email and not Google; the mail settings (SMTP, both templates "Confirm sign up" and "Magic link" with `{{ .Token }}` and without a link) are described step by step.
- [ ] Full vitest, build, full Playwright in three shards. One commit: `feat: sign up and in with a code by email`.
