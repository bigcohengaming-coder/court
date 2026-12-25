# Home Champions: a code by email, in place of the Google button

Asked for on 2026-12-25: to sign up and sign in with a message sent to one's Gmail, and not by connecting Google. Changes `2026-12-23-google-design.md`; the rest of it stands. Three users of the family, made with Google, exist and must keep working.

## What people see
1. New user: email address, "לשלוח לי קוד". Next screen: the address, a field for the code, "להמשיך". Then name, username and password, as today.
2. Sign in: username and password as today, or "קוד למייל" in place of the Google button. An address that has a user signs that user in, those made with Google included. An address that has none goes on to make a user, and the screen says so.
3. On the code screen: "לא הגיע? בדקו בספאם", "לשלוח קוד חדש" (with a countdown of 60 seconds), and "כתובת אחרת".
4. The Google button is nowhere.

## Rules
- A code, never a link: a link opens in the browser and not in the installed app.
- The code field takes 6 to 10 digits, ignores spaces, opens the number keypad and offers the code from the message (`autocomplete="one-time-code"`).
- Leaving the app to read the mail and coming back, even when the phone has closed it meanwhile, returns to the code screen with the address. This is kept on this phone only, for an hour, and cleared once used, on "כתובת אחרת" and on signing out. A `?join=CODE` link survives too.
- The server makes an account only for a user whose email Supabase Auth has confirmed, read from `auth.users`, never from the token or from what the user can edit. Anonymous users and `@user.invalid` addresses are refused.
- What is said does not tell whether an address has a user, until the code is entered.
- A plain Hebrew message for: a wrong or old code, too many requests, an address that is not one, no connection, and mail that the server could not send.
- Any address will do, not only Gmail.

## Approach
Supabase's own `signInWithOtp` and `verifyOtp({ type: 'email' })`. Mail goes through Gmail's SMTP server, free, from an address opened for this. The password for it is set in the Supabase dashboard only.

## Release order
Migration 014, then the owner's mail settings in Supabase, then one real code that arrives, and only then the site: without mail nobody can sign up.

## Not in it
Phone numbers. Removing the Google provider from Supabase (it stays as it is, unused). A captcha: Supabase's own limits stand for now.
