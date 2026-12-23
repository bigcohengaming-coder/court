# Home Champions: an account is made with Google, and saved at once

Asked for on 2026-12-23: the user is saved on the phone as soon as it is made; Google verification when an account is made (the family chose the Google button for everyone); no two people with one username. Changes `2026-12-23-usernames-design.md`; the rest of it stands. No homes or accounts exist yet.

## What people see
1. First screen: "יצירת משתמש חדש" and "כבר יש לי משתמש".
2. New user: "להמשיך עם Google" → choose the Google account → back in the app: name (שם, filled in from Google, can be changed), username, password. "ליצור משתמש" saves the user on the server and on the phone.
3. From then on the phone stays signed in, whatever is closed or reloaded: it opens on "שלום <name>!" with "מצטרפים עם קוד" and "פותחים בית חדש", until there is a home.
4. Join: the code only. Open: home name and parents' PIN twice. No email field and no emailed link: Google has confirmed the address.
5. Sign in: username and password, or "להמשיך עם Google". After signing out, the last username on this phone is filled in.
6. Someone who picks a Google account that already has a user is simply signed in.

## Rules
- A username belongs to one user only, enforced by the database. It is taken from the moment the user is made.
- A user can be made only by an account that Google confirmed. The server checks it, not only the screen.
- Setting a new password by a parent, limits, usernames' form, and roles stay as they are.
- A `?join=CODE` link survives the trip to Google.
- Cancelling at Google, or a failure there, comes back to a screen that says so plainly and offers to try again.
- Returning from Google without finishing the form: the next opening goes on from the form.
- iPhone: install first, as today, because the installed app does not share a sign-in with Safari.

## Approach
Supabase's Google provider with a redirect in the same window (PKCE). A popup is unreliable in an installed iPhone app. Google's own script would add a third party to the page.

## Not in it
Usernames without Google. Changing a username.
