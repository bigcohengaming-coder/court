// The small pieces every screen is made of. Their looks are in styles.css.
import { createContext, type ButtonHTMLAttributes, type ComponentChildren, type InputHTMLAttributes, type Ref } from 'preact'
import { useContext, useEffect, useId, useRef, useState } from 'preact/hooks'
import type { ActResult, ActiveState, Member } from './types'

export function Card({ children, class: extra = '' }: { children: ComponentChildren; class?: string }) {
  return <div class={`card ${extra}`}>{children}</div>
}

type ButtonProps = Omit<ButtonHTMLAttributes, 'class'> & { variant?: 'go' | 'plain' | 'danger' }

export function Button({ variant = 'go', type = 'button', ...rest }: ButtonProps) {
  return <button {...rest} type={type} class={`button button-${variant}`} />
}

const KINDS = {
  coin: { emoji: '🪙', label: 'מטבעות אישיים', one: 'מטבע' },
  gem: { emoji: '💎', label: 'מטבעות קבוצתיים', one: 'יהלום' }
}
export type CoinKind = keyof typeof KINDS

/** The picture of a kind of coin, named for a screen reader. */
export const CoinIcon = ({ kind }: { kind: CoinKind }) => (
  <>
    <span aria-hidden="true">{KINDS[kind].emoji}</span>
    <span class="sr-only"> {KINDS[kind].label}</span>
  </>
)

/** True for a moment after the number goes up, if it is one to watch. */
function useRose(amount: number, watch: boolean) {
  const before = useRef(amount)
  const [rose, setRose] = useState(false)
  useEffect(() => {
    if (watch && amount > before.current) setRose(true)
    before.current = amount
  }, [amount])
  return [rose, () => setRose(false)] as const
}

type AmountProps = {
  amount: number
  /** Set for a balance, so that it pops when it rises. Not for prices or values. */
  pops?: boolean
}

function Amount({ kind, amount, pops = false }: AmountProps & { kind: CoinKind }) {
  const [rose, done] = useRose(amount, pops)
  return (
    <span class={`amount amount-${kind}${rose ? ' pop' : ''}`} onAnimationEnd={done}>
      <bdi>{amount}</bdi> <CoinIcon kind={kind} />
    </span>
  )
}

/** Personal coins. */
export const Coins = (props: AmountProps) => <Amount kind="coin" {...props} />

/** Group coins. */
export const Gems = (props: AmountProps) => <Amount kind="gem" {...props} />

type ToastMessage = { id: number; text: string } | null

/** The toast now showing, for an open dialog to show too. */
export const CurrentToast = createContext<ToastMessage>(null)

/** Always rendered, even with no toast, so that screen readers hear what appears in it. */
const ToastRegion = ({ toast }: { toast: ToastMessage }) =>
  <div role="status" class="toasts">{toast && <p class="toast">{toast.text}</p>}</div>

type DialogProps = {
  open: boolean; title: string; onClose: () => void; children: ComponentChildren
  /** While true, the person cannot close it. */
  stay?: boolean
}

export function Dialog({ open, title, onClose, stay = false, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const toast = useContext(CurrentToast)
  useEffect(() => {
    const d = ref.current!
    if (open && !d.open) {
      d.showModal()
      // It scrolls to the first button, which with large letters can be past what it is about.
      d.scrollTop = 0
    }
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog ref={ref} class="dialog" aria-labelledby={heading}
      onCancel={e => { if (stay && e.target === ref.current) e.preventDefault() }}
      // A browser that is asked twice closes it all the same.
      onClose={() => { if (stay && open) ref.current!.showModal(); else onClose() }}>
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

/** To public/privacy.html, a page beside the app. */
export const PrivacyLink = () => <p class="privacy"><a class="link" href="/privacy.html">פרטיות</a></p>

/** `headingRef`: for moving the focus to the title, when what had it is gone. */
export function Section({ title, class: extra = '', headingRef, children }: {
  title: string; class?: string; headingRef?: Ref<HTMLHeadingElement>; children: ComponentChildren
}) {
  const heading = useId()
  return (
    <section class={extra} aria-labelledby={heading}>
      <h2 id={heading} ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{title}</h2>
      {children}
    </section>
  )
}

/** Shows the thing with that id, and has it read out. */
export function bring(id: string) {
  const it = document.getElementById(id)
  it?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  it?.focus({ preventScroll: true })
}

/** A member's name, which may be of someone who has since left the home. */
export const Name = ({ members, id }: { members: Member[]; id: string | null }) =>
  <bdi>{members.find(m => m.id === id)?.name ?? 'כבר לא בבית'}</bdi>

export function Missing({ amount, kind }: { amount: number; kind: CoinKind }) {
  const { emoji, one } = KINDS[kind]
  return (
    <span class="short">
      {amount === 1
        // The word names the coin here, so the picture is only for the eye.
        ? <>חסר עוד {one} אחד <span aria-hidden="true">{emoji}</span></>
        : <>חסרים עוד <span class="nowrap"><bdi>{amount}</bdi> <CoinIcon kind={kind} /></span></>}
    </span>
  )
}

/** A child's own coins and the family pot, on the prizes. A parent sees the pot and every child's coins. */
export function Balances({ state: { me, members, balances } }: { state: ActiveState }) {
  const children = members.filter(m => m.role === 'child' && m.status === 'active')
  return (
    <section class="balances" aria-label="היתרות">
      {me.role === 'child' && <p>שלי <Coins pops amount={balances.personal[me.id] ?? 0} /></p>}
      <p>קופה <Gems pops amount={balances.group} /></p>
      {me.role === 'parent' && children.map(c =>
        <p key={c.id}><bdi>{c.name}</bdi> <Coins pops amount={balances.personal[c.id] ?? 0} /></p>)}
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
  const [busy, setBusy] = useState(false)
  const yes = async () => {
    if (busy) return
    setBusy(true)
    try {
      if ((await onConfirm()).ok) dialog.onClose()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog {...dialog}>
      {children}
      <div class="actions">
        {/* Not disabled, which would drop the focus. */}
        <Button variant={variant} aria-disabled={busy} onClick={() => { void yes() }}>{busy ? 'רק רגע...' : confirm}</Button>
        <Button variant="plain" onClick={dialog.onClose}>חזרה</Button>
      </div>
    </Dialog>
  )
}

/** In place of a list with nothing in it: what will be there, and what to do meanwhile. */
export function Blank({ icon, title, children }: { icon: string; title: string; children: ComponentChildren }) {
  return (
    <div class="blank">
      <span class="blank-icon" aria-hidden="true">{icon}</span>
      <h3>{title}</h3>
      {children}
    </div>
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

export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export const JoinCode = ({ code }: { code: string }) =>
  <p class="join-code" dir="ltr" data-testid="join-code">{code}</p>

/** The join code, large, with a button that sends it: by the share sheet, else by copying. */
export function ShareJoinCode({ code }: { code: string }) {
  const [copied, setCopied] = useState<boolean | null>(null)
  const message = `הצטרפו לבית שלנו באפליקציה ״אלופי הבית״:\n${location.origin}/?join=${code}\nקוד ההצטרפות: ${code}`

  async function share() {
    if (navigator.share) {
      try {
        return await navigator.share({ title: 'אלופי הבית', text: message })
      } catch (e) {
        // Closing the share sheet is not a failure.
        if ((e as Error).name === 'AbortError') return
      }
    }
    setCopied(await copy(message))
  }

  return (
    <>
      <JoinCode code={code} />
      <Button onClick={() => { void share() }}>לשתף את הקוד</Button>
      <p role="status">{copied === true ? 'ההודעה הועתקה' : copied === false ? 'לא הצלחנו להעתיק. אפשר להעתיק מכאן:' : ''}</p>
      {copied === false && <textarea class="message" readOnly aria-label="הודעה לשליחה" value={message} />}
    </>
  )
}

type FieldProps = InputHTMLAttributes & {
  label: string; hint?: string; error?: string
  /** Goes last, under the texts. */
  under?: ComponentChildren
}

export function Field({ label, hint, error, under, ...input }: FieldProps) {
  const id = useId()
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ')
  return (
    <div class="field">
      <label for={id}>{label}</label>
      <input {...input} id={id} aria-invalid={error ? true : undefined} aria-describedby={describedBy || undefined} />
      {hint && <p class="hint" id={`${id}-hint`}>{hint}</p>}
      {error && <p class="error" id={`${id}-error`}>{error}</p>}
      {under}
    </div>
  )
}

type PasswordFieldProps = {
  autocomplete: 'new-password' | 'current-password'
  label?: string; hint?: string; error?: string
  name?: string; defaultValue?: string; value?: string
  onInput?: FieldProps['onInput']
}

/** A password, hidden until asked for. `new-password` is for where one is chosen, and
 * `current-password` for where it is typed to get in. */
export function PasswordField(props: PasswordFieldProps) {
  const [shown, setShown] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  // What is on the screen may stay there long after it was sent.
  useEffect(() => {
    const { form } = button.current!
    const hide = () => setShown(false)
    form?.addEventListener('submit', hide)
    return () => form?.removeEventListener('submit', hide)
  }, [])
  // The input's type is a union by `type`, which a choice between two does not fit.
  const input = { label: 'סיסמה', dir: 'ltr', autocapitalize: 'none', spellcheck: false, ...props,
    type: shown ? 'text' : 'password' } as FieldProps
  return (
    <Field {...input} under={
      // The focus stays in the input, and with it the phone's keyboard.
      <button ref={button} type="button" class="link show-password" onMouseDown={e => e.preventDefault()} onClick={() => setShown(!shown)}>
        {shown ? 'להסתיר את הסיסמה' : 'להציג את הסיסמה'}
      </button>
    } />
  )
}

type IconPickerProps = { icons: string[]; value: string; onChange: (icon: string) => void; error?: string }

/** A grid of emojis to tap, and a box for any other. */
export function IconPicker({ icons, value, onChange, error }: IconPickerProps) {
  return (
    <fieldset class="field">
      <legend>אייקון</legend>
      <div class="icons">
        {icons.map(icon => (
          <button key={icon} type="button" aria-pressed={value === icon} onClick={() => onChange(icon)}>{icon}</button>
        ))}
      </div>
      <Field label="או אימוג'י אחר" value={icons.includes(value) ? '' : value} maxLength={16} autocomplete="off"
        onInput={e => onChange(e.currentTarget.value.trim())} error={error} />
    </fieldset>
  )
}
