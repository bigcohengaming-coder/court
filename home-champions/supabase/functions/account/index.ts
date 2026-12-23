// Makes users with a username, signs them in and sets new passwords. Called by people who are not
// signed in yet, so verify_jwt is off (supabase/config.toml): the handler asks for a token where
// one is needed, and the database checks it.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { publishableKey, serve, serviceKey } from './handler.ts'

const env = (name: string) => Deno.env.get(name)

/** A client that keeps no session outside itself. Made anew for each use, so that nobody's
 * session is ever there for somebody else's request. */
const clientFor = (key: string, headers: Record<string, string> = {}) => createClient(env('SUPABASE_URL')!, key, {
  global: { headers }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
})

/** Supabase's answer, or its error with the code that it gave. */
function dataOf<A extends { data: unknown; error: { message: string; code?: string } | null }>({ data, error }: A): A['data'] {
  if (error) throw Object.assign(new Error(error.message), { code: error.code })
  return data
}

Deno.serve(request => {
  const secret = serviceKey(env)
  const service = clientFor(secret)
  return serve(request, {
    rpc: async (name, args) => dataOf(await service.rpc(name, args)),
    async rpcAs(token, name, args) {
      const answer = await clientFor(publishableKey(env), { Authorization: `Bearer ${token}` }).rpc(name, args)
      // A token that is not a user's, or no longer.
      if (answer.status === 401) throw new Error('NOT_ALLOWED')
      return dataOf(answer)
    },
    createUser: async (email, password) =>
      dataOf(await service.auth.admin.createUser({ email, password, email_confirm: true })).user!.id,
    deleteUser: async id => dataOf(await service.auth.admin.deleteUser(id)),
    async emailOf(id) {
      const answer = await service.auth.admin.getUserById(id)
      const { error } = answer
      if (error?.code === 'user_not_found' || error?.status === 404) return null
      return dataOf(answer).user?.email ?? null
    },
    signIn: async (email, password) =>
      dataOf(await clientFor(publishableKey(env)).auth.signInWithPassword({ email, password })).session!,
    setPassword: async (id, password) => dataOf(await service.auth.admin.updateUserById(id, { password })),
    now: () => performance.now(),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    log: line => console.error(line)
  }, secret)
})
