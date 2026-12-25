# On the board until it is done — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A task leaves the board only when the child presses "בוצע", and only a task a parent assigned can be handed to a parent for coins.

**Architecture:** The board shows what is taken from the state it already gets. One new migration, 015, changes `request_buyout` alone.

**Tech Stack:** as the repo.

**Spec:** the user, 2026-12-25. Of two readings they chose: "גם אחרי שילד לקח מטלה היא נשארת בלוח לעיני כולם, עם השם שלו. היא נעלמת רק כשהוא מסמן שסיים." And: "את המשימות שמעבירים חזרה להורה, אפשר להעביר רק משימות ששויכו אליך אישית." These replace what docs/superpowers/specs/2026-12-22-home-champions-design.md says on both; correct it there.

## Global Constraints
- Migrations 001-014 are live: never edit. 015 changes no row. No push, nothing against the live project.
- Plain Hebrew that addresses nobody by gender; 44px targets; 320px and 200% text. No AI model names, no family names.
- Everything else goes on as it is: who may take what, coins, approvals, photos, reminders (which count free tasks only).

## Review Focus
- A task sent back by a parent, or taken back from a child, is on the board again.
- Two phones: a task taken a moment ago shows its name, and nobody can press for it.
- A removed child's tasks, and a task whose chore was removed.
- A request to a parent that was already waiting when 015 arrives, for a task the child took: a parent can still accept or refuse it, the child can still cancel it.
- The phone still on the old version after 015: its button gets a plain message, not a stuck screen.

### Task 1
- [ ] The section "פנויות בלוח" becomes "הלוח". First the free tasks with "אני על זה!", as now. Then those taken and not yet done (`claimed`, `buyout_requested`), each with who has it (picture and name; "אצלך" to the child who has it) and no button. A task a parent assigned shows in the same way.
- [ ] It leaves the board on `submitted`. `submitted` and `with_parent` show under "מה קורה בבית" as now; what is on the board is not listed there again.
- [ ] The child who has it goes on seeing it in "המטלות שלי", with the buttons.
- [ ] With taken tasks and no free ones, a quiet line says that none is free. The empty-board screens show only when nothing is there at all.
- [ ] "שההורה יעשה" shows only on a task with `assignedByParent`, and so does the line on missing coins.
- [ ] 015: `request_buyout` as in 004 (or whichever migration defined it last), and `NOT_ALLOWED` when `assigned_by_parent` is false. `cancel_buyout` and the parent's answer are untouched, and a refusal keeps `assigned_by_parent`. The development backend, if it repeats the rule, too.
- [ ] The parents' chore form says by the price that it is for tasks they assign to a child. The first spec and the README, where they say otherwise.
- [ ] Tests first and seen to fail: unit, database, and e2e for each Review Focus line.
- [ ] Full vitest, build, and Playwright in three shards at once.
- [ ] Commit `feat: a task stays on the board until it is done`.
