import { useState } from 'preact/hooks'
import { badgesOf, kindColor, type Badge } from '../progress'
import type { Act, ActiveState, Rank, Titles } from '../types'
import { Button, Coins, Name, Section } from '../ui'
import { Avatar, Who } from './Avatar'

/** "13.12 עד 19.12", for the week that starts on a date written as YYYY-MM-DD. */
function weekDates(start: string) {
  const [year, month, day] = start.split('-').map(Number)
  const short = (offset: number) => {
    const d = new Date(Date.UTC(year, month - 1, day + offset))
    return `${d.getUTCDate()}.${d.getUTCMonth() + 1}`
  }
  return <><bdi>{short(0)}</bdi> עד <bdi>{short(6)}</bdi></>
}

function LatestTitles({ titles, state: { me, members } }: { titles: Titles | null; state: ActiveState }) {
  // A tie is several winners of one category.
  const categories = [...new Set(titles?.items.map(t => t.category))]
  return (
    <Section title="התארים האחרונים">
      {titles && <p class="quiet">לשבוע {weekDates(titles.weekStart)}</p>}
      {categories.length > 0 && <div class="titles">{categories.map(category => {
        const winners = titles!.items.filter(t => t.category === category)
        const girls = winners.every(w => w.gender === 'female')
        const [one, many] = girls ? ['אלופת', 'אלופות'] : ['אלוף', 'אלופי']
        const name = `${winners.length > 1 ? many : one} ${category ?? 'המטלות'}`
        return (
          <article key={category ?? ''} aria-label={name} style={{ '--tint': category === null ? undefined : kindColor(category).tint }}
            class={`card title-card${category === null ? ' title-main' : ''}${winners.some(w => w.memberId === me.id) ? ' me' : ''}`}>
            <span class="task-icon" aria-hidden="true">{category === null ? '🏆' : '🏅'}</span>
            <div>
              <h3><bdi>{name}</bdi></h3>
              <p>
                {winners.map((w, i) => <span key={w.memberId}>{i > 0 && ', '}<Who members={members} id={w.memberId} /></span>)}
              </p>
            </div>
          </article>
        )
      })}</div>}
      {!categories.length && (
        <p class="blank"><span class="blank-icon" aria-hidden="true">🏆</span>{titles ? 'בשבוע הזה לא חולקו תארים.' : 'עוד אין תארים. הם מוכרזים ביום ראשון בשעה 19:00.'}</p>
      )}
    </Section>
  )
}

function BadgeItem({ badge: { icon, name, won, have, need } }: { badge: Badge }) {
  return (
    <li class={won ? 'won' : undefined}>
      <span class="badge-icon" aria-hidden="true">{icon}</span>
      <span class="badge-name">{name}</span>
      {won
        ? <small><span aria-hidden="true">✓</span> הושג</small>
        : <><progress max={need} value={have} aria-hidden="true" /><small>עוד <bdi>{need - have}</bdi></small></>}
    </li>
  )
}

const Won = ({ badges }: { badges: Badge[] }) =>
  <><bdi>{badges.filter(b => b.won).length}</bdi> מתוך <bdi>{badges.length}</bdi></>

/** A child's own, with the way to the others. A parent sees which each child has. */
function Badges({ state: { me, members, stats } }: { state: ActiveState }) {
  // Missing in a state cached before there were badges.
  if (!stats) return null
  if (me.role === 'child') {
    const badges = badgesOf(stats[me.id])
    return (
      <Section title="ההישגים שלי">
        <p class="quiet"><Won badges={badges} /></p>
        <ul class="badges">{badges.map(b => <BadgeItem key={b.id} badge={b} />)}</ul>
      </Section>
    )
  }
  const children = members.filter(m => m.role === 'child' && m.status === 'active')
  if (!children.length) return null
  return (
    <Section title="ההישגים">
      <ul class="rows">
        {children.map(c => {
          const badges = badgesOf(stats[c.id])
          return (
            <li key={c.id}>
              <Avatar members={members} id={c.id} />
              <span class="grow">
                <bdi>{c.name}</bdi>
                <small><Won badges={badges} /></small>
                <span class="won-icons">
                  {badges.filter(b => b.won).map(b => <span key={b.id} role="img" aria-label={b.name} title={b.name}>{b.icon}</span>)}
                </span>
              </span>
            </li>
          )
        })}
      </ul>
    </Section>
  )
}

const SPANS = [['week', 'השבוע'], ['total', 'בכל הזמנים']] as const

export function Champions({ state }: { state: ActiveState; act: Act }) {
  const { me, members, rankings, titles } = state
  const [span, setSpan] = useState<'week' | 'total'>('week')
  const ranks = rankings[span]
  const most = Math.max(1, ...ranks.map(r => r.coins))
  // In words: the first place is gold for everybody.
  const mine = (r: Rank) => r.memberId === me.id && <span class="my-place">זה המקום שלך</span>
  return (
    <>
      <Section title="הדירוג">
        <div class="switch">
          {SPANS.map(([id, label]) => (
            <Button key={id} variant="plain" aria-pressed={span === id} onClick={() => setSpan(id)}>{label}</Button>
          ))}
        </div>
        {ranks.some(r => r.coins !== 0)
          ? <ol class="rows ranks" key={span}>
            {ranks.map(r => {
              // Ties share a place.
              const tied = ranks.some(other => other !== r && other.coins === r.coins)
              const place = 1 + ranks.filter(other => other.coins > r.coins).length
              if (place === 1 && r.coins > 0) {
                return (
                  <li key={r.memberId} class={r.memberId === me.id ? 'first me' : 'first'}>
                    <span class="crown" aria-hidden="true">👑</span>
                    <Avatar members={members} id={r.memberId} size="big" />
                    <span class="first-place">מקום 1{tied && ', תיקו'}</span>
                    <strong><Name members={members} id={r.memberId} /></strong>
                    <Coins amount={r.coins} />
                    {mine(r)}
                  </li>
                )
              }
              return (
                <li key={r.memberId} class={r.memberId === me.id ? 'me' : undefined}>
                  <span class={`place place-${place}`}><span class="sr-only">מקום </span>{place}</span>
                  <Avatar members={members} id={r.memberId} />
                  <span class="grow">
                    <Name members={members} id={r.memberId} /> {mine(r)}
                    <progress max={most} value={Math.max(0, r.coins)} aria-hidden="true" />
                  </span>
                  <Coins amount={r.coins} />
                </li>
              )
            })}
          </ol>
          : <p class="blank"><span class="blank-icon" aria-hidden="true">🏁</span>{span === 'week' ? 'עוד לא נצברו מטבעות השבוע. המטלה הראשונה פותחת את המרוץ!' : 'עוד לא נצברו מטבעות.'}</p>}
        <p class="quiet">הדירוג לפי מטבעות אישיים שהורווחו. קניות לא מורידות במקום.</p>
      </Section>
      <Badges state={state} />
      <LatestTitles titles={titles} state={state} />
    </>
  )
}
