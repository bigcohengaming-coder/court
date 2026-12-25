// Starts one throwaway Postgres for a whole test run, prepared to look like Supabase.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'

const BIN = process.env.PG_BIN ?? '/usr/lib/postgresql/16/bin'
const MIGRATIONS = join(import.meta.dirname, '../supabase/migrations')

const freePort = () => new Promise<number>(resolve => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address() as { port: number }
    s.close(() => resolve(port))
  })
})

// Postgres refuses to run as root, so step down when we are root.
const run = (cmd: string, args: string[]) =>
  process.getuid?.() === 0
    ? execFileSync('runuser', ['-u', 'postgres', '--', join(BIN, cmd), ...args], { stdio: 'pipe', cwd: '/' })
    : execFileSync(join(BIN, cmd), args, { stdio: 'pipe', cwd: '/' })

const STUBS = `
  create role anon; create role authenticated; create role service_role;
  create schema extensions; create extension pgcrypto schema extensions;
  create schema auth;
  -- As much of these two as the app looks at, or relied on before.
  create table auth.users (
    id uuid primary key,
    email text,
    email_confirmed_at timestamptz,
    is_anonymous boolean not null default false
  );
  create table auth.identities (
    provider_id text not null,
    user_id uuid not null references auth.users on delete cascade,
    identity_data jsonb not null,
    provider text not null,
    last_sign_in_at timestamptz,
    created_at timestamptz,
    updated_at timestamptz,
    email text generated always as (lower(identity_data ->> 'email')) stored,
    id uuid primary key default gen_random_uuid(),
    unique (provider_id, provider)
  );
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
  create schema realtime;
  create table realtime.sent (payload jsonb, event text, topic text, private boolean);
  create function realtime.send(payload jsonb, event text, topic text, private boolean default true)
    returns void language sql as $$
      insert into realtime.sent values (payload, event, topic, private);
      -- For test/dev-server.ts, which passes it on to the browsers.
      select pg_notify('realtime', json_build_object('topic', topic, 'event', event)::text);
    $$;
  grant usage on schema public, auth, extensions to anon, authenticated, service_role;
  -- Supabase opens everything created in public by default. Our migrations must close it again.
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`

export async function startCluster() {
  const dir = mkdtempSync(join(tmpdir(), 'hc-pg-'))
  if (process.getuid?.() === 0) execFileSync('chown', ['postgres', dir])
  chmodSync(dir, 0o700)
  const port = await freePort()
  run('initdb', ['-D', dir, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C.UTF-8'])
  run('pg_ctl', ['-D', dir, '-w', '-l', join(dir, 'log'), '-o',
    `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1 -c fsync=off -c max_connections=200`, 'start'])
  const url = `postgres://postgres@127.0.0.1:${port}`
  const stop = () => {
    run('pg_ctl', ['-D', dir, '-m', 'immediate', 'stop'])
    rmSync(dir, { recursive: true, force: true })
  }
  // A broken migration must not leave the server running.
  await prepare(url).catch(e => { stop(); throw e })
  return { url, stop }
}

async function prepare(url: string) {
  const c = new pg.Client(`${url}/postgres`)
  await c.connect()
  await c.query('create database base')
  await c.end()
  const b = new pg.Client(`${url}/base`)
  await b.connect()
  try {
    await b.query(STUBS)
    for (const f of readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort())
      await b.query(readFileSync(join(MIGRATIONS, f), 'utf8')).catch(e => { throw new Error(`${f}: ${e.message} ${e.where ?? ''} @${e.position}`) })
  } finally { await b.end() }
}

export default async function setup() {
  const cluster = await startCluster()
  process.env.HC_PG_URL = cluster.url
  return () => cluster.stop()
}
