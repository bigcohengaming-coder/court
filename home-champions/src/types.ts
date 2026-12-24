// The shape of get_state(), and app.state_extra, in migration 013.

export type Role = 'child' | 'parent'
export type Gender = 'male' | 'female'
export type MemberStatus = 'pending' | 'active' | 'rejected' | 'removed'

export type Me = {
  id: string; name: string; role: Role; status: 'active'; isOwner: boolean
  /** When the parent area locks again; null while locked. */
  parentUntil: string | null
  /** The same as time left, by the server's clock; null while locked. */
  parentSecondsLeft: number | null
  /** When this phone received that, by its own clock. Added by the store. */
  receivedAt?: number
}

export type Household = {
  id: string; name: string; syncKey: string
  /** HH:MM, Israel time. */
  remindOpenAt: string; remindMineAt: string
  /** Sent to the owner only. */
  joinCode?: string
}

/** Active members; the owner also gets the pending ones, who have no role yet, and the removed. */
export type Member = {
  id: string; name: string; role: Role | null; status: MemberStatus; isOwner: boolean
  /** A child's; null for a parent. */
  gender: Gender | null
  /** One of AVATARS (src/progress.ts), null until one is picked. Missing in a state cached before
   * there were avatars. */
  avatar?: string | null
  /** Sent to parents only. */
  username?: string | null
}

export type TaskStatus = 'open' | 'claimed' | 'submitted' | 'buyout_requested' | 'with_parent' | 'done' | 'cancelled'

export type Task = {
  id: string; choreId: string; name: string; icon: string; category: string
  personalValue: number; groupValue: number; buyoutPrice: number
  status: TaskStatus; assigneeId: string | null; assignedByParent: boolean
  /** Why a parent sent it back. */
  note: string | null
  submittedAt: string | null
  /** Whether it takes a photo to finish it, and whether one waits with it. Missing in a state cached
   * before there were photos. */
  needsPhoto?: boolean; hasPhoto?: boolean
}

export type PrizeKind = 'personal' | 'family'
export type Prize = { id: string; name: string; icon: string; kind: PrizeKind; price: number }

export type Purchase = {
  id: string; prizeId: string; name: string; icon: string; kind: PrizeKind; price: number
  requestedBy: string; status: 'proposed' | 'to_give' | 'given' | 'cancelled'; createdAt: string
  /** Ids of the members who said yes. */
  votes: string[]
}

export type Rank = { memberId: string; coins: number }

export type Titles = {
  weekStart: string
  /** A null category is the title for the most tasks of any kind. */
  items: { category: string | null; memberId: string; gender: Gender | null }[]
}

/** Of a child, from approved tasks that they did themselves. */
export type Stats = {
  done: number
  /** Tasks counted for this week, as in the week's ranking. */
  doneWeek: number
  /** Days in a row, as things stand today. */
  streak: number
  bestStreak: number
  /** How many kinds of chores. */
  categories: number
  /** Different weeks with a title, of any kind. */
  titles: number
}

export type Chore = {
  id: string; name: string; icon: string; category: string
  personalValue: number; groupValue: number; buyoutPrice: number
  recurrence: 'once' | 'daily' | 'weekdays'
  /** 0 is Sunday. */
  weekdays: number[]
  /** Missing in a state cached before there were photos. */
  needsPhoto?: boolean
}

/** The account of whoever is signed in, null before it is made. Missing when signed out, and in a
 * state cached before there were such. */
type Own = { username?: string | null; name?: string | null }

export type ActiveState = Own & {
  me: Me
  household: Household
  members: Member[]
  tasks: Task[]
  balances: { personal: Record<string, number>; group: number }
  prizes: Prize[]
  purchases: Purchase[]
  rankings: { week: Rank[]; total: Rank[] }
  titles: Titles | null
  /** What phones subscribe to notifications with; null until the sender's first run. Missing in a
   * state cached before there were notifications. */
  vapidPublicKey?: string | null
  /** Of the active children, by member id. Missing in a state cached before there were statistics. */
  stats?: Record<string, Stats>
  /** Sent to children only: the personal prize they save for, while there is such a prize. Missing
   * also in a state cached before there were goals. */
  goalPrizeId?: string | null
  /** Sent to parents only. */
  chores?: Chore[]
}

/** For someone with no home, or not (or no longer) let into one. */
export type OutsideState = Own & { me: null | { status: Exclude<MemberStatus, 'active'> } }

export type State = ActiveState | OutsideState

export const isActive = (s: State): s is ActiveState => s.me?.status === 'active'

/** BUSY: an identical call was still running, so this one was dropped.
 * `seen`: the state was loaded after the failure, so what shows is what the call did, if anything. */
export type ActResult = { ok: true; value: unknown } | { ok: false; code: string; seen?: boolean }
/** quiet: no toast on failure, or on those it picks, for a form that says what went wrong itself. */
export type Act = (name: string, args?: Record<string, unknown>, opts?: { quiet?: boolean | ((code: string) => boolean) }) => Promise<ActResult>
