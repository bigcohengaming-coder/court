# Home Champions: usernames and passwords

Approved in conversation on 2026-12-23: a username and password for everyone, and a confirmed email as well for the parent who opens the home. Changes the accounts part of `2026-12-22-home-champions-design.md`; the rest of it stands.

## Why
Each person has their own user and can sign in to it from any phone. Until now members had only a name, remembered by the phone, and needed a login code from the owner to move phones.

## What people see
1. First screen: "יצירת משתמש חדש" and "כבר יש לי משתמש".
2. New user: name (שם), username (שם משתמש), password (at least 8 characters). A taken username is said here.
3. Then a choice: "פותחים בית חדש" or "מצטרפים עם קוד".
   - Join: the join code only. A `?join=CODE` link still fills it in.
   - Open: home name, email, parents' PIN twice. The email is confirmed through the emailed link, as today, before the home opens.
4. Approval by the owner (ילד / ילדה / הורה) is unchanged.
5. Sign in: "שם משתמש או אימייל" and password. The email works for the opening parent only.

## Rules
- Username: 2 to 20 characters of Hebrew letters, English letters, digits, `.`, `_`, `-`. Unique across the whole app. Case and surrounding spaces do not matter.
- The phone stays signed in.
- Login codes go away, in the app and in the database.
- A forgotten password: any parent, with the parents' area unlocked, sets a new one for a member of their home, from "בני הבית". A parent who forgot needs the other parent; if both forgot, through Supabase (README).
- Parents see each member's username in "בני הבית".
- A removed member who joins the same home again and is approved gets back the same member: coins, history. This replaces the login code's second use.
- An answer never reveals the email behind a username, and a wrong username reads the same as a wrong password.
- Anonymous users can no longer open or join a home.

## Approaches
- **Chosen: an Edge Function `account` with the service key** creates member users with a made-up address, already confirmed. Email confirmation stays on for the opening parent. Costs one more server part.
- Made-up addresses through normal sign-up: impossible with email confirmation on.
- Writing to `auth.users` from SQL: depends on Supabase internals.

## Calls made by the builder
- An account is made only at the join or open step, so nothing is left behind by someone who stops midway.
- A username-only user with no home can join one, or sign out. To open a home they create a new user, because opening needs an email account.
- Limits: 10 failed sign-ins per username in 15 minutes; 20 new users per network address in an hour.
