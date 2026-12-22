# Home Champions (אלופי הבית) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Hebrew installable web app where a family shares chores, earns two kinds of coins, buys prizes and competes for weekly titles.

**Architecture:** All rules live in Postgres functions on Supabase. The client never touches tables: it reads one snapshot with `get_state()` and writes through RPCs. A contentless "changed" broadcast makes phones refetch, with 30-second polling while visible as fallback. Notifications go through an outbox table drained by one Edge Function.

**Tech Stack:** Vite, TypeScript, Preact, `@supabase/supabase-js` 2, Vitest, Playwright (preinstalled), Postgres 16 locally, Supabase (Postgres, Auth, Realtime, Edge Functions, pg_cron, pg_net), `web-push`.

**Spec:** `docs/superpowers/specs/2026-12-22-home-champions-design.md`

## Global Constraints

- All code lives in `home-champions/`. Do not modify the existing court app or the root `render.yaml`.
- UI is Hebrew only, `lang="he" dir="rtl"`. Wrap user-entered names in `<bdi>`.
- Time zone for weeks and reminders is `Asia/Jerusalem`. The week starts Sunday.
- iPhone support floor is iOS 16.4.
- Every coin movement is an insert into `ledger`. A balance is always `sum(amount)`.
- Every RPC is `security definer`, sets `search_path = ''`, derives the caller from `auth.uid()`, and is executable only by `authenticated`. Tables have RLS on, no policies and no grants.
- Errors are raised with a stable code as the message (`NOT_ALLOWED`, `NOT_ENOUGH_COINS`, `TASK_TAKEN`, `PARENT_LOCKED`, `BAD_STATE`, `BAD_INPUT`). The client maps codes to Hebrew.
- Functions that count failed attempts return `{ok:false, reason}` instead of raising, because raising would roll the counter back.
- No secrets in the repository. Only the Supabase URL and publishable key reach the client.

## Review Focus

1. A child is removed while a family prize awaits votes: the remaining children's votes decide, and the proposal does not hang (Task 5).
2. A parent edits a chore's coins while a child is doing it: the child gets the values shown when the task was created (Task 3).
3. The scheduler missed its slot or ran twice, including across a clock change: each reminder and title is produced exactly once (Task 6).
4. The iPhone user opens the link in the browser rather than the installed app: they are told to install before joining (Task 8).
5. A tap while offline: a clear Hebrew message, no fake success, and the last known state stays visible (Task 8).

## Files

```
home-champions/
  package.json, vite.config.ts, tsconfig.json, index.html, render.yaml, README.md
  supabase/migrations/001_members.sql … 006_notifications.sql
  supabase/functions/send-push/index.ts, payload.ts
  test/db.ts            throwaway Postgres, Supabase stubs, asUser()
  test/dev-server.ts    HTTP bridge from rpc(name,args) to local Postgres
  test/sql/*.test.ts    rules
  test/e2e/*.spec.ts    screens
  src/main.tsx, state.ts, api.ts, errors.ts, types.ts, styles.css
  src/screens/{Welcome,Board,Prizes,Champions,Parents}.tsx
  src/parents/{Approvals,Chores,PrizeAdmin,Members,Settings}.tsx
  src/push.ts, public/sw.js, public/manifest.webmanifest, public/icons/
```

## Shared data model

| Table | Columns that matter |
|---|---|
| `households` | `id, name, join_code, owner_member_id, pin_hash, pin_failures, pin_blocked_until, sync_key uuid, remind_open_at time '16:00', remind_mine_at time '18:00'` |
| `members` | `id, household_id, user_id, name, role ('child','parent',null), status ('pending','active','rejected','removed')` |
| `parent_sessions` | `user_id, expires_at` |
| `login_codes` | `code_hash, member_id, expires_at, used_at` |
| `code_attempts` | `user_id, at` |
| `chores` | `id, household_id, name, icon, category, personal_value, group_value, buyout_price, recurrence ('once','daily','weekdays'), weekdays int[] (0=Sunday), archived` |
| `tasks` | `id, household_id, chore_id, name, icon, category, personal_value, group_value, buyout_price, status, assignee_id, assigned_by_parent, submitted_at, note, created_on date` |
| `ledger` | `id, household_id, wallet ('personal','group'), member_id, amount, kind ('earn','undo','purchase','refund','buyout'), task_id, purchase_id, week_start date, created_at` |
| `prizes` | `id, household_id, name, icon, kind ('personal','family'), price, archived` |
| `purchases` | `id, prize_id, name, kind, price, requested_by, status ('proposed','to_give','given','cancelled')` |
| `purchase_votes` | `purchase_id, member_id` (unique pair) |
| `titles` | `household_id, week_start, category (null = most tasks), member_id` |
| `push_subscriptions` | `member_id, endpoint unique, p256dh, auth` |
| `notifications` | `id, member_id, kind, title, body, dedupe_key unique null, sent_at, attempts` |

Task statuses: `open, claimed, submitted, buyout_requested, with_parent, done, cancelled`.

---

### Task 1: Project, database harness, households and members

**Files:** Create `package.json`, `tsconfig.json`, `vite.config.ts`, `test/db.ts`, `supabase/migrations/001_members.sql`, `test/sql/members.test.ts`

**Interfaces — Produces:**
- `test/db.ts`: `freshDb(): Promise<Db>`; `db.asUser(userId).rpc(name, args): Promise<any>`; `db.sql(text, params)`; `db.close()`. Uses `/usr/lib/postgresql/16/bin` as the `postgres` user on a temporary data directory, and stubs roles `anon`/`authenticated`, `auth.users`, `auth.uid()` (reads `request.jwt.claims`), schema `extensions` with pgcrypto, and `realtime.send(jsonb,text,text,boolean)`.
- `create_household(p_name, p_owner_name, p_pin) → {household_id, join_code}`; `join_household(p_code, p_name) → {ok, reason?}`; `decide_member(p_member_id, p_approve bool, p_role)`; `remove_member(p_member_id)`; `set_member_role(p_member_id, p_role)`; `rotate_join_code() → text`; `create_login_code(p_member_id) → text`; `redeem_login_code(p_code) → {ok, reason?}`; `get_state() → jsonb`.
- Internal: `me() → members`, `require_owner()`, `touch(household_id)` which calls `realtime.send('{}','changed','house:'||sync_key,false)`.
- `get_state()` for a pending or rejected member returns only `{me:{status}}`; with no member it returns `{me:null}`.

- [ ] **Step 1: Write failing tests**
  - `creates a household`: join code matches `/^[A-HJ-NP-Z2-9]{8}$/`; the creator is an active parent and owner.
  - `pending member sees nothing`: `get_state()` deep-equals `{me:{status:'pending'}}`.
  - `only the owner decides`: a second parent calling `decide_member` rejects with `NOT_ALLOWED`; the owner approving as `child` makes the member active.
  - `bad join codes are limited`: ten wrong codes in an hour return `reason:'BAD_CODE'`; the eleventh try, even with the right code, returns `reason:'TOO_MANY'`.
  - `login code moves a member to a new user`: valid once, for one hour; a second use returns `BAD_CODE`; the old user's `get_state()` returns `{me:null}`.
  - `households are isolated`: the owner of A calling `remove_member` on B's member rejects with `NOT_ALLOWED`.
  - `tables are closed`: role `authenticated` running `select * from public.members` gets permission denied.
  - `owner cannot be removed or demoted`: `NOT_ALLOWED`.
- [ ] **Step 2:** `cd home-champions && npm install && npx vitest run test/sql/members.test.ts` — Expected: FAIL, functions missing.
- [ ] **Step 3:** Implement the migration. Hash codes and PIN with `extensions.crypt`/`gen_salt('bf')`; generate codes from `extensions.gen_random_bytes`. PIN must match `^[0-9]{4,6}$`; names are trimmed, 1–30 characters; otherwise `BAD_INPUT`.
- [ ] **Step 4:** Re-run — Expected: PASS.
- [ ] **Step 5:** Commit `feat: households, members and join approval`.

### Task 2: Parent area lock

**Files:** Create `supabase/migrations/002_parent_lock.sql`, `test/sql/parent-lock.test.ts`

**Interfaces — Produces:** `parent_unlock(p_pin) → {ok, reason?}`; `parent_lock()`; `change_pin(p_new_pin)`; `update_settings(p_name, p_remind_open_at, p_remind_mine_at)`; internal `require_parent() → members`, which raises `PARENT_LOCKED` when there is no live session and otherwise extends it to now + 10 minutes. The owner functions from Task 1 now call `require_parent()` too.

- [ ] **Step 1: Write failing tests**
  - `unlocks for ten minutes of inactivity`: after setting `expires_at` to the past, `update_settings` rejects with `PARENT_LOCKED`.
  - `five wrong PINs block for five minutes`: the sixth call with the correct PIN returns `reason:'BLOCKED'`; after moving `pin_blocked_until` to the past it succeeds.
  - `a child with the right PIN is refused`: rejects with `NOT_ALLOWED`.
  - `a demoted parent loses access at once`.
- [ ] **Step 2:** Run — Expected: FAIL. **Step 3:** Implement. **Step 4:** Run all SQL tests — Expected: PASS.
- [ ] **Step 5:** Commit `feat: parent area lock`.

### Task 3: Chores, tasks and coins

**Files:** Create `supabase/migrations/003_tasks.sql`, `test/sql/tasks.test.ts`

**Interfaces — Produces:** parent RPCs `save_chore(p jsonb) → id`, `archive_chore(p_id)`, `assign_task(p_task_id, p_member_id)`, `approve_task(p_task_id)`, `reject_task(p_task_id, p_note)`, `undo_approval(p_task_id)`; child RPCs `claim_task(p_task_id)`, `release_task(p_task_id)`, `submit_task(p_task_id)`; internal `spawn_tasks(household_id, on_date date)`, `week_of(timestamptz) → date`, `balance(household_id, wallet, member_id) → int`. `get_state()` gains `tasks`, `chores`, `balances {personal: {memberId: n}, group: n}`.

- [ ] **Step 1: Write failing tests**
  - `two children claim at once`: `Promise.allSettled` over two connections gives one success and one `TASK_TAKEN`.
  - `coins arrive only on approval`: a chore worth 10 and 5; balances are 0 and 0 after submit, 10 and 5 after approval.
  - `double approval pays once`: two parallel `approve_task` calls; one rejects with `BAD_STATE`; two ledger rows exist.
  - `reject returns it to the child`: status `claimed`, note kept, balances 0.
  - `undo removes both coins and may go negative`: earn 10, spend 10 through a direct ledger insert, undo; personal balance is −10 and the task is `claimed`.
  - `assigned tasks cannot be released`: `NOT_ALLOWED`; a self-claimed one returns to `open`.
  - `a parent cannot claim`, and `a child cannot approve`: `NOT_ALLOWED`.
  - `editing a chore does not change a live task`: the task still pays 10 after the chore becomes 3.
  - `recurring chores do not pile up`: spawning on two days while the first is unfinished leaves one live task; `weekdays:[0,3]` spawns only on Sunday and Wednesday.
  - `removing a child reopens their unfinished tasks`; ledger rows stay.
- [ ] **Step 2:** Run — Expected: FAIL.
- [ ] **Step 3:** Implement. Lock the task row with `for update` before checking status. `save_chore` spawns today's task immediately when due. `buyout_price` defaults to `greatest(1, personal_value*2)`; values are integers 0–10000. A finished `once` chore is archived.
- [ ] **Step 4:** Run all SQL tests — Expected: PASS. **Step 5:** Commit `feat: chores, tasks and coin ledger`.

### Task 4: Paying a parent to do a task

**Files:** Create `supabase/migrations/004_buyout.sql`, `test/sql/buyout.test.ts`

**Interfaces — Produces:** `request_buyout(p_task_id)`, `cancel_buyout(p_task_id)` (child); `decide_buyout(p_task_id, p_accept bool)`, `finish_parent_task(p_task_id)` (parent).

- [ ] **Step 1: Write failing tests**
  - `coins leave only when a parent accepts`: price 20, balance 45; 45 after the request, 25 after acceptance, status `with_parent`.
  - `decline keeps the task with the child`: status `claimed`, balance 45.
  - `not enough coins`: rejects with `NOT_ENOUGH_COINS` on request, and again on acceptance when the coins were spent in between.
  - `no coins for a parent-done task`: `finish_parent_task` gives `done` with no `earn` rows.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement; every spend first locks the member row, `for update`. **Step 4:** Run all — PASS. **Step 5:** Commit `feat: pay a parent to do a task`.

### Task 5: Prizes

**Files:** Create `supabase/migrations/005_prizes.sql`, `test/sql/prizes.test.ts`

**Interfaces — Produces:** `save_prize(p jsonb) → id`, `archive_prize(p_id)`, `mark_given(p_purchase_id)`, `cancel_purchase(p_purchase_id)` (parent); `buy_prize(p_prize_id)`, `propose_prize(p_prize_id)`, `vote_prize(p_purchase_id, p_yes bool)` (child); internal `settle_proposal(purchase_id)`, also called by `remove_member`. `get_state()` gains `prizes` and `purchases` with `votes: memberId[]`.

- [ ] **Step 1: Write failing tests**
  - `personal purchase deducts at once`, and `two parallel purchases cannot overspend`: balance 10, two purchases of 10, one rejects with `NOT_ENOUGH_COINS`.
  - `family prize needs every child`: with 3 children, two yes votes leave the pot untouched and the third deducts once; status `to_give`; personal balances are unchanged.
  - `one no cancels`.
  - `pot emptied before the last vote`: status `cancelled`, nothing deducted, every child is notified (assert once Task 6 adds the outbox).
  - `removing the last undecided child settles the proposal`.
  - `a child approved mid-vote must also vote`.
  - `cancel refunds the wallet that paid`; `mark_given` afterwards rejects with `BAD_STATE`.
  - `one open proposal per prize`: the second rejects with `BAD_STATE`.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement; lock the household row for pot spending. **Step 4:** Run all — PASS. **Step 5:** Commit `feat: personal and family prizes`.

### Task 6: Rankings, titles, reminders and push

**Files:** Create `supabase/migrations/006_notifications.sql`, `supabase/functions/send-push/{index.ts,payload.ts}`, `test/sql/schedule.test.ts`, `test/payload.test.ts`

**Interfaces — Produces:** `run_schedule(p_now timestamptz default now())` (service role only); `save_push_subscription(p jsonb)`; `delete_push_subscription(p_endpoint)`; internal `notify(member_ids uuid[], kind, title, body, dedupe_key)`; `take_notifications(p_limit int)`/`finish_notification(p_id, p_ok bool)` (service role). `get_state()` gains `rankings {week: [{memberId, coins}], total: […]}` and `titles` for the latest announced week. `payload.ts`: `toPayload(n) → {title, body, url}`.

- [ ] **Step 1: Write failing tests**
  - `spending does not lower rank`: earn 30, buy for 20 and pay a buyout; both rankings show 30.
  - `parents are not ranked`.
  - `week boundary is Israeli`: a task submitted Saturday 23:30 in Jerusalem and approved on Sunday counts for the closing week; submitted Sunday 00:10 counts for the new one.
  - `approval after the announcement counts for the new week`.
  - `titles`: most completed tasks wins `category null`; each category has its winner; a tie stores both; no completed tasks stores none. Announced at the first run at or after Sunday 19:00.
  - `running twice, or late, produces each item once`: run at 18:05, 18:05 and 18:20; one unfinished-task reminder. Skip Sunday entirely and run Monday; titles appear once.
  - `clock change`: on 2027-03-26 and 2027-10-31 the 18:00 reminder is created exactly once.
  - `open-task reminder only when something is open`.
  - `who is told`: submitted task, personal purchase and buyout request → all parents; family proposal → the other children; join request → owner only; approval → that child; titles → everyone.
  - `failed sends stop after 5 attempts`.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement. `run_schedule` also calls `spawn_tasks` for today. Dedupe keys look like `mine:<member>:<date>`. The Edge Function checks a shared secret header, sends with `npm:web-push`, and deletes subscriptions on 404 or 410. Put the `cron.schedule` calls (every 5 minutes for the schedule, every minute for sending) in `supabase/cron.sql`, separate from migrations, since local Postgres lacks pg_cron.
- [ ] **Step 4:** Run all — PASS. **Step 5:** Commit `feat: rankings, titles and notifications`.

### Task 7: Client foundation

**Files:** Create `index.html`, `src/{main.tsx,state.ts,api.ts,errors.ts,types.ts,styles.css}`, `test/dev-server.ts`, `test/errors.test.ts`

**Interfaces — Produces:** `api.rpc<T>(name, args?): Promise<T>`, throwing `AppError {code}`; `api.signInAnonymously()`, `api.signUp(email, password)`, `api.signIn(email, password)`, `api.onChanged(syncKey, cb)`; `useAppState() → {state, stale, refresh, act}`, where `act(name, args)` runs an RPC, refreshes, and shows a toast on error; `messageFor(code): string`. When `VITE_DEV_API` is set, `api` talks to `test/dev-server.ts` instead of Supabase.

- [ ] **Step 1:** Failing tests: `messageFor` returns Hebrew for every code in Global Constraints plus `OFFLINE`, and a general Hebrew message for unknown codes; `act` ignores a second identical call while the first is running.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. Cache the last state in `localStorage` for the stale view. **Step 4:** Run, then `npm run build` — both PASS. **Step 5:** Commit `feat: client foundation`.

### Task 8: Welcome, installing and joining

**Files:** Create `src/screens/Welcome.tsx`, `public/manifest.webmanifest`, `public/icons/`, `public/sw.js`, `test/e2e/welcome.spec.ts`

- [ ] **Step 1: Write failing Playwright tests** (iPhone and Pixel profiles)
  - `opening a home shows the join code`, with a share button.
  - `joining waits for approval`: the second context shows "ממתין לאישור"; after the owner approves, it shows the board with no manual reload.
  - `iPhone browser is asked to install first`: join and open are hidden behind the instructions until `display-mode: standalone` (emulated).
  - `offline tap`: with `context.setOffline(true)`, a claim shows "אין חיבור לאינטרנט. נסו שוב.", the task stays unclaimed, and the board remains visible.
  - `login code moves to a new phone`.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. The service worker caches the app shell only, never API responses. **Step 4:** Run — PASS. **Step 5:** Commit `feat: welcome, install and join`.

### Task 9: Children's screens

**Files:** Create `src/screens/{Board,Prizes,Champions}.tsx`, `test/e2e/child.spec.ts`

- [ ] **Step 1: Write failing tests**
  - `take, finish and get paid`: claim → "בוצע" → parent approves → 🪙 and 💎 update on the child's screen within 5 seconds.
  - `a claimed task disappears from the other child's open list`.
  - `buyout button shows the price and asks for confirmation`.
  - `prizes`: an unaffordable prize is disabled and says how many coins are missing; a family proposal shows who has approved.
  - `champions`: week and all-time tabs, and titles.
  - `nothing overflows at 320px`, and tap targets are at least 44px.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement the spec's board sketch, with a short coin animation that respects `prefers-reduced-motion`. **Step 4:** Run — PASS; review screenshots. **Step 5:** Commit `feat: board, prizes and champions`.

### Task 10: Parents' area

**Files:** Create `src/screens/Parents.tsx`, `src/parents/{Approvals,Chores,PrizeAdmin,Members,Settings}.tsx`, `test/e2e/parents.spec.ts`; add RPC `export_household() → jsonb` in `supabase/migrations/007_export.sql`

- [ ] **Step 1: Write failing tests**
  - `PIN opens the area and it locks again`; a child has no "הורים" tab.
  - `approvals gathers tasks, buyouts and prizes to give in one list`, each handled in one tap.
  - `add and edit a chore` and `add and edit a prize`; buyout price prefills at double until it is edited.
  - `only the owner sees member management`.
  - `settings`: reminder times, PIN change, code rotation, and a backup download that parses as JSON with chores, prizes, tasks and ledger, and contains no `pin_hash`.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** Run all suites — PASS. **Step 5:** Commit `feat: parents area and backup`.

### Task 11: Notifications on phones, and deployment

**Files:** Create `src/push.ts`, `render.yaml` (static site, `rootDir: home-champions`), `README.md` (Hebrew setup guide), `test/e2e/push.spec.ts`; modify `public/sw.js`

- [ ] **Step 1:** Failing tests: permission is requested only after a tap on "הפעלת התראות"; a denied permission shows how to enable it and does not block the app; clicking a notification opens the right tab.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** Run everything — PASS.
- [ ] **Step 5:** Write the README: create the Supabase project, enable anonymous sign-ins, turn off email confirmation, apply migrations and `cron.sql`, set the function secrets, deploy the static site from `home-champions/render.yaml`. Values are entered by the family in the dashboards, never in chat.
- [ ] **Step 6:** Deploy with the family, then walk the spec's six acceptance checks on real phones. Record which passed; the push check needs at least one iPhone and one Android.
- [ ] **Step 7:** Commit `feat: push notifications and deployment guide`.
