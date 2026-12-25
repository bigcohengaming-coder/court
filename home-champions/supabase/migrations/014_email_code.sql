-- People sign up and in with a code sent to their email, so an account takes an email that is
-- confirmed, whichever way. Those from Google have one, so the site from before this goes on working.

-- As in 011, but for who may have an account.
--
-- That the email is confirmed is read from auth.users. Only Supabase Auth writes it there, once the
-- code or the provider has shown whose address it is, and always as things stand now. The caller can
-- edit user_metadata, and a token says how things stood when it was issued.
create or replace function public.create_account(p_username text, p_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  chosen_username text;
  chosen_name text;
  kept text;
begin
  -- Two calls of one user wait for each other, so a clash below is always with somebody else.
  perform app.lock_caller();
  if not exists (
    select from auth.users u
    where u.id = auth.uid() and u.email_confirmed_at is not null and not u.is_anonymous
      -- Made by the app before 011, and confirmed with nobody there to read it.
      and u.email like '%_@_%' and u.email not ilike '%@user.invalid') then
    raise exception 'NOT_ALLOWED';
  end if;
  chosen_username := app.clean_username(p_username);
  chosen_name := app.clean_name(p_name);

  insert into public.accounts (user_id, username, name) values (auth.uid(), chosen_username, chosen_name)
  on conflict (user_id) do update set name = excluded.name
  returning username into kept;
  if kept <> chosen_username then
    raise exception 'BAD_STATE';
  end if;
  return jsonb_build_object('ok', true);
exception when unique_violation then
  raise exception 'USERNAME_TAKEN';
end $$;

select app.expose('create_account');
