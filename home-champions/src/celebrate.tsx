// Coins that were approved, a new level and new badges, celebrated once on each phone.
import { useEffect, useRef, useState } from 'preact/hooks'
import { keep, recall } from './kept'
import { badgesOf, levelOf, type Badge } from './progress'
import { Avatar } from './screens/Avatar'
import type { ActiveState } from './types'

/** What was already celebrated here, by one user. */
export type Seen = { tasks: string[]; badges: string[]; level: number }

export type Cheer = {
  /** How many tasks were approved, and what they brought. */
  tasks: number; coins: number
  /** Of the last of them. */
  name: string
  /** One that was just reached. */
  level: number | null
  badges: Badge[]
}

/** Enough for years. An older task may be undone and approved again, but hardly after so many. */
const REMEMBER = 2000

const valid = (s: unknown): s is Seen => {
  const { tasks, badges, level } = (s ?? {}) as Seen
  return Array.isArray(tasks) && Array.isArray(badges) && typeof level === 'number'
}

/**
 * What to celebrate, and what to remember from then on. With nothing remembered, all that there is
 * came before, and is only recorded. Null when there is nothing to go by. What was once celebrated
 * stays so, also when an approval was undone and given again.
 */
export function whatIsNew(state: ActiveState, seen: unknown): { cheer: Cheer | null; seen: Seen } | null {
  const { me, stats } = state
  if (me.role !== 'child' || !stats) return null
  // A task that a parent did was never submitted.
  const tasks = state.tasks.filter(t => t.status === 'done' && t.submittedAt && t.assigneeId === me.id)
  const badges = badgesOf(stats[me.id]).filter(b => b.won)
  const { level } = levelOf(state.rankings.total.find(r => r.memberId === me.id)?.coins ?? 0)

  const before = valid(seen) ? seen : null
  const newTasks = tasks.filter(t => !before?.tasks.includes(t.id))
  const newBadges = badges.filter(b => !before?.badges.includes(b.id))
  const higher = level > (before?.level ?? 0)
  if (before && !newTasks.length && !newBadges.length && !higher) return { cheer: null, seen: before }
  return {
    cheer: before ? {
      tasks: newTasks.length, coins: newTasks.reduce((n, t) => n + t.personalValue, 0), name: newTasks[newTasks.length - 1]?.name ?? '',
      level: higher ? level : null, badges: newBadges
    } : null,
    seen: {
      tasks: [...before?.tasks ?? [], ...newTasks.map(t => t.id)].slice(-REMEMBER),
      badges: [...before?.badges ?? [], ...newBadges.map(b => b.id)],
      level: Math.max(level, before?.level ?? 0)
    }
  }
}

/** With `more` that came while it was showing. */
const joined = (a: Cheer, more: Cheer): Cheer => ({
  tasks: a.tasks + more.tasks, coins: a.coins + more.coins, name: more.name || a.name,
  level: more.level ?? a.level, badges: [...a.badges, ...more.badges]
})

const FOR = 6000
/** A tap this soon was meant for what lay there before. */
const SETTLE = 300
/** After it has closed, taps where it was still do nothing for this long. */
const AFTER = 500
/** What is left for reading, at least, on return to a card that was left. */
const AGAIN = 3000

/**
 * Shows it over the top of the screen, for a moment or until a tap, and never takes the focus.
 * Waits while a dialog is open or the app is out of sight. `loaded`: see Snapshot.
 */
export function Celebration({ state, loaded }: { state: ActiveState; loaded: number }) {
  const [shown, setShown] = useState<Cheer & { away: boolean; at: number } | null>(null)
  // Counts the bursts, and is 0 when nothing flies.
  const [burst, setBurst] = useState(0)
  const now = useRef({ state, loaded })
  now.current = { state, loaded }
  /** Since the app was last opened or returned to. `after`: only a state that came later will do. */
  const visit = useRef({ after: 0, first: true }).current

  const card = useRef<HTMLDivElement>(null)
  const closed = useRef<{ box: DOMRect; until: number } | null>(null)

  const look = () => {
    const { state, loaded } = now.current
    if (loaded <= visit.after || document.visibilityState !== 'visible' || document.querySelector('dialog[open]')) return
    const name = `hc.seen.${state.me.id}`
    const before = recall(name)
    const found = whatIsNew(state, before)
    if (!found) return
    // First of all, so that whatever happens next it is not celebrated again.
    if (found.seen !== before) keep(name, found.seen)
    const away = visit.first
    visit.first = false
    const { cheer } = found
    if (!cheer) return
    setShown(was => ({ ...was ? joined(was, cheer) : cheer, away: was?.away ?? away, at: performance.now() }))
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) setBurst(n => n + 1)
  }
  useEffect(look, [state, loaded])

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return setBurst(0)
      visit.after = now.current.loaded
      visit.first = true
    }
    // First of all, so that no button hears of a tap that was meant for the card.
    const onClick = (e: MouseEvent) => {
      const was = closed.current
      if (!was || performance.now() > was.until) return
      const { left, right, top, bottom } = was.box
      if (e.clientX < left || e.clientX > right || e.clientY < top || e.clientY > bottom) return
      e.preventDefault()
      e.stopPropagation()
    }
    addEventListener('click', onClick, true)
    document.addEventListener('visibilitychange', onVisible)
    // Capturing, since a dialog's closing does not bubble.
    document.addEventListener('close', look, true)
    return () => {
      removeEventListener('click', onClick, true)
      document.removeEventListener('visibilitychange', onVisible)
      document.removeEventListener('close', look, true)
    }
  }, [])

  const close = () => {
    if (card.current) closed.current = { box: card.current.getBoundingClientRect(), until: performance.now() + AFTER }
    setShown(null)
    setBurst(0)
  }
  useEffect(() => {
    if (!shown) return
    // Only the time that it is in sight counts.
    let left = FOR, since = 0, timer: ReturnType<typeof setTimeout> | undefined
    const run = () => {
      clearTimeout(timer)
      if (document.visibilityState === 'visible') {
        since = performance.now()
        timer = setTimeout(close, left)
      } else left = Math.max(AGAIN, left - (performance.now() - since))
    }
    run()
    document.addEventListener('visibilitychange', run)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', run)
    }
  }, [shown?.at])

  return (
    <div class="cheer" data-testid="cheer" onClick={() => { if (shown && performance.now() - shown.at > SETTLE) close() }}>
      {burst > 0 && <Confetti key={burst} onEnd={() => setBurst(0)} />}
      <div ref={card} class={shown ? 'cheer-card' : undefined}>
        {/* Always there, so that screen readers hear what appears in it. */}
        <div role="status" aria-atomic="true">
          {shown && <>
            <p class="cheer-top" aria-hidden="true">
              <Avatar members={state.members} id={state.me.id} size="big" />
              {shown.coins > 0
                ? <strong><bdi>+{shown.coins}</bdi> 🪙</strong>
                : <strong>{shown.level ? '⭐' : shown.badges[0]?.icon ?? '👏'}</strong>}
            </p>
            {shown.tasks > 0
              ? <p>
                {shown.away ? 'בזמן שלא היית: ' : 'כל הכבוד! '}
                {shown.tasks > 1 ? <><bdi>{shown.tasks}</bdi> מטלות אושרו</>
                  : <>המטלה <bdi>{shown.name}</bdi> אושרה</>}
                {shown.coins === 1 ? ', מטבע אחד' : shown.coins > 1 && <>, <bdi>{shown.coins}</bdi> מטבעות</>}
              </p>
              : <p>כל הכבוד!</p>}
            {shown.level && <p class="cheer-new cheer-level"><span><span aria-hidden="true">⭐</span> עלית לרמה <bdi>{shown.level}</bdi></span></p>}
            {shown.badges.length > 0 && (
              <p class="cheer-new">
                <span class="sr-only">{shown.badges.length > 1 ? 'הישגים חדשים: ' : 'הישג חדש: '}</span>
                {shown.badges.map((b, i) => (
                  <span key={b.id}>{i > 0 && <span class="sr-only">, </span>}<span aria-hidden="true">{b.icon}</span> {b.name}</span>
                ))}
              </p>
            )}
          </>}
        </div>
        {shown && <button type="button" class="cheer-close" aria-label="סגירה">✕</button>}
      </div>
    </div>
  )
}

const COLORS = ['#FFC02E', '#1F5FD6', '#0B7A4B', '#E5484D', '#F2811D', '#FFFFFF']
const LASTS = 2200

/** Falls over everything, and is in nobody's way. */
function Confetti({ onEnd }: { onEnd: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!, draw = canvas.getContext('2d')
    if (!draw) return onEnd()
    const { innerWidth: width, innerHeight: height } = window
    const sharp = Math.min(devicePixelRatio || 1, 2)
    canvas.width = width * sharp
    canvas.height = height * sharp
    draw.scale(sharp, sharp)
    const pieces = Array.from({ length: 110 }, (_, i) => {
      const angle = Math.random() * Math.PI * 2, speed = 200 + Math.random() * 800
      return { x: Math.cos(angle) * speed, y: Math.sin(angle) * speed - 220, size: 6 + Math.random() * 6,
        turn: Math.random() * 6, spin: 4 + Math.random() * 10, color: COLORS[i % COLORS.length] }
    })
    const start = performance.now()
    let frame = requestAnimationFrame(function next(time) {
      const t = Math.max(0, time - start) / 1000
      if (t * 1000 > LASTS) return onEnd()
      draw.clearRect(0, 0, width, height)
      draw.globalAlpha = Math.min(1, (LASTS / 1000 - t) * 2)
      // Air holds back the way out, and then they fall.
      const out = (1 - Math.exp(-2.5 * t)) / 2.5
      for (const p of pieces) {
        draw.save()
        draw.translate(width / 2 + p.x * out, 110 + p.y * out + 210 * t * t)
        draw.rotate(p.turn + p.spin * t)
        draw.scale(1, Math.cos(p.turn + p.spin * t))
        draw.fillStyle = p.color
        draw.fillRect(-p.size / 2, -p.size / 3, p.size, p.size / 1.5)
        draw.restore()
      }
      frame = requestAnimationFrame(next)
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  return <canvas ref={ref} class="confetti" aria-hidden="true" />
}
