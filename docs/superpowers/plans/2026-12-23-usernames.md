# Usernames Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** Everyone signs in with a username and password; the opening parent also confirms an email.

**Architecture:** `public.accounts` maps a unique username to an auth user. An Edge Function `account`, holding the service key, creates member users (random made-up address, already confirmed), signs in by username, and resets passwords. The opening parent signs up through Supabase with their email and claims the username inside `create_household`.

**Tech Stack:** as the app: Postgres RPCs, Deno Edge Function with a pure `handler.ts`, Preact, Vitest, Playwright.

**Spec:** docs/superpowers/specs/2026-12-23-usernames-design.md

## Global Constraints
- Work in `home-champions/`. Never edit migrations 001-009 (live); all SQL goes in `010_usernames.sql`. Never touch the rest of the repo, except docs named by a task.
- COMMIT LOCALLY ONLY. NEVER PUSH: a push deploys the live site. Never contact the live Supabase project.
- Tables closed (`app.close_table`), RPCs opened only through `app.expose` (signed-in users) or to `service_role` alone, the way 006/009 do it. `search_path = ''` everywhere.
- Username: normalized (NFKC, trimmed, lowercased) must match `^[a-z0-9א-ת._-]{2,20}$`. The database is the authority; the client mirrors it.
- Password at least 8 characters. All user-facing text Hebrew, plural or neutral address; RTL; tap targets 44px; no overflow at 320px.
- Never log or return a password, a token (except the session to its owner), or the email behind a username.
- TDD: watch each test fail first. Run the whole vitest suite before finishing a task.

## Review Focus
- A lost answer after an account or a home was created: trying again with the same details must continue, not say "taken".
- A sign-in for an unknown username must be indistinguishable from a wrong password, and count to the limit.
- A parent of one home, a child, or a parent with a locked area must not reset a password; nor can a pending or removed member's be reset.
- Hebrew usernames, uppercase, and surrounding spaces, on create and on sign-in.
- The user signs in on a phone still holding another user's session or push subscription.

### Task 1: Server side

**Files:** Create `supabase/migrations/010_usernames.sql`, `supabase/functions/account/{index,handler}.ts`, `test/sql/usernames.test.ts`, `test/account-handler.test.ts`. Modify `supabase/config.toml` (`[functions.account] verify_jwt = false`), `src/api.ts`, `src/errors.ts`, `test/dev-server.ts`, `test/db.ts`, tests that open or join.

**Interfaces — Produces:**
- `public.accounts(user_id uuid primary key, username text unique, created_at)`; `app.clean_username(text) returns text` (raises `BAD_USERNAME`).
- Service role only: `claim_username(p_user_id uuid, p_username text) returns boolean` (false = taken by another user; true again for the same user); `begin_sign_in(p_username text) returns jsonb` `{allowed, userId|null}`, counting the attempt atomically; `sign_in_ok(p_username text)` clears the count; `begin_create(p_address_hash text) returns boolean`; `username_free(p_username text) returns boolean`.
- Signed in: `create_household(p_name, p_owner_name, p_pin, p_username)` (old signature dropped; raises `USERNAME_TAKEN`; the caller may not be anonymous nor a username-only user); `join_household(p_code, p_name)` (caller must have an `accounts` row, else `NOT_ALLOWED`; a `removed` or `rejected` row of the caller in that same home becomes `pending` again instead of a new row, with coins and history kept); `check_password_reset(p_member_id) returns uuid` (unlocked parent, active member of the same home; returns the auth user id).
- `get_state`: an active parent's `members[]` items carry `username`. The top level carries `username` of the caller (null when none), also when `me` is null.
- Function `account`, POST JSON: `{action:'check',username}`, `{action:'create',username,password}`, `{action:'sign_in',username,password}` → `{access_token, refresh_token}`, `{action:'reset_password',memberId,password}` (caller's bearer token). Failures are HTTP 200 `{error: CODE}` with `BAD_USERNAME | USERNAME_TAKEN | weak_password | invalid_credentials | over_request_rate_limit | NOT_ALLOWED | PARENT_LOCKED`. CORS and OPTIONS handled. If claiming fails after the user was made, the made user is deleted.
- `Api`: `checkUsername(username)`, `createUser(username, password)` (creates and signs in; when the username is taken but the same password signs in, that counts as success), `signIn(login, password)` (an `@` means email, straight to Supabase; otherwise the function, then `setSession`), `resetPassword(memberId, password)`, `signOut()`, and `signUp` unchanged. `signInAnonymously` removed. Until Task 2, screens may call the new API in the smallest way that keeps types and existing e2e sensible.
- The dev server runs the real `handler.ts` with local stand-ins for the admin calls.

- [ ] Write failing SQL tests for every rule above, including two people claiming one username in parallel; run; implement; run.
- [ ] Write failing handler tests for each action, each error, and the clean-up; run; implement; run.
- [ ] Extend the API and dev server, with tests in `test/api.test.ts`; keep `parent_sessions` and push rules intact.
- [ ] Whole vitest suite and `npm run build` pass. Commit `feat: usernames on the server`.

### Task 2: Opening screens

**Files:** Modify `src/screens/Welcome.tsx` (split it if that reads better), `src/screens/Email.tsx`, `src/main.tsx` as needed, `test/e2e/{welcome,confirm,retry,smoke}.spec.ts`, `test/e2e/home.ts`.

- [ ] Failing e2e tests: the spec's five steps; a taken and a bad username shown at the username field; the `?join=` link; opening with email confirmation, then landing in the home with the join code; username taken while the email waited → back at the form with everything typed kept; sign in by Hebrew username, by username in capitals, by email; a second phone sees the same coins; a username-only user with no home gets join and "התנתקות"; lost answers at create, join and open.
- [ ] Implement. The password stays in memory only. Inputs use `autocomplete="username"` / `new-password` / `current-password`. Remove the login-code views and "כניסה להורה שפתח את הבית". Removed members are told to ask for the join code and that their coins are kept.
- [ ] All suites pass; look at screenshots at 320px and 390px. Commit `feat: create a user first`.

### Task 3: Parents' area, clean-up and guide

**Files:** Modify `src/parents/Members.tsx`, `src/parents/Settings.tsx` if it fits better for sign-out, `supabase/migrations/010_usernames.sql` (drop `create_login_code`, `redeem_login_code`, `login_codes`), `test/e2e/{parents,push,retry}.spec.ts`, `test/sql/*` that use login codes, `README.md`, `test/readme.test.ts`.

- [ ] Failing tests: any parent sees usernames and can set a new password for a member, after which the old one fails and the new one works; a child cannot; a locked area asks for the PIN; signing out from the app's settings, with a confirmation, and signing in as someone else on that phone, whose notifications then do not reach the previous user.
- [ ] Implement; owner-only member management stays owner-only. Any parent sees the list with usernames and the reset.
- [ ] README: usernames in place of names and login codes, new phone, forgotten passwords, the `account` function in the server section, anonymous sign-ins no longer needed.
- [ ] All suites pass. Commit `feat: passwords in the parents area`.
