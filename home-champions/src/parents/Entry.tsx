// One line in a list of the parents' area. Pressing it opens what can be done with it.
import type { ComponentChildren } from 'preact'
import { useEffect } from 'preact/hooks'
import { kindColor } from '../progress'

type EntryProps = {
  label: string
  /** An emoji, or a picture of its own. */
  icon: ComponentChildren
  /** A chore's, for its colour. */
  category?: string
  about?: ComponentChildren
  /** At the end of the line, like a price. */
  end?: ComponentChildren
  children: ComponentChildren
}

export function Entry({ label, icon, category, about, end, children }: EntryProps) {
  const { ink, tint } = category === undefined ? {} as Partial<ReturnType<typeof kindColor>> : kindColor(category)
  return (
    <article class="entry" aria-label={label} style={{ '--kind': ink, '--tint': tint }}>
      <details>
        <summary>
          {typeof icon === 'string' ? <span class="task-icon" aria-hidden="true">{icon}</span> : icon}
          <span class="entry-text">
            <h3><bdi>{label}</bdi></h3>
            {about && <span class="entry-about">{about}</span>}
          </span>
          {end && <span class="entry-end">{end}</span>}
          <span class="chevron" aria-hidden="true" />
        </summary>
        <div class="entry-do">{children}</div>
      </details>
    </article>
  )
}

const SAID_FOR = 8000

/** What has just been done, over the bottom of the screen for a while. Always in the page, so that
 * screen readers hear what appears in it. `about`: another one starts the time again. */
export function Said({ about, onDone, children }: { about: unknown; onDone: () => void; children: ComponentChildren }) {
  useEffect(() => {
    if (!about) return
    const timer = setTimeout(onDone, SAID_FOR)
    return () => clearTimeout(timer)
  }, [about])
  return <div class={about ? 'undo-bar' : undefined} role="status">{about ? children : null}</div>
}

export const tasksOf = (n: number) => n === 1 ? 'מטלה אחת' : `${n} מטלות`
export const prizesOf = (n: number) => n === 1 ? 'פרס אחד' : `${n} פרסים`
