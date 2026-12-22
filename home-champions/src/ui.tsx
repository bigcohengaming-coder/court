// The small pieces every screen is made of. Their looks are in styles.css.
import { createContext, type ButtonHTMLAttributes, type ComponentChildren } from 'preact'
import { useContext, useEffect, useId, useRef, useState } from 'preact/hooks'
import type { ActResult, ActiveState, Member } from './types'

export function Card({ children, class: extra = '' }: { children: ComponentChildren; class?: string }) {
  return <div class={`card ${extra}`}>{children}</div>
}

type ButtonProps = Omit<ButtonHTMLAttributes, 'class'> & { variant?: 'go' | 'plain' | 'danger' }

export function Button({ variant = 'go', type = 'button', ...rest }: ButtonProps) {
  return <button {...rest} type={type} class={`button button-${variant}`} />
}

/** True for a moment after the number goes up. */
function useRose(amount: number) {
  const before = useRef(amount)
  const [rose, setRose] = useState(false)
  useEffect(() => {
    if (amount > before.current) setRose(true)
    before.current = amount
  }, [amount])
  return [rose, () => setRose(false)] as const
}

function Amount({ kind, icon, label, amount }: { kind: string; icon: string; label: string; amount: number }) {
  const [rose, done] = useRose(amount)
  return (
    <span class={`amount amount-${kind}${rose ? ' pop' : ''}`} onAnimationEnd={done}>
      <bdi>{amount}</bdi> <span aria-hidden="true">{icon}</span>
      <span class="sr-only"> {label}</span>
    </span>
  )
}

/** Personal coins. */
export const Coins = ({ amount }: { amount: number }) =>
  <Amount kind="coin" icon="🪙" label="מטבעות אישיים" amount={amount} />

/** Group coins. */
export const Gems = ({ amount }: { amount: number }) =>
  <Amount kind="gem" icon="💎" label="מטבעות קבוצתיים" amount={amount} />

type ToastMessage = { id: number; text: string } | null

/** The toast now showing, for an open dialog to show too. */
export const CurrentToast = createContext<ToastMessage>(null)

/** Always rendered, even with no toast, so that screen readers hear what appears in it. */
const ToastRegion = ({ toast }: { toast: ToastMessage }) =>
  <div role="status" class="toasts">{toast && <p class="toast">{toast.text}</p>}</div>

type DialogProps = { open: boolean; title: string; onClose: () => void; children: ComponentChildren }

export function Dialog({ open, title, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const toast = useContext(CurrentToast)
  useEffect(() => {
    const d = ref.current!
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog ref={ref} class="dialog" aria-labelledby={heading} onClose={onClose}>
      <h2 id={heading}>{title}</h2>
      {children}
      {/* A modal dialog covers the page's toast and makes it inert, so it needs its own. */}
      <ToastRegion toast={open ? toast : null} />
    </dialog>
  )
}

/** The page's toast, which also times it out. */
export function Toast({ toast, onDone }: { toast: ToastMessage; onDone: () => void }) {
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(onDone, 4000)
    return () => clearTimeout(timer)
  }, [toast?.id])
  return <ToastRegion toast={toast} />
}

export function Section({ title, class: extra = '', children }: { title: string; class?: string; children: ComponentChildren }) {
  const heading = useId()
  return (
    <section class={extra} aria-labelledby={heading}>
      <h2 id={heading}>{title}</h2>
      {children}
    </section>
  )
}

/** A member's name, which may be of someone who has since left the home. */
export const Name = ({ members, id }: { members: Member[]; id: string | null }) =>
  <bdi>{members.find(m => m.id === id)?.name ?? 'מי שכבר לא בבית'}</bdi>

export function Missing({ amount, icon }: { amount: number; icon: '🪙' | '💎' }) {
  return (
    <p class="missing">
      {amount === 1 ? `חסר עוד ${icon} אחד` : <>חסרים עוד <bdi>{amount}</bdi> {icon}</>}
    </p>
  )
}

/** A child's own coins and the family pot. A parent sees the pot and every child's coins. */
export function Balances({ state: { me, members, balances } }: { state: ActiveState }) {
  const children = members.filter(m => m.role === 'child' && m.status === 'active')
  return (
    <section class="balances" aria-label="היתרות">
      {me.role === 'child' && <p>שלי <Coins amount={balances.personal[me.id] ?? 0} /></p>}
      <p>קופה <Gems amount={balances.group} /></p>
      {me.role === 'parent' && children.map(c =>
        <p key={c.id}><bdi>{c.name}</bdi> <Coins amount={balances.personal[c.id] ?? 0} /></p>)}
    </section>
  )
}

type ConfirmProps = Omit<DialogProps, 'open'> & {
  open: boolean
  confirm: string
  variant?: 'go' | 'danger'
  /** Closes the dialog if it says it worked; a failure's message is shown inside it. */
  onConfirm: () => Promise<ActResult>
}

export function ConfirmDialog({ confirm, variant = 'go', onConfirm, children, ...dialog }: ConfirmProps) {
  const yes = async () => {
    if ((await onConfirm()).ok) dialog.onClose()
  }
  return (
    <Dialog {...dialog}>
      {children}
      <div class="actions">
        <Button variant={variant} onClick={() => { void yes() }}>{confirm}</Button>
        <Button variant="plain" onClick={dialog.onClose}>חזרה</Button>
      </div>
    </Dialog>
  )
}

export function EmptyState({ icon, title, children }: { icon: string; title: string; children?: ComponentChildren }) {
  return (
    <div class="empty">
      <div class="empty-icon" aria-hidden="true">{icon}</div>
      <h2>{title}</h2>
      {children}
    </div>
  )
}
