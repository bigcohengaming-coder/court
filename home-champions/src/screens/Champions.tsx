import { useState } from 'preact/hooks'
import type { Act, ActiveState, Titles } from '../types'
import { Button, Coins, Name, Section } from '../ui'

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
      {categories.map(category => {
        const winners = titles!.items.filter(t => t.category === category)
        const girls = winners.every(w => members.find(m => m.id === w.memberId)?.gender === 'female')
        const [one, many] = girls ? ['אלופת', 'אלופות'] : ['אלוף', 'אלופי']
        const name = `${winners.length > 1 ? many : one} ${category ?? 'המטלות'}`
        return (
          <article key={category ?? ''} class={`card title-card${winners.some(w => w.memberId === me.id) ? ' me' : ''}`} aria-label={name}>
            <span class="icon" aria-hidden="true">{category === null ? '🏆' : '🏅'}</span>
            <div>
              <h3><bdi>{name}</bdi></h3>
              <p>
                {winners.map((w, i) => <span key={w.memberId}>{i > 0 && ', '}<Name members={members} id={w.memberId} /></span>)}
              </p>
            </div>
          </article>
        )
      })}
      {!categories.length && (
        <p class="quiet">{titles ? 'בשבוע הזה לא חולקו תארים.' : 'עוד אין תארים. הם מוכרזים ביום ראשון בשעה 19:00.'}</p>
      )}
    </Section>
  )
}

const SPANS = [['week', 'השבוע'], ['total', 'בכל הזמנים']] as const

export function Champions({ state }: { state: ActiveState; act: Act }) {
  const { me, members, rankings, titles } = state
  const [span, setSpan] = useState<'week' | 'total'>('week')
  const ranks = rankings[span]
  return (
    <>
      <LatestTitles titles={titles} state={state} />
      <Section title="הדירוג">
        <div class="switch">
          {SPANS.map(([id, label]) => (
            <Button key={id} variant="plain" aria-pressed={span === id} onClick={() => setSpan(id)}>{label}</Button>
          ))}
        </div>
        {ranks.some(r => r.coins !== 0)
          ? <ol class="rows" key={span}>
            {ranks.map(r => {
              // Ties share a place.
              const place = 1 + ranks.filter(other => other.coins > r.coins).length
              return (
                <li key={r.memberId} class={r.memberId === me.id ? 'me' : undefined}>
                  <span class={`place place-${place}`}><span class="sr-only">מקום </span>{place}</span>
                  <span class="grow"><Name members={members} id={r.memberId} /></span>
                  <Coins amount={r.coins} />
                </li>
              )
            })}
          </ol>
          : <p class="quiet">{span === 'week' ? 'עוד לא נצברו מטבעות השבוע. המטלה הראשונה פותחת את המרוץ!' : 'עוד לא נצברו מטבעות.'}</p>}
        <p class="quiet">הדירוג לפי מטבעות אישיים שהורווחו. קניות לא מורידות במקום.</p>
      </Section>
    </>
  )
}
