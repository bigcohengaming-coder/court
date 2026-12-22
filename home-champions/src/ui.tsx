// The small pieces every screen is made of. Their looks are in styles.css.
import type { ButtonHTMLAttributes, ComponentChildren } from 'preact'
import { useEffect, useId, useRef, useState } from 'preact/hooks'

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

type DialogProps = { open: boolean; title: string; onClose: () => void; children: ComponentChildren }

export function Dialog({ open, title, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useEffect(() => {
    const d = ref.current!
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog ref={ref} class="dialog" aria-labelledby={heading} onClose={onClose}>
      <h2 id={heading}>{title}</h2>
      {children}
    </dialog>
  )
}

type ToastProps = { toast: { id: number; text: string } | null; onDone: () => void }

/** Always on the page, so that screen readers hear what appears in it. */
export function Toast({ toast, onDone }: ToastProps) {
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(onDone, 4000)
    return () => clearTimeout(timer)
  }, [toast?.id])
  return <div role="status" class="toasts">{toast && <p class="toast">{toast.text}</p>}</div>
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
