# Photo Proof Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** A child can finish a chore with a photo, and a parent sees it before approving.

**Architecture:** The photo is a small JPEG in a closed Postgres table, written with the submission in one transaction and deleted by a trigger as soon as the task stops waiting. No storage bucket, so no second set of permissions. The phone shrinks it on a canvas, which also drops EXIF.

**Tech Stack:** as the app; no new runtime dependency.

**Spec:** docs/superpowers/specs/2026-12-24-photo-proof-design.md

## Global Constraints
- Work in `home-champions/`. Migrations 001-012 are live with a real family's data: never edit them. `013_photos.sql` only adds; no existing row changes value; the site now live must keep working on it.
- COMMIT LOCALLY ONLY, NEVER PUSH: a push deploys the live site. Never contact the live Supabase project.
- Tables closed (RLS on, no grants), functions exposed only through `app.expose`, `search_path = ''`, `app.touch` at the end of each change, lock order as in 003-005.
- A photo never reaches `get_state`, `export_household`, a notification, a log, localStorage, the service worker's cache or another household.
- User-facing text Hebrew, plain, fits girls and boys; names in `<bdi>`; RTL; 44px targets; nothing overflows at 320px or at 200% text; contrast AA; keyboard and screen reader; moving lists guarded (`src/guard.ts`).
- A state cached by the version before must open without an error. First load at most +4 KB gzipped.
- TDD: watch each test fail first.

## Review Focus
- Someone who must not see a photo: a sibling, another home's parent, a parent with the area locked, a pending or removed member, anon.
- Every way a task stops waiting deletes the photo: approve, approve many, reject, the child removed or made a parent, the chore or home deleted. Undoing an approval must not claim a photo.
- Bad input: not a JPEG, too big, empty, malformed base64, null; a huge or sideways photo from a phone; a file that cannot be decoded.
- The connection lost while sending, a double tap, the area locking while the photo is open, another parent approving while it is open.
- The parent asks for a photo after the child took the chore; an old phone that presses "בוצע!" on a chore that needs one.

### Task 1: All of it

**Files:** Create `supabase/migrations/013_photos.sql`, `src/photo.ts`, `src/screens/PhotoSubmit.tsx`, `test/sql/photos.test.ts`, `test/photo.test.ts`, `test/e2e/photo.spec.ts`. Modify `src/screens/Board.tsx`, `src/parents/Approvals.tsx`, `src/parents/Chores.tsx`, `src/types.ts`, `src/errors.ts`, `src/styles.css`, test server and seeds, `README.md`.

**Interfaces — Produces:**
- `chores.needs_photo boolean not null default false`. In `save_chore`'s `p`, `needsPhoto` true/false; absent keeps what it was (the old site sends none); anything else `BAD_INPUT`. In the parents' `chores` in the state: `needsPhoto`. The rule is read from the chore at the time of finishing.
- `public.task_photos (task_id uuid primary key references public.tasks on delete cascade, image bytea not null, created_at timestamptz not null default now())`.
- `submit_with_photo(p_task_id uuid, p_photo text)`: base64 of a JPEG (bytes begin FF D8 FF), at most 400,000 bytes decoded, else `BAD_INPUT`; the length is checked before decoding. Otherwise exactly as `submit_task`, which now refuses with `PHOTO_NEEDED` when the chore asks for one.
- `get_photo(p_task_id uuid) returns text` (base64), for a parent with the area open, of a task of their home that is waiting; otherwise null, or the usual refusals.
- Each task in the state: `hasPhoto`, `needsPhoto` (booleans).
- A trigger that deletes the photo when the status leaves `submitted`; photos older than 14 days go in the cleaning that already runs by cron.
- `src/photo.ts`: `shrink(file: Blob): Promise<string>`: longest side 1280, upright, JPEG, at most 250,000 bytes (lowers quality, then size); throws `AppError('BAD_PHOTO')`: "לא הצלחנו לקרוא את התמונה. נסו לצלם שוב."
- `PHOTO_NEEDED`: "למטלה הזאת צריך לצרף תמונה. אם אין כפתור צילום, צאו מהאפליקציה וחזרו אליה."

- [ ] Failing SQL tests for the interfaces and Review Focus, then 013. Include: the state of 012 with data, then 013, every table unchanged; the photo in no output but `get_photo`.
- [ ] Failing tests for `shrink` and the screens (real JPEGs made in the browser test, one with EXIF orientation and GPS), then the screens as in the spec. The camera is an `<input type="file" accept="image/*" capture="environment">`.
- [ ] README: how it works and what happens to the photos, in the plain style there. Screenshots at 320, 390 and 412 px.
- [ ] Whole vitest, build and Playwright. Commit `feat: finish a chore with a photo`.
