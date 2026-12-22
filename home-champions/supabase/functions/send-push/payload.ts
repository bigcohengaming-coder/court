// What the phone shows for a notification, and where a tap on it leads. Imports nothing.

export type Outgoing = { id?: string; kind: string; title: string; body: string; role: string }
/** The tag makes a second sending of one notification replace the first on the phone. */
export type Payload = { title: string; body: string; url: string; tag?: string }

// An approval waiting is a parent's to give, or a child's vote on a family prize.
const tabOf = ({ kind, role }: Outgoing) => {
  if (kind === 'approval') return role === 'parent' ? 'parents' : 'prizes'
  return kind === 'titles' ? 'champions' : 'board'
}

export const toPayload = (n: Outgoing): Payload => ({ title: n.title, body: n.body, url: `/?tab=${tabOf(n)}`, tag: n.id })
